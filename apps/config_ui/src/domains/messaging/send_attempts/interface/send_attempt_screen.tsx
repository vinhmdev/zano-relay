import { useEffect, useRef, useState } from "preact/hooks";
import { DateTimeFormatService } from "../../../../shared/format/date_time_format_service.ts";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { DetailItem } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { SendAttempt, SendAttemptAction, SendAttemptApi, SendAttemptFilter, SendAttemptStatus, SendOrigin } from "../models/send_attempt_model.ts";

export interface SendAttemptScreenProps {
  instance: string;
  sendAttemptApi: SendAttemptApi;
  /** the owner wants to see the draft an attempt sent (or whose notice it was) */
  onOpenDraft: (draftId: number) => void;
}

const ACTION_LABELS: Record<SendAttemptAction, string> = {
  send_message: "Gửi tin",
  send_image: "Gửi ảnh",
  send_file: "Gửi tệp",
  react_to_message: "Thả biểu cảm",
  undo_message: "Thu hồi tin",
  mark_conversation_read: "Đánh dấu đã đọc",
};

const STATUS_LABELS: Record<SendAttemptStatus, string> = {
  pending: "Đang gửi",
  sent: "Xong",
  dry_run: "Chạy thử",
  refused: "Không gửi",
  failed: "Lỗi",
};

const STATUS_TONES: Record<SendAttemptStatus, string> = { pending: "info", sent: "ok", dry_run: "neutral", refused: "warn", failed: "bad" };

const ORIGIN_LABELS: Record<SendOrigin, string> = {
  mcp: "Agent",
  owner_ui: "Chủ tài khoản, trên trang này",
  owner_zalo: "Chủ tài khoản, trong Cloud của tôi",
  system: "Zano-relay tự gửi thông báo",
};

const EMPTY_FILTER: SendAttemptFilter = { action: null, status: null, origin: null, conversation: null };

/** A send takes seconds; one still open after this long belongs to a process that ended in the middle. */
const STUCK_AFTER_MS = 10 * 60_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

function statusOf(attempt: SendAttempt, nowMs: number): { label: string; tone: string } {
  if (attempt.status === "pending" && nowMs - attempt.created_at > STUCK_AFTER_MS) return { label: "Chưa rõ kết quả", tone: "warn" };
  return { label: STATUS_LABELS[attempt.status], tone: STATUS_TONES[attempt.status] };
}

/** What was written, for the owner to recognise it: the text of a message, the caption or the file of an upload. */
function contentItems(attempt: SendAttempt): DetailItem[] {
  const items: DetailItem[] = [];
  const { text, caption, path, reaction } = attempt.request;
  if (typeof text === "string" && text !== "") items.push({ label: "Nội dung", value: text, isCode: false, canCopy: false });
  if (typeof caption === "string" && caption !== "") items.push({ label: "Chú thích ảnh", value: caption, isCode: false, canCopy: false });
  if (typeof path === "string" && path !== "") items.push({ label: "Tệp", value: path });
  if (typeof reaction === "string" && reaction !== "") items.push({ label: "Biểu cảm", value: reaction, isCode: false, canCopy: false });
  items.push({ label: "Mã lần gửi", value: String(attempt.id) });
  return items;
}

interface FilterSelectProps<T extends string> {
  label: string;
  anyLabel: string;
  labels: Record<T, string>;
  value: T | null;
  onChange: (value: T | null) => void;
}

function FilterSelect<T extends string>({ label, anyLabel, labels, value, onChange }: FilterSelectProps<T>) {
  const values = Object.keys(labels) as T[];
  return (
    <label class="field field--inline">
      <span class="field__label">{label}</span>
      <select class="field__input" value={value ?? ""} onChange={(event) => onChange(values.find((item) => item === event.currentTarget.value) ?? null)}>
        <option value="">{anyLabel}</option>
        {values.map((item) => (
          <option key={item} value={item}>
            {labels[item]}
          </option>
        ))}
      </select>
    </label>
  );
}

interface AttemptRowProps {
  attempt: SendAttempt;
  onOpenDraft: (draftId: number) => void;
  onPickConversation: ((conversation: { id: number; label: string }) => void) | null;
}

function AttemptRow({ attempt, onOpenDraft, onPickConversation }: AttemptRowProps) {
  const status = statusOf(attempt, Date.now());
  const label = attempt.target_label ?? (attempt.conversation_id === null ? "Chưa rõ hội thoại" : "Hội thoại không tên");
  const { conversation_id: conversationId, draft_id: draftId } = attempt;
  return (
    <li class="entries__item send-log__item" data-testid={`attempt-${attempt.id}`}>
      <div class="entries__line">
        <span class="policy-row__name">
          <strong>{label}</strong>
          {attempt.thread_type !== null && <span class="muted small">{attempt.thread_type === "group" ? " Nhóm" : " Chat 1-1"}</span>}
        </span>
        <span class={`pill pill--${status.tone}`}>{status.label}</span>
      </div>
      <p class="small">
        {ACTION_LABELS[attempt.action]} · {ORIGIN_LABELS[attempt.origin]} · <span class="muted">{DateTimeFormatService.formatAt(attempt.created_at)}</span>
      </p>
      {attempt.reason !== null && <p class={`small wrap${attempt.status === "failed" ? " text-bad" : ""}`}>Lý do: {attempt.reason}</p>}
      <div class="send-log__links small">
        {draftId !== null && (
          <button type="button" class="button button--link button--small" onClick={() => onOpenDraft(draftId)}>
            Xem nháp
          </button>
        )}
        {onPickConversation !== null && conversationId !== null && (
          <button type="button" class="button button--link button--small" onClick={() => onPickConversation({ id: conversationId, label })}>
            Chỉ xem hội thoại này
          </button>
        )}
        <DetailDisclosureScreen items={contentItems(attempt)} />
      </div>
    </li>
  );
}

