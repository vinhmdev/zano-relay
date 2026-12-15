import { useEffect, useRef, useState } from "preact/hooks";
import { ApiRequestError } from "../../../../core/http/api_client_adapter.ts";
import { DateTimeFormatService } from "../../../../shared/format/date_time_format_service.ts";
import { PhoneSyncRangeService } from "../services/phone_sync_range_service.ts";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type {
  PhoneSyncRange,
  PhoneSyncRequest,
  PhoneSyncStatus,
  PeriodicSyncScope,
  SyncApi,
  SyncOverview,
  SyncRun,
  SyncRunStatus,
  SyncScope,
} from "../models/sync_overview_model.ts";

export interface SyncScreenProps {
  instance: string;
  syncApi: SyncApi;
  /** Polls a running sync or phone sync every 2 s (ADR-0007 §13). */
  pollIntervalMs?: number;
}

const RUN_STATUS_LABELS: Record<SyncRunStatus, string> = {
  running: "Đang chạy",
  done: "Xong",
  error: "Lỗi",
  stopped: "Đã dừng",
};

const RUN_STATUS_TONES: Record<SyncRunStatus, string> = {
  running: "info",
  done: "ok",
  error: "bad",
  stopped: "warn",
};

const PHONE_STATUS_LABELS: Record<PhoneSyncStatus, string> = {
  queued: "Đang chờ tiến trình nền nhận",
  running: "Đang chạy",
  done: "Xong",
  error: "Lỗi",
  cancelled: "Đã hủy",
};

const PHONE_STATUS_TONES: Record<PhoneSyncStatus, string> = {
  queued: "info",
  running: "info",
  done: "ok",
  error: "bad",
  cancelled: "warn",
};

const SCOPE_LABELS: Record<SyncScope, string> = {
  all: "Tất cả",
  contacts: "Danh bạ",
  groups: "Nhóm",
};

/** Periodic sync's scopes (config `sync.scopes`), in the words the rest of the page uses (QA f61147f finding 3). */
const PERIODIC_SCOPE_LABELS: Record<PeriodicSyncScope, string> = {
  contacts: "danh bạ",
  groups: "nhóm",
  group_history: "lịch sử nhóm",
};

const KIND_LABELS: Record<string, string> = {
  sync: "Đồng bộ",
  listen: "Nghe tin",
};

/**
 * Vietnamese words for every count the server puts in a summary (QA F3): a sync run (AccountSyncSummary), a listener
 * run (ListenerSummary), the `ingest` counters nested in both, and a phone sync result (snake_case). A key missing
 * here is still shown, under its own name, so a new server count is never hidden.
 */
const SUMMARY_LABELS: Record<string, string> = {
  friends: "bạn bè",
  groups: "nhóm",
  members: "thành viên nhóm",
  groupHistoryPages: "trang lịch sử nhóm",
  phoneConversations: "hội thoại có tin đã lưu từ điện thoại",
  phone_conversations: "hội thoại có tin đã lưu từ điện thoại",
  phoneConversationsWithoutMessages: "hội thoại không có tin nào lưu được",
  phone_conversations_without_messages: "hội thoại không có tin nào lưu được",
  phoneConversationsReceived: "hội thoại điện thoại gửi",
  phone_conversations_received: "hội thoại điện thoại gửi",
  phoneUnresolved: "hội thoại không xác định id",
  phone_unresolved: "hội thoại không xác định id",
  phoneMessagesSkipped: "tin bỏ qua không lưu được",
  phone_messages_skipped: "tin bỏ qua không lưu được",
  phonePartsFailed: "phần lịch sử điện thoại lỗi",
  phone_parts_failed: "phần lịch sử điện thoại lỗi",
  apiCalls: "lời gọi API",
  api_calls: "lời gọi API",
  messagesInserted: "tin mới",
  messages_new: "tin mới",
  messagesUpdated: "tin cập nhật",
  messages_updated: "tin cập nhật",
  edits: "tin đã sửa",
  reactions: "biểu cảm",
  undos: "tin thu hồi",
  events: "sự kiện nhóm, bạn bè",
  connects: "lần kết nối",
  reconnects: "lần kết nối lại",
  handlerErrors: "lỗi khi xử lý tin",
  messages: "tin nhắn",
  conversations: "hội thoại",
};

/** Not counts: the account's internal id. Text fields (stop reason, errors) are not counts either and are left out. */
const SUMMARY_HIDDEN = new Set(["accountId"]);

