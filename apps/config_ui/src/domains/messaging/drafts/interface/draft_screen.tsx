import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { ApiRequestError } from "../../../../core/http/api_client_adapter.ts";
import { DateTimeFormatService } from "../../../../shared/format/date_time_format_service.ts";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import { CloudReviewSwitchScreen } from "./cloud_review_switch_screen.tsx";
import type { Draft, DraftApi, DraftContextMessage, DraftListView, DraftSendResult } from "../models/draft_model.ts";

export interface DraftScreenProps {
  instance: string;
  draftApi: DraftApi;
  /** a draft was sent or discarded: the header's count changes */
  onChanged?: () => void;
  /** Nhật ký gửi, a third view beside the two lists (the tab row has no room for one more tab at 360 px); left out: no such view */
  renderSendLog?: (onOpenDraft: (draftId: number) => void) => ComponentChildren;
}

type ScreenView = DraftListView | "log";

interface Notice {
  tone: "ok" | "info" | "warn" | "bad";
  text: string;
}

const VIEW_TABS: ReadonlyArray<{ view: ScreenView; label: string }> = [
  { view: "open", label: "Đang chờ" },
  { view: "closed", label: "Đã xử lý" },
  { view: "log", label: "Nhật ký gửi" },
];

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

function threadLabel(draft: Draft): string {
  return draft.thread_type === "group" ? "Nhóm" : "Chat 1-1";
}

/** What the owner's click did, in one sentence for the notice above the list. */
function resultNotice(result: DraftSendResult): Notice {
  const target = result.draft.target_label ?? "hội thoại";
  const reason = result.reason ?? "";
  if (result.status === "sent") return { tone: "ok", text: `Đã gửi tới ${target}.` };
  if (result.status === "dry_run") return { tone: "info", text: `Đang chạy thử nên chưa gửi thật tới ${target}. Nháp vẫn chờ.` };
  if (result.status === "refused") return { tone: "warn", text: `Chưa gửi tới ${target}: ${reason}. Nháp vẫn chờ, gửi lại sau.` };
  return { tone: "bad", text: `Gửi tới ${target} bị lỗi: ${reason}. Tin có thể đã tới; xem hội thoại trong Zalo trước khi gửi lại.` };
}

/** How a closed draft ended, as the owner reads it. */
function outcomeOf(draft: Draft): { label: string; tone: string } {
  const isEdited = draft.original_text !== undefined && draft.original_text !== draft.text;
  const via = draft.decided_via === "owner_zalo" ? " (duyệt trong Cloud)" : "";
  if (draft.status === "sent") return { label: `${isEdited ? "Đã gửi, chủ tài khoản đã sửa" : "Đã gửi nguyên văn"}${via}`, tone: "ok" };
  if (draft.status === "failed") return { label: "Gửi lỗi", tone: "bad" };
  if (draft.status === "expired") return { label: "Hết hạn sau 24 giờ", tone: "neutral" };
  const byReason: Record<NonNullable<Draft["discard_reason"]>, string> = {
    owner: draft.decided_via === "owner_zalo" ? "Chủ tài khoản đã bỏ trong Cloud" : "Chủ tài khoản đã bỏ",
    agent: "Agent đã rút lại",
    owner_replied: "Tự đóng: chủ tài khoản đã tự trả lời",
    blocked: "Tự đóng: hội thoại bị chặn",
    replaced: "Đã thay bằng nháp mới",
  };
  return { label: draft.discard_reason ? byReason[draft.discard_reason] : "Đã bỏ", tone: "neutral" };
}

function ContextList({ messages }: { messages: DraftContextMessage[] }) {
  if (messages.length === 0) return <p class="muted small">Chưa có tin nhắn nào quanh nháp này trong kho lưu trữ.</p>;
  return (
    <ol class="draft__context" aria-label="Tin nhắn quanh nháp">
      {messages.map((message, index) => (
        <li key={message.message_id ?? index} class={message.is_self === true ? "draft__context-self" : ""}>
          <span class="muted small">
            {message.is_self === true ? "Chủ tài khoản" : (message.sender_name ?? "Người gửi")} · {DateTimeFormatService.formatAt(message.sent_at)}
          </span>
          <span class="block wrap">{message.text ?? "(không có chữ)"}</span>
        </li>
      ))}
    </ol>
  );
}

