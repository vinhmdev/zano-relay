import { useEffect, useState } from "preact/hooks";
import { ApiRequestError } from "../../../../core/http/api_client_adapter.ts";
import { DateTimeFormatService } from "../../../../shared/format/date_time_format_service.ts";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type {
  ConversationPolicyFilter, ConversationPolicyRow, ConversationPolicyUpdate, GroupTrigger, PolicyChange, SendMode, SendPolicyApi, SendPolicyDefaults,
} from "../models/send_policy_model.ts";

export interface SendPolicyScreenProps {
  instance: string;
  sendPolicyApi: SendPolicyApi;
}

interface Notice {
  tone: "ok" | "info" | "warn" | "bad";
  text: string;
}

type View = "conversations" | "history";

const MODE_LABELS: Record<SendMode, string> = { auto_send: "Cho phép", draft_only: "Chỉ nháp", blocked: "Chặn" };
const TRIGGER_LABELS: Record<GroupTrigger, string> = { mention_only: "Chỉ khi được tag", needs_answer: "Khi cần trả lời" };
const MODES: readonly SendMode[] = ["auto_send", "draft_only", "blocked"];
const TRIGGERS: readonly GroupTrigger[] = ["mention_only", "needs_answer"];
const CHANGER_LABELS: Record<NonNullable<PolicyChange["changed_by"]>, string> = {
  import: "Nhập từ danh sách gửi cũ",
  owner_ui: "Trang cấu hình",
  cli: "CLI",
};
const EMPTY_FILTER: ConversationPolicyFilter = { query: "", threadType: null, mode: null, isHiddenOnly: false };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

function isMode(value: string): value is SendMode {
  return (MODES as readonly string[]).includes(value);
}

function isTrigger(value: string): value is GroupTrigger {
  return (TRIGGERS as readonly string[]).includes(value);
}

/** One side of a history row, as the owner reads it: "Chỉ nháp, ẩn khỏi agent". */
function describeSide(side: Record<string, unknown> | null | undefined): string {
  if (side === null || side === undefined) return "mặc định";
  const parts: string[] = [];
  for (const key of ["mode", "default_user_mode", "default_group_mode"]) {
    const value = side[key];
    const prefix = key === "default_user_mode" ? "1-1: " : key === "default_group_mode" ? "nhóm: " : "";
    if (typeof value === "string" && isMode(value)) parts.push(`${prefix}${MODE_LABELS[value]}`);
    else if (key === "mode" && value === null) parts.push("chế độ mặc định");
  }
  for (const key of ["group_trigger", "default_group_trigger"]) {
    const value = side[key];
    if (typeof value === "string" && isTrigger(value)) parts.push(TRIGGER_LABELS[value].toLowerCase());
  }
  if (side.is_hidden_from_mcp === true) parts.push("ẩn khỏi agent");
  else if (side.is_hidden_from_mcp === false) parts.push("agent đọc được");
  return parts.length === 0 ? "mặc định" : parts.join(", ");
}

/** What one change did, in one sentence for the notice above the list. */
function changeNotice(row: ConversationPolicyRow): Notice {
  const discarded = row.discarded_draft_count ?? 0;
  const mode = MODE_LABELS[row.mode];
  const hidden = row.is_hidden_from_mcp ? " Hội thoại đang ẩn khỏi agent." : "";
  if (row.mode === "blocked") {
    const drafts = discarded > 0 ? ` Đã bỏ ${discarded} nháp đang chờ của hội thoại này.` : "";
    return { tone: "warn", text: `${row.name}: Chặn. Agent không được ping và không gửi, không tạo nháp ở đây.${drafts}${hidden}` };
  }
  return { tone: "ok", text: `${row.name}: ${mode}${row.is_explicit ? "" : " (mặc định)"}.${hidden}` };
}

interface DefaultsCardProps {
  instance: string;
  sendPolicyApi: SendPolicyApi;
  defaults: SendPolicyDefaults;
  onSaved: (defaults: SendPolicyDefaults, notice: Notice) => void;
}