/** The counts of a summary, with the nested `ingest` counters flattened in (in the server's order). */
function summaryCounts(summary: Record<string, unknown> | null | undefined): Array<[string, number]> {
  const counts: Array<[string, number]> = [];
  for (const [key, value] of Object.entries(summary ?? {})) {
    if (SUMMARY_HIDDEN.has(key)) continue;
    if (typeof value === "number") counts.push([key, value]);
    else if (key === "ingest" && typeof value === "object" && value !== null) {
      for (const [inner, count] of Object.entries(value)) if (typeof count === "number") counts.push([inner, count]);
    }
  }
  return counts;
}

/** How the owner gives the phone sync range (ADR-0009): no 30-day cap any more. */
const RANGE_KIND_LABELS: Record<PhoneSyncRange["kind"], string> = {
  days: "Số ngày gần đây",
  date: "Từ ngày",
  all: "Toàn bộ lịch sử",
};

/** One-tap day counts; any other number can be typed. */
const DAY_PRESETS: readonly number[] = [7, 30, 90, 365];

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

/**
 * The counts an owner looks for first (new messages, conversations, contacts); the rest (API calls, reconnects,
 * conversations without an id) are kept for Chi tiết (owner rule 12/12/2026).
 */
const SUMMARY_MAIN_KEYS: readonly string[] = [
  "messagesInserted",
  "messages_new",
  "messages",
  "conversations",
  "phoneConversations",
  "phone_conversations",
  "friends",
  "groups",
];

function countLine([key, value]: [string, number]) {
  return (
    <li key={key}>
      {SUMMARY_LABELS[key] ?? key}: {value.toLocaleString("vi-VN")}
    </li>
  );
}

/** A run's main counts in one line, every count and the run's own number behind "Chi tiết". */
function SummaryList({ summary, runLabel }: { summary: Record<string, unknown> | null | undefined; runLabel?: string }) {
  const counts = summaryCounts(summary);
  if (counts.length === 0 && runLabel === undefined) return null;
  // a zero on the line says nothing ("hội thoại từ điện thoại: 0" on a plain sync); every count, zeros too, is in Chi tiết
  const main = counts.filter(([key, value]) => SUMMARY_MAIN_KEYS.includes(key) && value > 0);
  return (
    <>
      {main.length > 0 && <ul class="summary">{main.map(countLine)}</ul>}
      {/* a finished run that found nothing still says so (review b9d0863 #8) */}
      {main.length === 0 && counts.length > 0 && <p class="summary">Không có gì mới.</p>}
      <DetailDisclosureScreen summary="Chi tiết lần chạy">
        {runLabel !== undefined && <p class="muted small">{runLabel}</p>}
        {counts.length > 0 && <ul class="summary summary--all">{counts.map(countLine)}</ul>}
      </DetailDisclosureScreen>
    </>
  );
}

/** Answers that will not change by asking again: not allowed, or the run is gone. Anything else may be a blip. */
const FINAL_ERROR_STATUSES: readonly number[] = [401, 403, 404];

const isFinalError = (failure: unknown): boolean => failure instanceof ApiRequestError && FINAL_ERROR_STATUSES.includes(failure.status);

/**
 * Polls `load` every `intervalMs` while `isActive(latest)` holds; stops on a final state, on an answer that will not
 * change (FINAL_ERROR_STATUSES) and on unmount. One failed poll shows its error and the next one is still made; the
 * error goes away on the next success. Returns the latest value (or the start value).
 */
function usePolledValue<T>(start: T | null, load: (value: T) => Promise<T>, isActive: (value: T) => boolean, intervalMs: number) {
  const [value, setValue] = useState<T | null>(start);
  const [error, setError] = useState<string | null>(null);
  /** counts failed polls, so that a failure (the value stays the same) still schedules the next poll */
  const [failedPolls, setFailedPolls] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    setValue(start);
    setError(null);
  }, [start]);

  useEffect(() => {
    if (value === null || !isActive(value)) return undefined;
    let isCancelled = false;
    const timer = setTimeout(() => {
      loadRef.current(value).then(
        (next) => {
          if (isCancelled) return;
          setValue(next);
          setError(null);
        },
        (failure: unknown) => {
          if (isCancelled) return;
          setError(messageOf(failure));
          if (!isFinalError(failure)) setFailedPolls((count) => count + 1);
        },
      );
    }, intervalMs);
    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [value, failedPolls, intervalMs, isActive]);

  return { value, error };
}

/** A line of "Các lần đồng bộ gần đây": a run (with the failed phone request that started it), or a failed phone request that never started one. */
type RecentEntry = { type: "run"; run: SyncRun; request: PhoneSyncRequest | null } | { type: "request"; request: PhoneSyncRequest };