interface OpenDraftCardProps {
  instance: string;
  draft: Draft;
  draftApi: DraftApi;
  onDone: (notice: Notice) => void;
}

type CardMode = "view" | "edit" | "stale" | "discard";

/** Where the draft's notice in "Cloud của tôi" stands, in plain words; nothing while it has none. */
function CloudPill({ draft }: { draft: Draft }) {
  const code = draft.short_code === undefined ? "" : `, mã ${draft.short_code}`;
  const testId = `draft-${draft.id}-cloud`;
  if (draft.cloud_notice_status === "sent") return <span class="pill pill--neutral" data-testid={testId}>Đã gửi vào Cloud{code}</span>;
  if (draft.cloud_notice_status === "digest") {
    return <span class="pill pill--neutral" data-testid={testId} title="Tin gom chỉ để báo; duyệt nháp này ở đây">Đã báo trong tin gom{code}</span>;
  }
  if (draft.cloud_notice_status === "failed") {
    return <span class="pill pill--warn" data-testid={testId} title="Zano-relay thử lại sau 10 phút; vẫn duyệt được ở đây">Chưa gửi được vào Cloud</span>;
  }
  return null;
}

/** One waiting draft: its text, the agent's reason, Gửi / Sửa rồi gửi / Bỏ. Confirmations stay on the card (no browser dialog). */
function OpenDraftCard({ instance, draft, draftApi, onDone }: OpenDraftCardProps) {
  const [mode, setMode] = useState<CardMode>("view");
  const [editText, setEditText] = useState(draft.text);
  const [staleText, setStaleText] = useState(draft.text);
  const [discardNote, setDiscardNote] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [context, setContext] = useState<DraftContextMessage[] | null>(null);
  const [isContextOpen, setIsContextOpen] = useState(false);
  const newerCount = draft.newer_message_count ?? 0;
  const isSending = draft.status === "sending";
  const isLocked = isBusy || isSending;

  const send = async (text: string, isStaleConfirmed: boolean): Promise<void> => {
    if (text.trim() === "") {
      setError("Nội dung trống: viết câu trả lời trước khi gửi.");
      return;
    }
    if (newerCount > 0 && !isStaleConfirmed) {
      setStaleText(text);
      setMode("stale");
      return;
    }
    setIsBusy(true);
    setError(null);
    try {
      const result = await draftApi.sendDraft(instance, draft.id, { version: draft.version, text, confirm_stale: isStaleConfirmed });
      onDone(resultNotice(result));
    } catch (failure) {
      if (failure instanceof ApiRequestError && failure.code === "draft_stale") {
        setStaleText(text);
        setMode("stale");
        setError(failure.message);
      } else if (failure instanceof ApiRequestError && failure.code === "version_conflict") {
        onDone({ tone: "warn", text: failure.message });
      } else {
        setError(messageOf(failure));
      }
    } finally {
      setIsBusy(false);
    }
  };

  const discard = async (): Promise<void> => {
    setIsBusy(true);
    setError(null);
    try {
      const note = discardNote.trim();
      await draftApi.discardDraft(instance, draft.id, { version: draft.version, ...(note === "" ? {} : { reason: note }) });
      onDone({ tone: "info", text: `Đã bỏ nháp cho ${draft.target_label ?? "hội thoại"}.` });
    } catch (failure) {
      if (failure instanceof ApiRequestError && failure.code === "version_conflict") onDone({ tone: "warn", text: failure.message });
      else setError(messageOf(failure));
    } finally {
      setIsBusy(false);
    }
  };

  const toggleContext = (): void => {
    const next = !isContextOpen;
    setIsContextOpen(next);
    if (next && context === null) {
      draftApi.getDraft(instance, draft.id).then(
        (detail) => setContext(detail.context_messages ?? []),
        (failure: unknown) => setError(messageOf(failure)),
      );
    }
  };

  return (
    <article class="card draft" aria-label={`Nháp cho ${draft.target_label ?? "hội thoại"}`} data-testid={`draft-${draft.id}`}>
      <div class="draft__meta small muted">
        <span>Tạo lúc {DateTimeFormatService.formatAt(draft.created_at)}</span>
        <span>Hết hạn lúc {DateTimeFormatService.formatAt(draft.expires_at)}</span>
        {draft.client_label !== null && draft.client_label !== undefined && <span>Agent: {draft.client_label}</span>}
        {isSending && <span class="pill pill--info">Đang gửi</span>}
        <CloudPill draft={draft} />
        {newerCount > 0 && <span class="pill pill--warn">{newerCount} tin mới sau nháp này</span>}
      </div>
      {draft.reason !== null && draft.reason !== undefined && (
        <p class="small">
          <span class="muted">Lý do của agent: </span>
          {draft.reason}
        </p>
      )}
      {mode === "edit" ? (
        <label class="field">
          <span class="field__label">Sửa câu trả lời trước khi gửi</span>
          <textarea
            class="field__input draft__textarea"
            rows={4}
            maxLength={4000}
            value={editText}
            onInput={(event) => setEditText(event.currentTarget.value)}
          />
        </label>
      ) : (
        <blockquote class="draft__text wrap">{draft.text}</blockquote>
      )}
      <button type="button" class="button button--link button--small" aria-expanded={isContextOpen} onClick={toggleContext}>
        {isContextOpen ? "Ẩn tin nhắn quanh nháp" : "Xem tin nhắn quanh nháp"}
      </button>
      {isContextOpen && (context === null ? <p class="muted small">Đang tải…</p> : <ContextList messages={context} />)}
      {error !== null && <p class="notice notice--bad small">{error}</p>}

      {mode === "view" && (
        <div class="actions">
          <button type="button" class="button button--primary" disabled={isLocked} onClick={() => void send(draft.text, false)}>
            Gửi
          </button>
          <button type="button" class="button" disabled={isLocked} onClick={() => { setEditText(draft.text); setMode("edit"); }}>
            Sửa rồi gửi
          </button>
          <button type="button" class="button button--danger" disabled={isLocked} onClick={() => setMode("discard")}>
            Bỏ
          </button>
        </div>
      )}
      {mode === "edit" && (
        <div class="actions">
          <button type="button" class="button button--primary" disabled={isLocked} onClick={() => void send(editText, false)}>
            Gửi bản đã sửa
          </button>
          <button type="button" class="button" disabled={isBusy} onClick={() => setMode("view")}>
            Huỷ sửa
          </button>
        </div>
      )}
      {mode === "stale" && (
        <div class="notice notice--warn stack" role="group" aria-label="Xác nhận gửi nháp cũ">
          <p>
            Có {Math.max(newerCount, 1)} tin mới trong hội thoại sau khi agent viết nháp này. Đọc lại các tin đó trước khi gửi.
          </p>
          <div class="actions">
            <button type="button" class="button button--primary" disabled={isLocked} onClick={() => void send(staleText, true)}>
              Vẫn gửi
            </button>
            <button type="button" class="button" disabled={isBusy} onClick={() => { setError(null); setMode("view"); }}>
              Thôi
            </button>
          </div>
        </div>
      )}
      {mode === "discard" && (
        <div class="notice notice--warn stack" role="group" aria-label="Xác nhận bỏ nháp">
          <label class="field">
            <span class="field__label">Lý do bỏ (không bắt buộc, agent đọc được)</span>
            <input class="field__input" maxLength={500} value={discardNote} onInput={(event) => setDiscardNote(event.currentTarget.value)} />
          </label>
          <div class="actions">
            <button type="button" class="button button--danger" disabled={isLocked} onClick={() => void discard()}>
              Bỏ nháp
            </button>
            <button type="button" class="button" disabled={isBusy} onClick={() => setMode("view")}>
              Giữ lại
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

function ClosedDraftCard({ draft }: { draft: Draft }) {
  const outcome = outcomeOf(draft);
  const isEdited = draft.status === "sent" && draft.original_text !== undefined && draft.original_text !== draft.text;
  return (
    <article class="card draft" data-testid={`draft-${draft.id}`}>
      <div class="draft__meta small">
        <strong>{draft.target_label ?? "Hội thoại"}</strong>
        <span class="muted">{threadLabel(draft)}</span>
        <span class={`pill pill--${outcome.tone}`}>{outcome.label}</span>
        <span class="muted">{DateTimeFormatService.formatAt(draft.decided_at ?? draft.expires_at)}</span>
      </div>
      {isEdited ? (
        <dl class="facts">
          <div class="facts__row">
            <dt>Agent viết</dt>
            <dd class="wrap">{draft.original_text}</dd>
          </div>
          <div class="facts__row">
            <dt>Đã gửi</dt>
            <dd class="wrap">{draft.text}</dd>
          </div>
        </dl>
      ) : (
        <blockquote class="draft__text wrap">{draft.text}</blockquote>
      )}
      {draft.discard_note !== null && draft.discard_note !== undefined && <p class="small muted">Lý do bỏ: {draft.discard_note}</p>}
    </article>
  );
}

/** Open drafts grouped by conversation, in the order the oldest draft of each came in. */
function groupByConversation(drafts: Draft[]): Array<{ key: string; label: string; thread: string; drafts: Draft[] }> {
  const groups = new Map<string, { key: string; label: string; thread: string; drafts: Draft[] }>();
  for (const draft of drafts) {
    const key = draft.conversation_id === null ? `label:${draft.target_label ?? ""}` : `id:${draft.conversation_id}`;
    const group = groups.get(key) ?? { key, label: draft.target_label ?? "Hội thoại", thread: threadLabel(draft), drafts: [] };
    group.drafts.push(draft);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** One draft opened from the send log: still waiting (it can be sent or discarded here) or closed. */
function LoggedDraft({ instance, draftId, draftApi, onBack, onDone }: { instance: string; draftId: number; draftApi: DraftApi; onBack: () => void; onDone: (notice: Notice) => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let isCancelled = false;
    draftApi.getDraft(instance, draftId).then(
      (loaded) => !isCancelled && setDraft(loaded),
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [instance, draftApi, draftId]);
  const isOpen = draft !== null && (draft.status === "pending" || draft.status === "approved" || draft.status === "sending");
  return (
    <section class="stack" aria-label="Nháp của lần gửi">
      <button type="button" class="button button--link" onClick={onBack}>
        Về nhật ký gửi
      </button>
      {error !== null && <p class="notice notice--bad">{error}</p>}
      {draft === null && error === null && <p class="muted">Đang tải…</p>}
      {draft !== null && isOpen && (
        <>
          <h3 class="card__title">
            {draft.target_label ?? "Hội thoại"} <span class="muted small">{threadLabel(draft)}</span>
          </h3>
          <OpenDraftCard instance={instance} draft={draft} draftApi={draftApi} onDone={onDone} />
        </>
      )}
      {draft !== null && !isOpen && <ClosedDraftCard draft={draft} />}
    </section>
  );
}

/**
 * Nháp (ADR-0007 §7.5): the replies agents proposed. Only the owner sends (as written or edited) or discards them; a
 * send here goes out even with sending over MCP off, and still counts against the limits and obeys the dry run.
 */
export function DraftScreen({ instance, draftApi, onChanged, renderSendLog }: DraftScreenProps) {
  const [view, setView] = useState<ScreenView>("open");
  const [loggedDraftId, setLoggedDraftId] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    if (view === "log") return undefined;
    let isCancelled = false;
    setError(null);
    draftApi.listDrafts(instance, view, null).then(
      (page) => {
        if (isCancelled) return;
        setDrafts(page.items);
        setNextCursor(page.next_cursor);
      },
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [instance, draftApi, view, reloadCount]);

  const loadMore = (): void => {
    if (nextCursor === null || view === "log") return;
    draftApi.listDrafts(instance, view, nextCursor).then(
      (page) => {
        setDrafts((current) => [...(current ?? []), ...page.items]);
        setNextCursor(page.next_cursor);
      },
      (failure: unknown) => setError(messageOf(failure)),
    );
  };

  const afterAction = (next: Notice): void => {
    setNotice(next);
    setReloadCount((count) => count + 1);
    onChanged?.();
  };

  const selectView = (next: ScreenView): void => {
    setLoggedDraftId(null);
    if (next === view) return;
    setDrafts(null);
    setNextCursor(null);
    setError(null);
    setNotice(null);
    setView(next);
  };

  return (
    <section class="screen">
      <div class="screen__head">
        <h2 class="screen__title">Nháp</h2>
        {view !== "log" && (
          <button type="button" class="button" onClick={() => setReloadCount((count) => count + 1)}>
            Làm mới
          </button>
        )}
      </div>
      <p class="muted small">
        Tin agent gửi vào hội thoại Chỉ nháp được giữ lại ở đây. Chỉ chủ tài khoản gửi, sửa hoặc bỏ; agent không tự gửi được.
        <DetailDisclosureScreen kind="info" summary="Gửi nháp và công tắc gửi tin">
          Gửi ở đây không cần bật công tắc Cho phép gửi tin qua Zalo, nhưng vẫn tính vào giới hạn số tin. Khi đang chạy thử (send.dry_run trong file
          cấu hình), tin không đi thật.
        </DetailDisclosureScreen>
      </p>
      <CloudReviewSwitchScreen instance={instance} draftApi={draftApi} />
      <div class="segmented" role="tablist" aria-label="Nháp và nhật ký gửi">
        {VIEW_TABS.filter((item) => item.view !== "log" || renderSendLog !== undefined).map((item) => (
          <button
            key={item.view}
            type="button"
            role="tab"
            aria-selected={view === item.view}
            class={`segmented__item${view === item.view ? " segmented__item--on" : ""}`}
            onClick={() => selectView(item.view)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {notice !== null && (
        <p class={`notice notice--${notice.tone}`} role="status">
          {notice.text}
        </p>
      )}
      {error !== null && <p class="notice notice--bad">{error}</p>}
      {view === "log" && loggedDraftId === null && renderSendLog?.(setLoggedDraftId)}
      {view === "log" && loggedDraftId !== null && (
        <LoggedDraft
          instance={instance}
          draftId={loggedDraftId}
          draftApi={draftApi}
          onBack={() => setLoggedDraftId(null)}
          onDone={(next) => {
            setLoggedDraftId(null);
            afterAction(next);
          }}
        />
      )}
      {view !== "log" && drafts === null && error === null && <p class="muted">Đang tải…</p>}
      {drafts !== null && drafts.length === 0 && (
        <p class="muted">{view === "open" ? "Không có nháp nào đang chờ." : "Chưa có nháp nào đã xử lý."}</p>
      )}
      {drafts !== null && view === "open" &&
        groupByConversation(drafts).map((group) => (
          <section key={group.key} class="stack" aria-label={group.label}>
            <h3 class="card__title">
              {group.label} <span class="muted small">{group.thread}</span>
            </h3>
            {group.drafts.map((draft) => (
              <OpenDraftCard key={`${draft.id}:${draft.version}`} instance={instance} draft={draft} draftApi={draftApi} onDone={afterAction} />
            ))}
          </section>
        ))}
      {drafts !== null && view === "closed" && drafts.map((draft) => <ClosedDraftCard key={draft.id} draft={draft} />)}
      {nextCursor !== null && (
        <div class="actions">
          <button type="button" class="button" onClick={loadMore}>
            Xem thêm
          </button>
        </div>
      )}
    </section>
  );
}