/**
 * Nhật ký gửi (ADR-0007 §12 item 6): every write Zano-relay tried, newest first, with who asked, how it ended and why.
 * Read-only. A message a conversation's mode held back as a draft is on the Nháp lists, not here: nothing was sent.
 */
export function SendAttemptScreen({ instance, sendAttemptApi, onOpenDraft }: SendAttemptScreenProps) {
  const [filter, setFilter] = useState<SendAttemptFilter>(EMPTY_FILTER);
  const [attempts, setAttempts] = useState<SendAttempt[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  /** counts the lists started: an older page that arrives after the filter changed belongs to another list */
  const listNumber = useRef(0);

  useEffect(() => {
    let isCancelled = false;
    listNumber.current += 1;
    setError(null);
    setIsLoadingMore(false);
    setNextCursor(null);
    sendAttemptApi.listSendAttempts(instance, filter, null).then(
      (page) => {
        if (isCancelled) return;
        setAttempts(page.items);
        setNextCursor(page.next_cursor);
      },
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [instance, sendAttemptApi, filter, reloadCount]);

  const loadMore = (): void => {
    if (nextCursor === null) return;
    const list = listNumber.current;
    setIsLoadingMore(true);
    sendAttemptApi.listSendAttempts(instance, filter, nextCursor).then(
      (page) => {
        if (list !== listNumber.current) return;
        setAttempts((current) => [...(current ?? []), ...page.items]);
        setNextCursor(page.next_cursor);
        setIsLoadingMore(false);
      },
      (failure: unknown) => {
        if (list !== listNumber.current) return;
        setIsLoadingMore(false);
        setError(messageOf(failure));
      },
    );
  };

  const isFiltered = filter.action !== null || filter.status !== null || filter.origin !== null || filter.conversation !== null;
  return (
    <section class="stack" aria-label="Nhật ký gửi">
      <p class="muted small">Mọi lần Zano-relay ghi lên Zalo, mới nhất ở trên, kể cả lần không gửi. Tin được giữ lại thành nháp nằm ở Đang chờ.</p>
      <div class="actions">
        <FilterSelect label="Kết quả" anyLabel="Mọi kết quả" labels={STATUS_LABELS} value={filter.status} onChange={(status) => setFilter({ ...filter, status })} />
        <FilterSelect label="Ai gửi" anyLabel="Mọi người gửi" labels={ORIGIN_LABELS} value={filter.origin} onChange={(origin) => setFilter({ ...filter, origin })} />
        <FilterSelect label="Việc" anyLabel="Mọi việc" labels={ACTION_LABELS} value={filter.action} onChange={(action) => setFilter({ ...filter, action })} />
      </div>
      {isFiltered && (
        <p class="small">
          {filter.conversation !== null && <>Chỉ hội thoại “{filter.conversation.label}”. </>}
          <button type="button" class="button button--link button--small" onClick={() => setFilter(EMPTY_FILTER)}>
            Bỏ lọc
          </button>
        </p>
      )}
      <div class="actions">
        <button type="button" class="button button--small" onClick={() => setReloadCount((count) => count + 1)}>
          Làm mới nhật ký
        </button>
      </div>
      {error !== null && <p class="notice notice--bad">{error}</p>}
      {attempts === null && error === null && <p class="muted">Đang tải…</p>}
      {attempts !== null && attempts.length === 0 && <p class="muted">{isFiltered ? "Không có lần gửi nào khớp bộ lọc." : "Chưa có lần gửi nào."}</p>}
      {attempts !== null && attempts.length > 0 && (
        <ol class="entries" aria-label="Các lần gửi, mới nhất trước">
          {attempts.map((attempt) => (
            <AttemptRow
              key={attempt.id}
              attempt={attempt}
              onOpenDraft={onOpenDraft}
              onPickConversation={filter.conversation === null ? (conversation) => setFilter({ ...filter, conversation }) : null}
            />
          ))}
        </ol>
      )}
      {nextCursor !== null && (
        <div class="actions">
          <button type="button" class="button" disabled={isLoadingMore} onClick={loadMore}>
            {isLoadingMore ? "Đang tải…" : "Xem thêm"}
          </button>
        </div>
      )}
    </section>
  );
}