interface PhonePullNotes {
  stored: number;
  /** conversations that arrived with nothing storable in them */
  withoutMessages: number;
  received: number;
  skipped: number;
  partsFailed: number;
  stoppedBecause: string | null;
  /** it stopped because too many messages could not be stored: a re-run gives the same result */
  tooManyNotStored: boolean;
}

const LEGACY_STOP_PREFIX = "phone_sync: ";
const LEGACY_PARTITION_PREFIX = "phone sync partition ";

function numField(record: Record<string, unknown> | null | undefined, snake: string, camel: string): number {
  if (!record) return 0;
  const raw = record[snake] ?? record[camel];
  const n = typeof raw === "number" ? raw : Number(raw ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function legacyStoppedError(record: Record<string, unknown> | null | undefined): string | null {
  if (!record || !Array.isArray(record.errors)) return null;
  const hit = (record.errors as unknown[]).find((e): e is string => typeof e === "string" && e.startsWith(LEGACY_STOP_PREFIX));
  return hit ? hit.slice(LEGACY_STOP_PREFIX.length) : null;
}

/** Failed history parts of a v0.1.1 row, which lists them only in `errors`. */
function legacyPartitionCount(record: Record<string, unknown> | null | undefined): number {
  if (!record || !Array.isArray(record.errors)) return 0;
  return (record.errors as unknown[]).filter((e) => typeof e === "string" && e.startsWith(LEGACY_PARTITION_PREFIX)).length;
}

/** Counts and stop state of a phone pull, supporting both snake_case results, camelCase run summaries and v0.1.1 rows. */
function phonePullNotes(record: Record<string, unknown> | null | undefined): PhonePullNotes {
  const rawStop = record?.phone_stopped_because ?? record?.phoneStoppedBecause;
  const explicitStop = typeof rawStop === "string" && rawStop.trim() !== "" ? rawStop : null;
  return {
    stored: numField(record, "phone_conversations", "phoneConversations"),
    withoutMessages: numField(record, "phone_conversations_without_messages", "phoneConversationsWithoutMessages"),
    received: numField(record, "phone_conversations_received", "phoneConversationsReceived"),
    skipped: numField(record, "phone_messages_skipped", "phoneMessagesSkipped"),
    partsFailed: numField(record, "phone_parts_failed", "phonePartsFailed") || legacyPartitionCount(record),
    stoppedBecause: explicitStop ?? legacyStoppedError(record),
    tooManyNotStored: record?.phone_too_many_not_stored === true || record?.phoneTooManyNotStored === true,
  };
}

/**
 * True when the pull really got somewhere: the phone sent conversations, something was stored, a history part failed or
 * too many messages were not stored. A request that never started (nobody picked it up in 60 s) or that the phone declined
 * has none of these: it did not stop "midway" and there is nothing "missing" to fill in, so its real reason is the text.
 */
function hasPullProgress(notes: PhonePullNotes): boolean {
  return notes.received > 0 || notes.stored > 0 || notes.withoutMessages > 0 || notes.partsFailed > 0 || notes.tooManyNotStored;
}

/** The pull was not whole, whatever its row says: a v0.1.1 listener wrote `done` for these. */
function isPullIncomplete(notes: PhonePullNotes): boolean {
  return notes.stoppedBecause !== null || notes.partsFailed > 0;
}

/** Why a pull was not whole, when its row gives no reason of its own. */
function incompleteReason(notes: PhonePullNotes): string | null {
  return notes.stoppedBecause ?? (notes.partsFailed > 0 ? `điện thoại không gửi được ${notes.partsFailed.toLocaleString("vi-VN")} phần lịch sử` : null);
}

/**
 * The plain "dừng giữa chừng" sentence (with the technical reason under Chi tiết) is for a pull that got somewhere and then
 * failed or was stopped. A run that also syncs from the cloud may end in error for that part alone while its pull went
 * through, so unless `isPhoneOnly` the notes must say that the pull itself was not whole.
 */
function showsStoppedSentence(status: string, notes: PhonePullNotes | null, isPhoneOnly: boolean): boolean {
  if (notes === null || !hasPullProgress(notes)) return false;
  return status === "stopped" || ((status === "error" || status === "cancelled") && (isPhoneOnly || isPullIncomplete(notes)));
}

/**
 * What a stopped pull says in plain words: how far the storing got, and that a re-run fills in the rest. Counts are of
 * conversations that have messages stored; those that arrived with nothing storable are said apart. A pull whose save ran to
 * the end and only had too many messages not stored (no failed history part) is not called stopped midway.
 */
function stoppedSentence(notes: PhonePullNotes): string {
  const n = (value: number): string => value.toLocaleString("vi-VN");
  // the save ran to the end and the only problem is messages not stored: it did not stop midway, and it says so
  const isSavedButNotStored = notes.tooManyNotStored && notes.partsFailed === 0;
  const stored = notes.received > 0 ? `${n(notes.stored)}/${n(notes.received)}` : n(notes.stored);
  const parts = [
    isSavedButNotStored ? "Lượt kéo từ điện thoại đã lưu xong nhưng quá nhiều tin không lưu được." : "Lượt kéo từ điện thoại dừng giữa chừng.",
    notes.received > 0 || notes.stored > 0 ? `Đã lưu tin của ${stored} hội thoại` : "",
    notes.withoutMessages > 0 ? `${notes.received > 0 || notes.stored > 0 ? "; " : ""}${n(notes.withoutMessages)} hội thoại không có tin nào lưu được` : "",
  ].filter((part) => part !== "");
  const head = parts.length > 1 ? `${parts[0]} ${parts.slice(1).join("")}.` : parts[0];
  if (!notes.tooManyNotStored) return `${head} Chạy lại để bổ sung phần còn thiếu (tin đã lưu không bị lưu trùng).`;
  // a re-run gives the same result for them: no one is told to pull again for them
  return notes.partsFailed > 0
    ? `${head} Chạy lại chỉ bổ sung được các phần lịch sử điện thoại không gửi được; tin không lưu được vẫn không lưu được cho tới khi sửa nguyên nhân.`
    : `${head} Tin không lưu được sẽ vẫn không lưu được khi chạy lại; cần sửa nguyên nhân trước (xem Chi tiết lý do dừng).`;
}

/**
 * Notices for an incomplete pull, skipped messages, or failed history partitions. A pull that stopped after it got
 * somewhere says the plain sentence first and keeps its technical reason (SQLite's or Node's own words) one click away
 * under "Chi tiết lý do dừng"; an error that never got anywhere has its reason as the callers' visible paragraph instead.
 */
function PhonePullNotices({ isStopped, notes, reason = null }: { isStopped: boolean; notes: PhonePullNotes; reason?: string | null }) {
  if (!isStopped && notes.skipped === 0 && notes.partsFailed === 0) return null;
  return (
    <>
      {isStopped && <p class="notice notice--warn small">{stoppedSentence(notes)}</p>}
      {isStopped && reason !== null && reason !== "" && (
        <DetailDisclosureScreen summary="Chi tiết lý do dừng" items={[{ label: "Lý do kỹ thuật", value: reason, isCode: false, copyLabel: "Sao chép lý do" }]} />
      )}
      {notes.skipped > 0 && (
        <p class="notice notice--warn small">
          Bỏ qua {notes.skipped.toLocaleString("vi-VN")} tin không lưu được (tin không có thời gian dùng được, hoặc cơ sở dữ liệu từ chối).
        </p>
      )}
      {notes.partsFailed > 0 && (
        <p class="notice notice--warn small">
          Điện thoại không gửi được {notes.partsFailed.toLocaleString("vi-VN")} phần lịch sử; phần còn lại đã lưu.
        </p>
      )}
    </>
  );
}

/** Runs and failed phone requests, newest first; a request that started a run is shown with that run, once (QA df55bfe #4). */
function mergeRecent(runs: SyncRun[], failed: PhoneSyncRequest[]): RecentEntry[] {
  const runIds = new Set(runs.map((run) => run.id));
  const byRun = new Map(failed.filter((request) => request.run_id !== null && request.run_id !== undefined).map((request) => [request.run_id, request]));
  const entries: Array<{ at: number; entry: RecentEntry }> = runs.map((run) => ({
    at: run.started_at ?? 0,
    entry: { type: "run", run, request: byRun.get(run.id) ?? null },
  }));
  for (const request of failed) {
    if (request.run_id === null || request.run_id === undefined || !runIds.has(request.run_id)) {
      entries.push({ at: request.requested_at ?? 0, entry: { type: "request", request } });
    }
  }
  return entries.sort((a, b) => b.at - a.at).map(({ entry }) => entry);
}

/** "Khoảng: 7 ngày (từ 03/12/2026 17:23)" / "Khoảng: toàn bộ lịch sử" for a phone sync, or null when not known. */
function rangeLine(sinceMs: number | null | undefined, startedAtMs: number | null | undefined): string | null {
  if (sinceMs === null || sinceMs === undefined || startedAtMs === null || startedAtMs === undefined) return null;
  return `Khoảng: ${PhoneSyncRangeService.describeRange(sinceMs, startedAtMs)}`;
}

function RecentRunItem({ run, request }: { run: SyncRun; request: PhoneSyncRequest | null }) {
  const kind = run.kind === undefined ? "—" : (KIND_LABELS[run.kind] ?? run.kind);
  const range = run.phone_sync === true ? rangeLine(run.phone_since_ms, run.started_at) : null;
  const notes = phonePullNotes(run.summary ?? request?.result);
  const status: SyncRunStatus = run.status === "done" && (isPullIncomplete(notes) || request?.status === "error") ? "error" : run.status;
  const rawReason =
    status === "error"
      ? request?.reason && (!run.reason || run.reason.startsWith(LEGACY_STOP_PREFIX) || run.reason.startsWith(LEGACY_PARTITION_PREFIX))
        ? request.reason
        : notes.stoppedBecause ?? run.reason ?? request?.reason ?? null
      : run.reason ?? request?.reason ?? null;
  const reason = status === "done" && notes.skipped > 0 && rawReason?.startsWith("bỏ qua ") ? null : rawReason;
  const isStopped = showsStoppedSentence(status, notes, request !== null);
  const hasPhoneDetail = run.phone_sync === true || notes.stoppedBecause !== null || notes.received > 0 || notes.skipped > 0 || notes.partsFailed > 0;
  return (
    <li class="runs__item">
      <div class="runs__line">
        <span class={`pill pill--${RUN_STATUS_TONES[status]}`}>{RUN_STATUS_LABELS[status]}</span>
        <span>
          {kind}
          {run.phone_sync === true ? " từ điện thoại" : ""}
        </span>
        <span class="muted small">
          {DateTimeFormatService.formatAt(run.started_at)}
          {run.finished_at !== null && run.finished_at !== undefined && run.started_at !== undefined
            ? ` · ${DateTimeFormatService.formatDuration(run.finished_at - run.started_at)}`
            : ""}
        </span>
      </div>
      {range !== null && <p class="muted small">{range}</p>}
      {reason !== null && !isStopped && <p class={`${status === "done" ? "muted" : "text-bad"} small`}>{reason}</p>}
      {hasPhoneDetail && <PhonePullNotices isStopped={isStopped} notes={notes} reason={reason} />}
      <SummaryList summary={run.summary} runLabel={`Mã lần chạy: #${run.id}`} />
    </li>
  );
}

/** A phone sync request that ended before any run started (or whose run scrolled off), with its reason and any stored counts. */
function FailedPhoneRequestItem({ request }: { request: PhoneSyncRequest }) {
  const range = rangeLine(request.since_ms, request.requested_at);
  const notes = phonePullNotes(request.result);
  const status: PhoneSyncStatus = request.status === "done" && isPullIncomplete(notes) ? "error" : request.status;
  const reason = request.reason ?? incompleteReason(notes);
  const isStopped = showsStoppedSentence(status, notes, true);
  return (
    <li class="runs__item">
      <div class="runs__line">
        <span class={`pill pill--${PHONE_STATUS_TONES[status]}`}>{PHONE_STATUS_LABELS[status]}</span>
        <span>Kéo từ điện thoại</span>
        <span class="muted small">{DateTimeFormatService.formatAt(request.requested_at)}</span>
      </div>
      {range !== null && <p class="muted small">{range}</p>}
      {reason !== null && !isStopped && <p class="text-bad small">{reason}</p>}
      <PhonePullNotices isStopped={isStopped} notes={notes} reason={reason} />
      <SummaryList summary={request.result ?? null} runLabel={`Mã yêu cầu: #${request.id}`} />
    </li>
  );
}

const isRunActive = (run: SyncRun): boolean => run.status === "running";
const isPhoneActive = (request: PhoneSyncRequest): boolean => request.status === "queued" || request.status === "running";

/** Đồng bộ: sync now with its live status, pull history from the phone, recent runs (ADR-0007 §5). */
export function SyncScreen({ instance, syncApi, pollIntervalMs = 2000 }: SyncScreenProps) {
  const [overview, setOverview] = useState<SyncOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadCount, setReloadCount] = useState(0);
  const [scope, setScope] = useState<SyncScope>("all");
  const [startedRun, setStartedRun] = useState<SyncRun | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [isStartingRun, setIsStartingRun] = useState(false);
  const [rangeKind, setRangeKind] = useState<PhoneSyncRange["kind"]>("days");
  const [rangeDays, setRangeDays] = useState("7");
  const [rangeDate, setRangeDate] = useState("");
  const [startedPhoneRequest, setStartedPhoneRequest] = useState<PhoneSyncRequest | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [isRequestingPhone, setIsRequestingPhone] = useState(false);
  const [failedPhoneRequests, setFailedPhoneRequests] = useState<PhoneSyncRequest[]>([]);

  useEffect(() => {
    let isCancelled = false;
    syncApi.getSyncOverview(instance).then(
      (loaded) => {
        if (isCancelled) return;
        setOverview(loaded);
        setLoadError(null);
      },
      (failure: unknown) => !isCancelled && setLoadError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [instance, syncApi, reloadCount]);

  // a phone sync started before a reload, or in another tab, is picked up again instead of offering a new one; failed
  // requests are listed with the runs, with their reason (ADR-0009, QA df55bfe #1 and #4)
  useEffect(() => {
    let isCancelled = false;
    syncApi.getPhoneSyncRequests(instance).then(
      (list) => {
        if (isCancelled) return;
        setFailedPhoneRequests(list.recent_requests);
        const open = list.open_request;
        if (open !== null) setStartedPhoneRequest((current) => (current?.id === open.id ? current : open));
      },
      () => {},
    );
    return () => {
      isCancelled = true;
    };
  }, [instance, syncApi, reloadCount]);

  const run = usePolledValue<SyncRun>(startedRun, (current) => syncApi.getSyncRun(instance, current.id), isRunActive, pollIntervalMs);
  const phone = usePolledValue<PhoneSyncRequest>(
    startedPhoneRequest,
    (current) => syncApi.getPhoneSyncRequest(instance, current.id),
    isPhoneActive,
    pollIntervalMs,
  );

  // Refresh the run list once a run or phone sync finishes.
  const runStatus = run.value?.status ?? null;
  const phoneStatus = phone.value?.status ?? null;
  useEffect(() => {
    if ((runStatus !== null && runStatus !== "running") || (phoneStatus !== null && !["queued", "running"].includes(phoneStatus))) {
      setReloadCount((count) => count + 1);
    }
  }, [runStatus, phoneStatus]);

  const startRun = (): void => {
    setIsStartingRun(true);
    setRunError(null);
    syncApi.startSyncRun(instance, scope).then(
      (created) => {
        setIsStartingRun(false);
        setStartedRun(created);
      },
      (failure: unknown) => {
        setIsStartingRun(false);
        setRunError(messageOf(failure));
      },
    );
  };

  // an error is about the range it was shown for: any change to the range drops it (QA df55bfe #2)
  const pickKind = (kind: PhoneSyncRange["kind"]): void => {
    setPhoneError(null);
    setRangeKind(kind);
  };
  const pickDays = (days: string): void => {
    setPhoneError(null);
    setRangeDays(days);
  };
  const pickDate = (date: string): void => {
    setPhoneError(null);
    setRangeDate(date);
  };

  const range: PhoneSyncRange =
    rangeKind === "all" ? { kind: "all" } : rangeKind === "date" ? { kind: "date", date: rangeDate } : { kind: "days", days: Number(rangeDays) };

  const requestPhone = (): void => {
    const since = PhoneSyncRangeService.toSince(range);
    if ("error" in since) {
      setPhoneError(since.error);
      return;
    }
    setIsRequestingPhone(true);
    setPhoneError(null);
    syncApi.requestPhoneSync(instance, since.since).then(
      (created) => {
        setIsRequestingPhone(false);
        setStartedPhoneRequest(created);
      },
      (failure: unknown) => {
        setIsRequestingPhone(false);
        setPhoneError(messageOf(failure));
      },
    );
  };

  const recentEntries = mergeRecent(overview?.recent_runs ?? [], failedPhoneRequests);
  const isRunActiveNow = run.value !== null && isRunActive(run.value);
  const isPhoneActiveNow = phone.value !== null && isPhoneActive(phone.value);
  // while a pull runs the picker is locked and shows that pull's range, not the owner's last choice (QA df55bfe #1 nit)
  const lockedRange =
    isPhoneActiveNow && phone.value?.since_ms !== undefined
      ? PhoneSyncRangeService.fromRequest(phone.value.since_ms, phone.value.requested_at ?? Date.now())
      : null;
  const shownRange = lockedRange ?? range;
  const shownKind = shownRange.kind;
  const shownDays = lockedRange?.kind === "days" ? String(lockedRange.days) : rangeDays;
  const shownDate = lockedRange?.kind === "date" ? lockedRange.date : rangeDate;
  const periodic = overview?.periodic_sync;
  const phoneNotes = phone.value !== null ? phonePullNotes(phone.value.result) : null;
  const effectivePhoneStatus: PhoneSyncStatus | null =
    phone.value === null
      ? null
      : phone.value.status === "done" && phoneNotes !== null && isPullIncomplete(phoneNotes)
        ? "error"
        : phone.value.status;
  const effectivePhoneReason =
    phone.value === null
      ? null
      : phone.value.reason ?? (effectivePhoneStatus === "error" && phoneNotes !== null ? incompleteReason(phoneNotes) : null);
  const isPhoneStopped = !isPhoneActiveNow && showsStoppedSentence(effectivePhoneStatus ?? "", phoneNotes, true);

  return (
    <section class="screen">
      <div class="screen__head">
        <h2 class="screen__title">Đồng bộ</h2>
        <button type="button" class="button" onClick={() => setReloadCount((count) => count + 1)}>
          Làm mới
        </button>
      </div>
      {loadError !== null && <p class="notice notice--bad">{loadError}</p>}

      <div class="grid">
        <div class="card">
          <h3 class="card__title">Đồng bộ ngay</h3>
          <p class="muted small">Lấy danh bạ, nhóm và tin nhóm gần đây từ Zalo. Bấm Tắt trang hoặc Ctrl+C giữa chừng thì lần đồng bộ này dừng; đóng tab thì không.</p>
          <fieldset class="segmented" disabled={isRunActiveNow || isStartingRun}>
            <legend class="sr-only">Phạm vi đồng bộ</legend>
            {(Object.keys(SCOPE_LABELS) as SyncScope[]).map((value) => (
              <label key={value} class={`segmented__item${scope === value ? " segmented__item--on" : ""}`}>
                <input type="radio" name="sync-scope" value={value} checked={scope === value} onChange={() => setScope(value)} />
                {SCOPE_LABELS[value]}
              </label>
            ))}
          </fieldset>
          <div class="actions">
            <button type="button" class="button button--primary" disabled={isRunActiveNow || isStartingRun} onClick={startRun}>
              {isRunActiveNow ? "Đang đồng bộ…" : isStartingRun ? "Đang bắt đầu…" : "Đồng bộ ngay"}
            </button>
          </div>
          {run.value !== null && (
            <p class="run-status" aria-live="polite">
              <span class={`pill pill--${RUN_STATUS_TONES[run.value.status]}`} data-testid="sync-run-status">
                {RUN_STATUS_LABELS[run.value.status]}
              </span>
              {run.value.reason !== null && run.value.reason !== undefined && <span class="text-bad"> {run.value.reason}</span>}
            </p>
          )}
          {run.value !== null && !isRunActiveNow && <SummaryList summary={run.value.summary} runLabel={`Mã lần chạy: #${run.value.id}`} />}
          {(runError ?? run.error) !== null && (
            <p class="notice notice--bad" role="alert">
              {runError ?? run.error}
            </p>
          )}
        </div>

        <div class="card">
          <h3 class="card__title">Kéo lịch sử từ điện thoại</h3>
          {/* the daemon runs it when it holds the listener, this page otherwise: name neither (QA df55bfe #5) */}
          <p class="muted small">Zano-relay xin điện thoại gửi lại tin cũ. Cần bấm xác nhận trên điện thoại.</p>
          <fieldset class="segmented" disabled={isPhoneActiveNow || isRequestingPhone}>
            <legend class="sr-only">Khoảng thời gian kéo</legend>
            {(Object.keys(RANGE_KIND_LABELS) as Array<PhoneSyncRange["kind"]>).map((value) => (
              <label key={value} class={`segmented__item${shownKind === value ? " segmented__item--on" : ""}`}>
                <input type="radio" name="phone-range" value={value} checked={shownKind === value} onChange={() => pickKind(value)} />
                {RANGE_KIND_LABELS[value]}
              </label>
            ))}
          </fieldset>
          {shownKind === "days" && (
            <div class="stack">
              <label class="field">
                <span class="field__label">Số ngày gần đây (không giới hạn)</span>
                <input
                  class="field__input"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  value={shownDays}
                  disabled={isPhoneActiveNow || isRequestingPhone}
                  onInput={(event) => pickDays(event.currentTarget.value)}
                />
              </label>
              <div class="chips">
                {DAY_PRESETS.map((days) => (
                  <button
                    key={days}
                    type="button"
                    class={`chip${shownDays === String(days) ? " chip--on" : ""}`}
                    disabled={isPhoneActiveNow || isRequestingPhone}
                    onClick={() => pickDays(String(days))}
                  >
                    {days} ngày
                  </button>
                ))}
              </div>
            </div>
          )}
          {shownKind === "date" && (
            <label class="field">
              <span class="field__label">Lấy tin từ ngày</span>
              <input
                class="field__input"
                type="date"
                max={PhoneSyncRangeService.today()}
                value={shownDate}
                disabled={isPhoneActiveNow || isRequestingPhone}
                onInput={(event) => pickDate(event.currentTarget.value)}
              />
            </label>
          )}
          {shownKind === "all" && (
            <p class="muted small">
              Lấy mọi tin điện thoại còn lưu. Điện thoại chỉ gửi được những gì nó còn giữ: tin đã xoá, hoặc cũ hơn lúc cài lại Zalo mà chưa sao lưu,
              sẽ không có.
            </p>
          )}
          {PhoneSyncRangeService.isLong(shownRange) && (
            <p class="notice notice--warn">
              Khoảng dài có thể mất nhiều phút: giữ Zalo mở trên điện thoại cho tới khi xong. Chạy lại không tạo tin trùng.
            </p>
          )}
          <div class="actions">
            <button type="button" class="button" disabled={isPhoneActiveNow || isRequestingPhone} onClick={requestPhone}>
              {isPhoneActiveNow ? "Đang kéo…" : "Kéo lịch sử từ điện thoại"}
            </button>
          </div>
          {phone.value !== null && effectivePhoneStatus !== null && phoneNotes !== null && (
            <div class="stack" aria-live="polite">
              <p>
                <span class={`pill pill--${PHONE_STATUS_TONES[effectivePhoneStatus]}`}>
                  {PHONE_STATUS_LABELS[effectivePhoneStatus]}
                </span>
              </p>
              {/* the range as it was chosen ("30 ngày (từ …)"), not only its start, also for a pull the background listener runs */}
              <p class="muted small" data-testid="phone-sync-range">
                {rangeLine(phone.value.since_ms, phone.value.requested_at) ?? "Khoảng: —"}
              </p>
              {isPhoneActiveNow && <p class="notice notice--info">Hãy mở Zalo trên điện thoại và bấm xác nhận để gửi lịch sử.</p>}
              {isPhoneActiveNow && phone.value.progress !== null && phone.value.progress !== undefined && (
                <div class="stack" data-testid="phone-sync-progress">
                  <p>{PhoneSyncRangeService.describeProgress(phone.value.progress)}</p>
                  {phone.value.progress.conversations_total !== null && phone.value.progress.conversations_total > 0 && (
                    <progress
                      class="meter"
                      max={phone.value.progress.conversations_total}
                      value={phone.value.progress.conversations_received}
                      aria-label="Hội thoại đã nhận"
                    />
                  )}
                </div>
              )}
              {effectivePhoneReason !== null && !isPhoneStopped && <p class="text-bad">{effectivePhoneReason}</p>}
              {!isPhoneActiveNow && <PhonePullNotices isStopped={isPhoneStopped} notes={phoneNotes} reason={effectivePhoneReason} />}
            </div>
          )}
          {/* outside the live region above: opening Chi tiết is not read out as news (review b9d0863 #10) */}
          {phone.value !== null && !isPhoneActiveNow && <SummaryList summary={phone.value.result} runLabel={`Mã yêu cầu: #${phone.value.id}`} />}
          {(phoneError ?? phone.error) !== null && (
            <p class="notice notice--bad" role="alert">
              {phoneError ?? phone.error}
            </p>
          )}
        </div>

        <div class="card">
          <h3 class="card__title">Đồng bộ định kỳ</h3>
          <dl class="facts">
            <div class="facts__row">
              <dt>Trạng thái</dt>
              <dd>{periodic?.is_enabled === true ? "bật" : "tắt"}</dd>
            </div>
            <div class="facts__row">
              <dt>Mỗi</dt>
              <dd>{periodic?.interval_minutes === undefined ? "—" : `${periodic.interval_minutes} phút`}</dd>
            </div>
            <div class="facts__row">
              <dt>Phạm vi</dt>
              <dd>{(periodic?.scopes ?? []).length === 0 ? "—" : (periodic?.scopes ?? []).map((item) => PERIODIC_SCOPE_LABELS[item]).join(", ")}</dd>
            </div>
            <div class="facts__row">
              <dt>Hội thoại</dt>
              <dd>{overview?.conversation_count?.toLocaleString("vi-VN") ?? "—"}</dd>
            </div>
            <div class="facts__row">
              <dt>Tin nhắn</dt>
              <dd>{overview?.message_count?.toLocaleString("vi-VN") ?? "—"}</dd>
            </div>
          </dl>
        </div>
      </div>

      <div class="card">
        <h3 class="card__title">Các lần đồng bộ gần đây</h3>
        {overview === null ? (
          <p class="muted">{loadError === null ? "Đang tải…" : "—"}</p>
        ) : recentEntries.length === 0 ? (
          <p class="muted">Chưa có lần nào.</p>
        ) : (
          <ul class="runs">
            {recentEntries.map((entry) =>
              entry.type === "run" ? (
                <RecentRunItem key={`run-${entry.run.id}`} run={entry.run} request={entry.request} />
              ) : (
                <FailedPhoneRequestItem key={`request-${entry.request.id}`} request={entry.request} />
              ),
            )}
          </ul>
        )}
      </div>
    </section>
  );
}