/** The modes for conversations without their own: 1-1, groups, and when agents act in a group. */
function DefaultsCard({ instance, sendPolicyApi, defaults, onSaved }: DefaultsCardProps) {
  const [userMode, setUserMode] = useState<SendMode>(defaults.default_user_mode);
  const [groupMode, setGroupMode] = useState<SendMode>(defaults.default_group_mode);
  const [trigger, setTrigger] = useState<GroupTrigger>(defaults.default_group_trigger);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isDirty = userMode !== defaults.default_user_mode || groupMode !== defaults.default_group_mode || trigger !== defaults.default_group_trigger;

  const save = async (): Promise<void> => {
    setIsBusy(true);
    setError(null);
    try {
      const saved = await sendPolicyApi.setDefaults(instance, {
        version: defaults.version, default_user_mode: userMode, default_group_mode: groupMode, default_group_trigger: trigger,
      });
      onSaved(saved, { tone: "ok", text: "Đã lưu chế độ mặc định. Agent đang chạy theo ngay ở lần ghi kế tiếp." });
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <article class="card" aria-label="Chế độ mặc định">
      <h3 class="card__title">Mặc định cho hội thoại chưa đặt riêng</h3>
      <div class="actions">
        <label class="field field--inline">
          <span class="field__label">Chat 1-1</span>
          <select class="field__input" value={userMode} disabled={isBusy} onChange={(event) => isMode(event.currentTarget.value) && setUserMode(event.currentTarget.value)}>
            {MODES.map((mode) => <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>)}
          </select>
        </label>
        <label class="field field--inline">
          <span class="field__label">Nhóm</span>
          <select class="field__input" value={groupMode} disabled={isBusy} onChange={(event) => isMode(event.currentTarget.value) && setGroupMode(event.currentTarget.value)}>
            {MODES.map((mode) => <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>)}
          </select>
        </label>
        <label class="field field--inline">
          <span class="field__label">Agent làm việc trong nhóm</span>
          <select class="field__input" value={trigger} disabled={isBusy} onChange={(event) => isTrigger(event.currentTarget.value) && setTrigger(event.currentTarget.value)}>
            {TRIGGERS.map((item) => <option key={item} value={item}>{TRIGGER_LABELS[item]}</option>)}
          </select>
        </label>
      </div>
      <dl class="facts small">
        <div class="facts__row">
          <dt>Gửi tin qua MCP</dt>
          <dd>{defaults.is_send_enabled ? "Đang bật" : "Đang tắt: agent không gửi thẳng được; tin vào hội thoại Chỉ nháp vẫn thành nháp"}</dd>
        </div>
        <div class="facts__row">
          <dt>Giới hạn</dt>
          <dd>{defaults.config.per_minute} tin mỗi phút, {defaults.config.per_hour} tin mỗi giờ (tính cả nháp được duyệt)</dd>
        </div>
        <div class="facts__row">
          <dt>Chạy thử</dt>
          <dd>{defaults.config.is_dry_run ? "Đang bật: không tin nào gửi thật" : "Tắt"}</dd>
        </div>
      </dl>
      {defaults.is_allowlist_ignored && (
        <div class="notice notice--warn small" data-testid="policy-allowlist-ignored">
          <p>Danh sách gửi cũ trong file cấu hình đã đổi sau lần nhập đầu tiên. Danh sách đó không còn được dùng: đặt chế độ ở đây.</p>
          <DetailDisclosureScreen kind="info" summary="Danh sách gửi cũ là gì" items={[{ label: "Khoá trong file cấu hình", value: "send.allowlist", canCopy: false }]} />
        </div>
      )}
      <DetailDisclosureScreen
        summary="Đổi giới hạn hoặc chạy thử"
        items={[{ label: "File cấu hình", value: defaults.config.config_file, copyLabel: "Sao chép đường dẫn" }]}
        testId="policy-defaults-details"
      >
        Giới hạn số tin và chạy thử đổi trong file cấu hình, rồi khởi động lại agent.
      </DetailDisclosureScreen>
      {error !== null && <p class="notice notice--bad small">{error}</p>}
      <div class="actions">
        <button type="button" class="button button--primary" disabled={isBusy || !isDirty} onClick={() => void save()}>
          Lưu mặc định
        </button>
      </div>
    </article>
  );
}

interface PolicyRowProps {
  instance: string;
  row: ConversationPolicyRow;
  defaults: SendPolicyDefaults | null;
  sendPolicyApi: SendPolicyApi;
  onDone: (notice: Notice, row: ConversationPolicyRow | null) => void;
}

/** One conversation: its mode, the group trigger, and "Ẩn khỏi agent". A change is saved at once. */
function PolicyRow({ instance, row, defaults, sendPolicyApi, onDone }: PolicyRowProps) {
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isGroup = row.thread_type === "group";
  const defaultMode = defaults === null ? null : isGroup ? defaults.default_group_mode : defaults.default_user_mode;
  const defaultTrigger = defaults?.default_group_trigger ?? null;

  const save = async (update: Omit<ConversationPolicyUpdate, "version">): Promise<void> => {
    setIsBusy(true);
    setError(null);
    try {
      const saved = await sendPolicyApi.setPolicy(instance, row.conversation_id, { version: row.version ?? null, ...update });
      onDone(changeNotice(saved), saved);
    } catch (failure) {
      if (failure instanceof ApiRequestError && failure.code === "version_conflict") {
        onDone({ tone: "warn", text: `${failure.message} Danh sách đã tải lại.` }, null);
      } else {
        setError(messageOf(failure));
      }
    } finally {
      setIsBusy(false);
    }
  };

  const onMode = (value: string): void => {
    if (value === "default") void save({ mode: null });
    else if (isMode(value)) void save({ mode: value });
  };
  const onTrigger = (value: string): void => {
    if (value === "default") void save({ group_trigger: null });
    else if (isTrigger(value)) void save({ group_trigger: value });
  };

  return (
    <li class="entries__item" data-testid={`policy-${row.conversation_id}`}>
      <div class="entries__line">
        <span class="policy-row__name">
          <strong>{row.name}</strong> <span class="muted small">{isGroup ? "Nhóm" : "Chat 1-1"}</span>
          {row.is_hidden_from_mcp && <span class="pill pill--warn">Ẩn khỏi agent</span>}
        </span>
        <span class="muted small">
          {row.last_message_at === null || row.last_message_at === undefined ? "Chưa có tin" : `Tin gần nhất ${DateTimeFormatService.formatAt(row.last_message_at)}`}
        </span>
      </div>
      <div class="policy-row__controls">
        <select
          class="field__input"
          aria-label={`Chế độ gửi của ${row.name}`}
          value={row.is_explicit ? row.mode : "default"}
          disabled={isBusy}
          onChange={(event) => onMode(event.currentTarget.value)}
        >
          <option value="default">Mặc định ({MODE_LABELS[defaultMode ?? row.mode]})</option>
          {MODES.map((mode) => <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>)}
        </select>
        {isGroup && (
          <select
            class="field__input"
            aria-label={`Khi nào agent làm việc trong ${row.name}`}
            value={row.is_trigger_explicit === true && row.group_trigger ? row.group_trigger : "default"}
            disabled={isBusy || row.mode === "blocked"}
            onChange={(event) => onTrigger(event.currentTarget.value)}
          >
            <option value="default">Mặc định ({TRIGGER_LABELS[defaultTrigger ?? row.group_trigger ?? "mention_only"]})</option>
            {TRIGGERS.map((item) => <option key={item} value={item}>{TRIGGER_LABELS[item]}</option>)}
          </select>
        )}
        <label class="small">
          <input
            type="checkbox"
            checked={row.is_hidden_from_mcp}
            disabled={isBusy}
            onChange={(event) => void save({ is_hidden_from_mcp: event.currentTarget.checked })}
          />{" "}
          Ẩn khỏi agent
        </label>
      </div>
      {error !== null && <p class="notice notice--bad small">{error}</p>}
    </li>
  );
}

function HistoryList({ instance, sendPolicyApi, reloadCount }: { instance: string; sendPolicyApi: SendPolicyApi; reloadCount: number }) {
  const [changes, setChanges] = useState<PolicyChange[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isCancelled = false;
    setError(null);
    sendPolicyApi.listChanges(instance, null).then(
      (page) => {
        if (isCancelled) return;
        setChanges(page.items);
        setNextCursor(page.next_cursor);
      },
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [instance, sendPolicyApi, reloadCount]);

  const loadMore = (): void => {
    if (nextCursor === null) return;
    sendPolicyApi.listChanges(instance, nextCursor).then(
      (page) => {
        setChanges((current) => [...(current ?? []), ...page.items]);
        setNextCursor(page.next_cursor);
      },
      (failure: unknown) => setError(messageOf(failure)),
    );
  };

  if (error !== null) return <p class="notice notice--bad">{error}</p>;
  if (changes === null) return <p class="muted">Đang tải…</p>;
  if (changes.length === 0) return <p class="muted">Chưa có thay đổi nào.</p>;
  return (
    <>
      <ol class="entries" aria-label="Lịch sử thay đổi quyền gửi">
        {changes.map((change, index) => (
          <li key={change.id ?? index} class="entries__item">
            <div class="entries__line small">
              <strong>{change.subject === "send_policy_defaults" ? "Chế độ mặc định" : (change.target_label ?? "Hội thoại")}</strong>
              <span class="muted">
                {change.changed_by === undefined ? "" : CHANGER_LABELS[change.changed_by]}
                {change.changed_at === undefined ? "" : ` · ${DateTimeFormatService.formatAt(change.changed_at)}`}
              </span>
            </div>
            <p class="small">
              {describeSide(change.before)} → {describeSide(change.after)}
            </p>
          </li>
        ))}
      </ol>
      {nextCursor !== null && (
        <div class="actions">
          <button type="button" class="button" onClick={loadMore}>
            Xem thêm
          </button>
        </div>
      )}
    </>
  );
}

/**
 * Quyền gửi (ADR-0007 §12 item 5): what agents may do in each conversation. Cho phép: send under the limits. Chỉ nháp:
 * propose a draft the owner sends on Nháp. Chặn: no ping, no write; agents still read. "Ẩn khỏi agent" hides the
 * conversation from every MCP read as well. The send switch on Tổng quan stays above all of these.
 */
export function SendPolicyScreen({ instance, sendPolicyApi }: SendPolicyScreenProps) {
  const [view, setView] = useState<View>("conversations");
  const [defaults, setDefaults] = useState<SendPolicyDefaults | null>(null);
  const [rows, setRows] = useState<ConversationPolicyRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [filter, setFilter] = useState<ConversationPolicyFilter>(EMPTY_FILTER);
  const [queryText, setQueryText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    let isCancelled = false;
    sendPolicyApi.getDefaults(instance).then(
      (next) => !isCancelled && setDefaults(next),
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [instance, sendPolicyApi, reloadCount]);

  useEffect(() => {
    if (view !== "conversations") return undefined;
    let isCancelled = false;
    setError(null);
    sendPolicyApi.listConversations(instance, filter, null).then(
      (page) => {
        if (isCancelled) return;
        setRows(page.items);
        setTotal(page.total);
        setNextCursor(page.next_cursor);
      },
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [instance, sendPolicyApi, view, filter, reloadCount]);

  const loadMore = (): void => {
    if (nextCursor === null) return;
    sendPolicyApi.listConversations(instance, filter, nextCursor).then(
      (page) => {
        setRows((current) => [...(current ?? []), ...page.items]);
        setNextCursor(page.next_cursor);
      },
      (failure: unknown) => setError(messageOf(failure)),
    );
  };

  const afterRow = (next: Notice, saved: ConversationPolicyRow | null): void => {
    setNotice(next);
    if (saved === null) setReloadCount((count) => count + 1);
    else setRows((current) => (current ?? []).map((row) => (row.conversation_id === saved.conversation_id ? saved : row)));
  };

  const afterDefaults = (saved: SendPolicyDefaults, next: Notice): void => {
    setDefaults(saved);
    setNotice(next);
    setReloadCount((count) => count + 1);
  };

  const search = (event: Event): void => {
    event.preventDefault();
    setFilter((current) => ({ ...current, query: queryText }));
  };

  return (
    <section class="screen">
      <div class="screen__head">
        <h2 class="screen__title">Quyền gửi</h2>
        <button type="button" class="button" onClick={() => setReloadCount((count) => count + 1)}>
          Làm mới
        </button>
      </div>
      <p class="muted small">
        Mỗi hội thoại có một chế độ. Cho phép: agent gửi được, trong giới hạn số tin. Chỉ nháp: tin agent gửi được giữ lại thành nháp, bạn duyệt ở mục Nháp rồi mới gửi.
        Chặn: agent không được ping, không gửi, không tạo nháp, nhưng vẫn đọc được. "Ẩn khỏi agent" giấu hẳn hội thoại khỏi mọi công cụ đọc,
        tìm kiếm của MCP. Công tắc "Cho phép gửi tin qua Zalo" ở Tổng quan đứng trên tất cả: tắt thì agent không gửi thẳng ở đâu cả, nhưng tin vào hội thoại Chỉ nháp vẫn thành nháp.
      </p>
      <div class="segmented" role="tablist" aria-label="Quyền gửi">
        {([["conversations", "Hội thoại"], ["history", "Lịch sử"]] as const).map(([item, label]) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={view === item}
            class={`segmented__item${view === item ? " segmented__item--on" : ""}`}
            onClick={() => { setNotice(null); setView(item); }}
          >
            {label}
          </button>
        ))}
      </div>
      {notice !== null && (
        <p class={`notice notice--${notice.tone}`} role="status" data-testid="policy-notice">
          {notice.text}
        </p>
      )}
      {error !== null && <p class="notice notice--bad">{error}</p>}
      {view === "history" && <HistoryList instance={instance} sendPolicyApi={sendPolicyApi} reloadCount={reloadCount} />}
      {view === "conversations" && (
        <>
          {defaults !== null && (
            <DefaultsCard
              key={`${defaults.version}`}
              instance={instance}
              sendPolicyApi={sendPolicyApi}
              defaults={defaults}
              onSaved={afterDefaults}
            />
          )}
          <form class="actions" role="search" aria-label="Lọc hội thoại" onSubmit={search}>
            <label class="field field--inline">
              <span class="field__label">Tìm theo tên</span>
              <input class="field__input" value={queryText} onInput={(event) => setQueryText(event.currentTarget.value)} />
            </label>
            <label class="field">
              <span class="field__label">Loại</span>
              <select
                class="field__input"
                value={filter.threadType ?? "all"}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setFilter((current) => ({ ...current, threadType: value === "user" || value === "group" ? value : null }));
                }}
              >
                <option value="all">Tất cả</option>
                <option value="user">Chat 1-1</option>
                <option value="group">Nhóm</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Chế độ</span>
              <select
                class="field__input"
                value={filter.mode ?? "all"}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setFilter((current) => ({ ...current, mode: isMode(value) ? value : null }));
                }}
              >
                <option value="all">Tất cả</option>
                {MODES.map((mode) => <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>)}
              </select>
            </label>
            <label class="small">
              <input
                type="checkbox"
                checked={filter.isHiddenOnly}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setFilter((current) => ({ ...current, isHiddenOnly: checked }));
                }}
              />{" "}
              Chỉ hội thoại ẩn
            </label>
            <button type="submit" class="button">
              Tìm
            </button>
          </form>
          {rows === null && error === null && <p class="muted">Đang tải…</p>}
          {rows !== null && rows.length === 0 && <p class="muted">Không có hội thoại nào khớp.</p>}
          {rows !== null && rows.length > 0 && (
            <>
              <p class="muted small">{total} hội thoại</p>
              <ul class="entries" aria-label="Hội thoại và quyền gửi">
                {rows.map((row) => (
                  <PolicyRow
                    key={`${row.conversation_id}:${row.version ?? 0}`}
                    instance={instance}
                    row={row}
                    defaults={defaults}
                    sendPolicyApi={sendPolicyApi}
                    onDone={afterRow}
                  />
                ))}
              </ul>
            </>
          )}
          {nextCursor !== null && (
            <div class="actions">
              <button type="button" class="button" onClick={loadMore}>
                Xem thêm
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
