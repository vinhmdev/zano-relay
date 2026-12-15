/**
 * A stateful fake of contracts/config_ui_api.openapi.yaml for `npm run dev:mock` / `preview:mock` and the tests.
 * It runs in Node only (Vite's dev/preview server or Vitest) and is never imported by src/, so it cannot reach the
 * bundle. Behaviour follows ADR-0007 (§3 as amended): no ticket or token; every write must be JSON (415 otherwise),
 * as the real server requires; 202 + polling for long work; POST /shutdown turns the fake off (a fetch then fails, like
 * a stopped `zano-relay web`).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import type { components } from "../../src/generated/config_ui_api.ts";
import {
  AGENT_APPS_FIXTURE,
  MOCK_HTTP_TOKEN_MASKED,
  MOCK_INSTANCE,
  buildSnippetText,
  ORCA_BOTS_FIXTURE,
  createInstanceFixtures,
} from "../fixtures/config_ui_api_fixture.ts";
import type { MockInstanceFixture } from "../fixtures/config_ui_api_fixture.ts";
import { createQrPngFake } from "./qr_png_fake.ts";

type Schemas = components["schemas"];
type ErrorCode = Schemas["Error"]["error"]["code"];

export interface FakeRequest {
  method: string;
  /** Path and query, e.g. `/api/v1/instances/default/status`. */
  url: string;
  /** the Content-Type the page sent (null = none) */
  contentType: string | null;
  body: unknown;
}

export interface FakeResponse {
  status: number;
  contentType: string | null;
  body: string | Uint8Array | null;
}

export interface ConfigUiApiFakeOptions {
  now?: () => number;
  /** Each login step (waiting → scanned → succeeded) lasts this long. */
  loginStepMs?: number;
  /** A sync-now run finishes after this long. */
  syncRunMs?: number;
  /** A phone sync stays queued, then running, for this long each. */
  phoneSyncStepMs?: number;
  /** GET /instances → start_instance: the instance `web` was started for (NAME=); null by default. */
  startInstance?: string | null;
}

const QR_RENEW_MS = 100_000;

/** A listener of an older build, installed by the page or from a git checkout (dev:mock: /__mock/old-listener and …/make). */
export const OLD_LISTENERS = {
  reinstall: { running_build: "older", update_by: "reinstall", update_command: null },
  make: { running_build: "older", update_by: "make", update_command: "cd /Users/chu-may/zano-relay && git pull && make install && make daemon-install" },
} as const satisfies Record<string, InstanceState["oldListener"]>;

interface LoginRun {
  startedAt: number;
  attempt: number;
  isExpiring: boolean;
}

interface InstanceState {
  fixture: MockInstanceFixture;
  sessionState: Schemas["SessionFileState"];
  sessionCheck: Schemas["SessionCheckState"];
  refusedAt: number | null;
  loginRun: LoginRun | null;
  loginAttempts: number;
  isLoginFinalApplied: boolean;
  isUpgradeNeeded: boolean;
  /** what listens now, when it is not the page's build; Bật lại ends it */
  oldListener: Pick<Schemas["DaemonListenerStatus"], "running_build" | "update_by" | "update_command"> | null;
  syncRuns: Map<number, { run: Schemas["SyncRun"]; startedAt: number }>;
  phoneRequests: Map<number, { request: Schemas["PhoneSyncRequest"]; requestedAt: number }>;
  nextPhoneOutcome: { status: Schemas["PhoneSyncRequest"]["status"]; result: Record<string, unknown> | null; reason: string | null } | null;
  /** the send switch as the mock config.yaml says (ADR-0010) */
  isSendEnabled: boolean;
  /** the Cloud review switch as the mock config.yaml says (`cloud_review.enabled`, ADR-0007 §7.2) */
  isCloudReviewEnabled: boolean;
  /** linking "Cloud của tôi": a code opens when the switch is turned on; the owner "types" it by the second look after that */
  cloudLink: Schemas["CloudLink"];
  cloudLinkPolls: number;
  /** the Nháp screen's drafts; the fake changes them as the owner sends or discards */
  drafts: Schemas["Draft"][];
  /** Quyền gửi: the conversations, their history (newest first) and the defaults, as the owner changes them */
  policies: Schemas["ConversationPolicyRow"][];
  policyChanges: Schemas["PolicyChange"][];
  defaults: Pick<Schemas["SendSettings"], "version" | "default_user_mode" | "default_group_mode" | "default_group_trigger"> | null;
}

const SEND_MODES: ReadonlyArray<Schemas["SendMode"]> = ["auto_send", "draft_only", "blocked"];
const GROUP_TRIGGERS: ReadonlyArray<Schemas["GroupTrigger"]> = ["mention_only", "needs_answer"];
const POLICY_PAGE_SIZE = 50;

/** What one PUT …/policy body asks for, or an error message for a body the real server refuses with 422. */
function policyWrite(body: unknown): Schemas["ConversationPolicyUpdate"] | string {
  if (typeof body !== "object" || body === null) return "Yêu cầu không hợp lệ";
  const write = body as Record<string, unknown>;
  if (write.version !== null && typeof write.version !== "number") return "version: bắt buộc";
  if (write.mode !== undefined && write.mode !== null && !SEND_MODES.includes(write.mode as Schemas["SendMode"])) return "mode: không hợp lệ";
  if (write.group_trigger !== undefined && write.group_trigger !== null && !GROUP_TRIGGERS.includes(write.group_trigger as Schemas["GroupTrigger"])) {
    return "group_trigger: không hợp lệ";
  }
  if (write.is_hidden_from_mcp !== undefined && typeof write.is_hidden_from_mcp !== "boolean") return "is_hidden_from_mcp: không hợp lệ";
  if (write.mode === undefined && write.group_trigger === undefined && write.is_hidden_from_mcp === undefined) {
    return "Cần ít nhất một trong mode, group_trigger, is_hidden_from_mcp";
  }
  return write as Schemas["ConversationPolicyUpdate"];
}

const OPEN_DRAFT_STATUSES: ReadonlyArray<Schemas["DraftStatus"]> = ["pending", "approved", "sending"];
const DRAFT_PAGE_SIZE = 50;

/** The `{version, …}` body of a draft write, or null when it is not one. */
function draftWrite(body: unknown): { version: number; text?: string; confirm_stale?: boolean; reason?: string } | null {
  if (typeof body !== "object" || body === null) return null;
  const write = body as { version?: unknown; text?: unknown; confirm_stale?: unknown; reason?: unknown };
  if (typeof write.version !== "number") return null;
  return {
    version: write.version,
    ...(typeof write.text === "string" ? { text: write.text } : {}),
    ...(typeof write.confirm_stale === "boolean" ? { confirm_stale: write.confirm_stale } : {}),
    ...(typeof write.reason === "string" ? { reason: write.reason } : {}),
  };
}

function json(status: number, body: unknown): FakeResponse {
  return { status, contentType: "application/json; charset=utf-8", body: JSON.stringify(body) };
}

function error(status: number, code: ErrorCode, message: string): FakeResponse {
  return json(status, { error: { code, message } });
}

/** The server's `since` forms the page sends (ADR-0009): `all` → 0, `<n>d`, or a local date; null when refused. */
function phoneSinceMs(body: unknown, nowMs: number): number | null {
  const since = typeof body === "object" && body !== null ? (body as { since?: unknown }).since ?? "7d" : "7d";
  if (since === "all") return 0;
  if (typeof since !== "string") return null;
  const days = /^(\d+)d$/.exec(since);
  if (days) return nowMs - Number(days[1]) * 86_400_000;
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(since);
  if (!date) return null;
  const at = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3])).getTime();
  return at > nowMs ? null : at;
}

export function createConfigUiApiFake(options: ConfigUiApiFakeOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const loginStepMs = options.loginStepMs ?? 6_000;
  const syncRunMs = options.syncRunMs ?? 5_000;
  const phoneSyncStepMs = options.phoneSyncStepMs ?? 4_000;
  let isOff = false;
  const agentApps = structuredClone(AGENT_APPS_FIXTURE);
  const agentAppPlans = new Map<string, { plan: Schemas["AgentAppPlan"]; transport: "stdio" | "http" }>();
  const agentAppBackups = new Map<string, Schemas["AgentAppBackup"][]>();
  let planCount = 0;
  const fixtures = createInstanceFixtures(now());
  let nextRunId = 500;
  let nextPhoneRequestId = 70;

  const instances = new Map<string, InstanceState>();
  for (const [name, fixture] of Object.entries(fixtures)) {
    instances.set(name, {
      fixture,
      sessionState: fixture.summary.session_state ?? "no_session",
      sessionCheck: fixture.summary.session_check_state ?? "unknown",
      refusedAt: fixture.summary.session_refused_at ?? null,
      loginRun: null,
      loginAttempts: 0,
      isLoginFinalApplied: false,
      isUpgradeNeeded: fixture.summary.is_upgrade_needed === true,
      oldListener: null,
      syncRuns: new Map(),
      phoneRequests: new Map(),
      nextPhoneOutcome: null,
      isSendEnabled: fixture.status?.send.is_send_enabled ?? false,
      isCloudReviewEnabled: false,
      cloudLink: { state: "none", line: null, linked_at: null, thread_name: null },
      cloudLinkPolls: 0,
      drafts: (fixture.drafts ?? []).map((draft) => ({ ...draft })),
      policies: (fixture.policies ?? []).map((row) => ({ ...row })),
      policyChanges: (fixture.policyChanges ?? []).map((change) => ({ ...change })),
      defaults: fixture.status === null ? null : {
        version: fixture.status.send.version, default_user_mode: fixture.status.send.default_user_mode,
        default_group_mode: fixture.status.send.default_group_mode, default_group_trigger: fixture.status.send.default_group_trigger,
      },
    });
  }

  function loginStatus(state: InstanceState): Schemas["LoginState"]["login"] {
    const run = state.loginRun;
    if (run === null) return { status: "idle", qr_renewed_at: null, reason: null };
    const elapsed = now() - run.startedAt;
    const renewedAt = run.startedAt + Math.floor(elapsed / QR_RENEW_MS) * QR_RENEW_MS;
    if (run.isExpiring) {
      return elapsed < 2 * loginStepMs
        ? { status: "waiting_scan", qr_renewed_at: renewedAt, reason: null }
        : { status: "expired", qr_renewed_at: renewedAt, reason: "Mã QR hết hạn trước khi được quét." };
    }
    if (elapsed < loginStepMs) return { status: "waiting_scan", qr_renewed_at: renewedAt, reason: null };
    if (elapsed < 2 * loginStepMs) return { status: "scanned", qr_renewed_at: renewedAt, reason: null, scanned_by: state.fixture.summary.account?.display_name ?? null };
    if (!state.isLoginFinalApplied) {
      state.isLoginFinalApplied = true;
      state.sessionState = "saved";
      state.sessionCheck = "valid";
      state.refusedAt = null;
    }
    return { status: "succeeded", qr_renewed_at: renewedAt, reason: null };
  }

  /** The server's one login state (LoginStateService), from what this fake knows (QA F4). */
  function loginStateView(state: InstanceState): Schemas["LoginStateView"] {
    if (state.sessionState !== "saved") return { code: "not_logged_in", text: "Chưa đăng nhập", refused_at: null };
    if (state.sessionCheck === "refused") {
      const at = new Date(state.refusedAt ?? now());
      const hhmm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
      return { code: "logged_out", text: `Đã bị đăng xuất (Zalo huỷ phiên lúc ${hhmm})`, refused_at: state.refusedAt };
    }
    const daemon = state.fixture.summary.daemon_state;
    if (daemon === "running") return { code: "connected", text: "Đang chạy, đã kết nối", refused_at: null };
    if (daemon === "stopped") return { code: "saved_stopped", text: "Có phiên đã lưu, dịch vụ đang dừng", refused_at: null };
    if (daemon === "not_installed") return { code: "saved_not_installed", text: "Có phiên đã lưu, chưa cài dịch vụ", refused_at: null };
    return { code: "saved_unknown", text: "Có phiên đã lưu, không rõ dịch vụ có chạy không", refused_at: null };
  }

  function loginState(state: InstanceState): Schemas["LoginState"] {
    const login = loginStatus(state);
    const daemonState = state.fixture.summary.daemon_state ?? "unknown";
    return {
      session_state: state.sessionState,
      session_check_state: state.sessionCheck,
      session_refused_at: state.refusedAt,
      login_state: loginStateView(state),
      account: state.fixture.summary.account ?? null,
      login,
      can_restart_daemon: login.status === "succeeded" && daemonState !== "not_installed",
    };
  }

  function syncRunView(entry: { run: Schemas["SyncRun"]; startedAt: number }, fixture: MockInstanceFixture): Schemas["SyncRun"] {
    if (entry.run.status === "running" && now() - entry.startedAt >= syncRunMs) {
      entry.run = {
        ...entry.run,
        status: "done",
        finished_at: now(),
        // the server's AccountSyncSummary, as stored in sync_runs.summary_json
        summary: {
          accountId: 1, friends: 214, groups: 18, members: 1_342, groupHistoryPages: 31, phoneConversations: 0, phoneUnresolved: 0, apiCalls: 57,
          ingest: { messagesInserted: 642, messagesUpdated: 3, edits: 0, reactions: 12, undos: 1, events: 4 }, errors: [],
        },
      };
      fixture.sync.recent_runs = [entry.run, ...(fixture.sync.recent_runs ?? [])].slice(0, 10);
    }
    return entry.run;
  }

  function phoneRequestView(state: InstanceState, entry: { request: Schemas["PhoneSyncRequest"]; requestedAt: number }): Schemas["PhoneSyncRequest"] {
    const elapsed = now() - entry.requestedAt;
    if (entry.request.status === "queued" && elapsed >= phoneSyncStepMs) {
      entry.request = { ...entry.request, status: "running", started_at: entry.requestedAt + phoneSyncStepMs };
    }
    if (entry.request.status === "running" && elapsed < 2 * phoneSyncStepMs) {
      // what the runner writes while the phone sends (ADR-0009): a third of 90 conversations so far
      entry.request = {
        ...entry.request,
        progress: {
          stage: "receiving", phone_status: "confirmed", conversations_total: 90, conversations_received: 30,
          messages_received: 4_210, id_lookups: 0, updated_at: now(),
        },
      };
    }
    if (entry.request.status === "running" && elapsed >= 2 * phoneSyncStepMs) {
      const custom = state.nextPhoneOutcome;
      entry.request = {
        ...entry.request,
        status: custom?.status ?? "done",
        finished_at: now(),
        result: custom
          ? custom.result
          : {
              phone_conversations: 46, phone_conversations_received: 48, phone_messages_skipped: 0, phone_parts_failed: 0,
              phone_stopped_because: null, phone_unresolved: 2, messages_new: 1_287, messages_updated: 0, api_calls: 3, errors: [],
            },
        reason: custom?.reason ?? null,
      };
    }
    return entry.request;
  }

  /** GET …/daemon in the fake: the fixture's daemon state as the listener card sees it (ADR-0008). */
  function listenerStatus(state: InstanceState): Schemas["DaemonListenerStatus"] {
    const daemon = state.fixture.summary.daemon_state ?? "unknown";
    const hasSession = state.sessionState === "saved" && state.sessionCheck !== "refused";
    const cardState: Schemas["DaemonListenerStatus"]["state"] = !hasSession ? "needs_login"
      : daemon === "running" ? "listening" : daemon === "stopped" ? "stopped" : daemon === "not_installed" ? "not_installed" : daemon === "waiting" ? "waiting" : "unknown";
    const messages: Record<Schemas["DaemonListenerStatus"]["state"], string> = {
      listening: "Đang nghe tin mới và lưu vào máy, kể cả khi đóng trang này.",
      starting: "Đang kết nối Zalo…",
      waiting: "Đang chờ lần đồng bộ từ điện thoại nhả kết nối nghe.",
      stopped: "Tiến trình nghe tin đã dừng (mã thoát 1). Bấm Bật lại.",
      not_installed: "Nghe tin nền chưa bật cho tài khoản này. Bấm Bật lại.",
      needs_login: "Đăng nhập bằng mã QR ở mục Đăng nhập: nghe tin nền tự bật ngay sau đó.",
      label_used_elsewhere: "Nhãn này đang chạy một bản cài khác.",
      unknown: "Không đọc được tiến trình nền.",
      unsupported: "Nghe tin nền tự động chỉ có trên macOS.",
    };
    return {
      launchd_label: state.fixture.status?.daemon.launchd_label ?? "local.zano-relay.daemon",
      state: cardState,
      message: messages[cardState],
      is_autostart: true,
      pid: cardState === "listening" ? 4242 : null,
      last_exit_code: cardState === "stopped" ? 1 : null,
      lease_holder: cardState === "listening" ? "daemon" : null,
      lease_heartbeat_age_ms: cardState === "listening" ? 4_000 : null,
      last_message_at: cardState === "listening" ? now() - 120_000 : null,
      can_reinstall: hasSession && (cardState === "stopped" || cardState === "not_installed" || cardState === "listening"),
      running_build: cardState === "listening" || cardState === "waiting" ? "current" : null,
      update_by: null,
      update_command: null,
      ...(state.oldListener ?? {}),
    };
  }

  function setDaemonState(state: InstanceState, daemonState: NonNullable<Schemas["InstanceSummary"]["daemon_state"]>): void {
    state.fixture.summary.daemon_state = daemonState;
    if (state.fixture.status !== null) state.fixture.status.daemon.state = daemonState;
  }

  function sendSettingsView(state: InstanceState): Schemas["SendSettings"] | null {
    const send = state.fixture.status?.send;
    return send === undefined ? null : { ...send, ...state.defaults, is_send_enabled: state.isSendEnabled };
  }

  /** GET …/conversations, PUT …/conversations/{id}/policy and GET …/policy-changes (ADR-0007 §6, §12 item 5). */
  function handlePolicies(method: string, state: InstanceState, rest: string[], body: unknown, url: URL): FakeResponse {
    const defaults = state.defaults;
    if (defaults === null) return error(422, "instance_unavailable", "Instance này không mở được.");
    if (method === "GET" && rest[0] === "policy-changes") {
      const cursor = Number(url.searchParams.get("cursor") ?? "0");
      const after = cursor > 0 ? state.policyChanges.filter((change) => (change.id ?? 0) < cursor) : state.policyChanges;
      const items = after.slice(0, POLICY_PAGE_SIZE);
      return json(200, { items, next_cursor: after.length > POLICY_PAGE_SIZE ? String(items.at(-1)?.id) : null });
    }
    if (method === "GET" && rest.length === 1) {
      const query = (url.searchParams.get("query") ?? "").trim().toLowerCase();
      const type = url.searchParams.get("thread_type");
      const mode = url.searchParams.get("mode");
      const isHiddenOnly = url.searchParams.get("is_hidden_from_mcp") === "true";
      const matching = state.policies.filter((row) =>
        (query === "" || row.name.toLowerCase().includes(query)) && (type === null || row.thread_type === type) && (mode === null || row.mode === mode) &&
        (!isHiddenOnly || row.is_hidden_from_mcp));
      const offset = Number(url.searchParams.get("cursor") ?? "0");
      const items = matching.slice(offset, offset + POLICY_PAGE_SIZE);
      return json(200, { items, total: matching.length, next_cursor: offset + POLICY_PAGE_SIZE < matching.length ? String(offset + POLICY_PAGE_SIZE) : null });
    }
    const row = state.policies.find((candidate) => candidate.conversation_id === Number(rest[1]));
    if (row === undefined) return error(404, "not_found", "Không thấy hội thoại này.");
    if (method !== "PUT" || rest[2] !== "policy") return error(404, "not_found", "Không có đường dẫn này trong bản giả lập.");
    const write = policyWrite(body);
    if (typeof write === "string") return error(422, "invalid_request", write);
    if (write.group_trigger !== undefined && row.thread_type !== "group") return error(422, "invalid_request", "group_trigger: chỉ dùng cho nhóm");
    if (write.version !== (row.version ?? null)) return error(409, "version_conflict", "Quyền gửi của hội thoại này vừa đổi ở nơi khác.");
    const before = { mode: row.is_explicit ? row.mode : null, group_trigger: row.is_trigger_explicit === true ? row.group_trigger : null, is_hidden_from_mcp: row.is_hidden_from_mcp };
    const defaultMode = row.thread_type === "group" ? defaults.default_group_mode : defaults.default_user_mode;
    if (write.mode !== undefined) Object.assign(row, { mode: write.mode ?? defaultMode, is_explicit: write.mode !== null });
    if (write.group_trigger !== undefined) {
      Object.assign(row, { group_trigger: write.group_trigger ?? defaults.default_group_trigger, is_trigger_explicit: write.group_trigger !== null });
    }
    if (write.is_hidden_from_mcp !== undefined) row.is_hidden_from_mcp = write.is_hidden_from_mcp;
    const after = { mode: row.is_explicit ? row.mode : null, group_trigger: row.is_trigger_explicit === true ? row.group_trigger : null, is_hidden_from_mcp: row.is_hidden_from_mcp };
    const isStillOwn = row.is_explicit || row.is_trigger_explicit === true || row.is_hidden_from_mcp;
    row.version = isStillOwn ? (row.version ?? 0) + 1 : null;
    let discarded = 0;
    if (row.mode === "blocked" && before.mode !== "blocked") {
      for (const draft of state.drafts) {
        if (draft.conversation_id !== row.conversation_id || draft.status !== "pending") continue;
        Object.assign(draft, { status: "discarded", discard_reason: "blocked", decided_at: now(), version: draft.version + 1 });
        discarded += 1;
      }
    }
    const nextId = Math.max(0, ...state.policyChanges.map((change) => change.id ?? 0)) + 1;
    state.policyChanges.unshift({
      id: nextId, subject: "conversation_policy", thread_type: row.thread_type, zalo_thread_id: row.zalo_thread_id, target_label: row.name,
      before, after, changed_by: "owner_ui", changed_at: now(),
    });
    return json(200, { ...row, discarded_draft_count: discarded });
  }

  /** pending_draft_count as the server counts it: the drafts still waiting (the fixture's number when it has none). */
  function pendingDraftCount(state: InstanceState): number | undefined {
    if (state.fixture.drafts === undefined) return state.fixture.summary.pending_draft_count;
    return state.drafts.filter((draft) => draft.status === "pending").length;
  }

  /** GET/POST …/drafts in the fake (ADR-0007 §7.5): list, detail, send (nothing leaves the fake) and discard. */
  /** Báo tin (ADR-0007 §10) with the real server's refusals; a test answers at once, and fails for a URL with "down" in it. */
  function handlePingTargets(method: string, state: InstanceState, rest: string[], body: unknown, url: URL): FakeResponse {
    const { pingTargets } = state.fixture;
    if (rest.length === 1 && method === "GET") return json(200, pingTargets);
    const write = (body ?? {}) as Partial<Schemas["PingTargetCreate"]> & { version?: number };
    if (write.url !== undefined && !/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)/.test(write.url)) {
      return error(422, "invalid_request", "Địa chỉ nhận: chỉ nhận https://, hoặc http:// tới 127.0.0.1, [::1], localhost (để thử)");
    }
    const masked = (value: string): string => `${new URL(value).protocol}//${new URL(value).host}/…${value.slice(-4)}`;
    if (rest.length === 1 && method === "POST") {
      const target: Schemas["PingTarget"] = {
        target_id: `t${pingTargets.items.length + 1}`, version: 1, kind: write.kind ?? "custom", label: write.label ?? "", url_masked: masked(write.url ?? ""),
        events: write.events ?? ["zalo.messages", "zalo.session_lost"], is_enabled: write.is_enabled ?? true, last_test: null, pending_delivery_count: 0, failed_delivery_count: 0,
      };
      pingTargets.items = [...pingTargets.items, target];
      return json(201, target);
    }
    const target = pingTargets.items.find((item) => item.target_id === rest[1]);
    if (target === undefined) return error(404, "not_found", "Không có nơi nhận này; có thể đã bị xoá.");
    if (rest[2] === "test" && method === "POST") {
      target.last_test = target.label.includes("hỏng")
        ? { tested_at: now(), is_ok: false, http_status: 500, duration_ms: 40, error: "bên nhận trả HTTP 500" }
        : { tested_at: now(), is_ok: true, http_status: 200, duration_ms: 40, error: null };
      return json(200, target.last_test);
    }
    const version = method === "DELETE" ? Number(url.searchParams.get("version")) : write.version;
    if (version !== target.version) return error(409, "version_conflict", "Nơi nhận này vừa được đổi ở nơi khác. Tải lại rồi sửa lại.");
    if (method === "DELETE") {
      pingTargets.items = pingTargets.items.filter((item) => item !== target);
      return { status: 204, contentType: "application/json; charset=utf-8", body: null };
    }
    const { url: newUrl, ...changes } = write;
    const next: Schemas["PingTarget"] = { ...target, ...changes, version: target.version + 1, ...(newUrl === undefined ? {} : { url_masked: masked(newUrl), last_test: null }) };
    if (!next.is_enabled) next.pending_delivery_count = 0;
    pingTargets.items = pingTargets.items.map((item) => (item === target ? next : item));
    return json(200, next);
  }

  function handleDrafts(method: string, state: InstanceState, rest: string[], body: unknown, url: URL): FakeResponse {
    if (method === "GET" && rest.length === 1) {
      const view = url.searchParams.get("view") ?? "open";
      const isOpen = (draft: Schemas["Draft"]): boolean => OPEN_DRAFT_STATUSES.includes(draft.status);
      const matching = state.drafts.filter((draft) => (view === "closed" ? !isOpen(draft) : isOpen(draft)));
      matching.sort((a, b) => (view === "closed" ? b.id - a.id : a.id - b.id));
      const cursor = Number(url.searchParams.get("cursor") ?? "0");
      const after = cursor > 0 ? matching.filter((draft) => (view === "closed" ? draft.id < cursor : draft.id > cursor)) : matching;
      const items = after.slice(0, DRAFT_PAGE_SIZE);
      const next = after.length > DRAFT_PAGE_SIZE ? String(items.at(-1)?.id) : null;
      return json(200, { items, next_cursor: next });
    }
    const draft = state.drafts.find((candidate) => candidate.id === Number(rest[1]));
    if (draft === undefined) return error(404, "not_found", "Không thấy nháp này.");
    if (method === "GET" && rest.length === 2) {
      const context: NonNullable<Schemas["DraftDetail"]["context_messages"]> = [
        { message_id: 9001, sender_name: draft.target_label ?? null, is_self: false, text: "Tối nay mấy giờ về?", sent_at: draft.created_at - 60_000 },
      ];
      return json(200, { ...draft, context_messages: context });
    }
    const write = draftWrite(body);
    if (method !== "POST" || rest.length !== 3 || write === null) return error(422, "invalid_request", "version: bắt buộc");
    if (draft.version !== write.version || draft.status !== "pending") {
      return error(409, "version_conflict", "Nháp đã đổi hoặc đã xử lý ở nơi khác; tải lại để xem bản mới.");
    }
    const decided = { decided_at: now(), decided_via: "owner_ui" as const, version: draft.version + 1 };
    if (rest[2] === "send") {
      const text = (write.text ?? draft.text).trim();
      if (text === "") return error(422, "invalid_request", "text: Nội dung trống");
      if ((draft.newer_message_count ?? 0) > 0 && write.confirm_stale !== true) {
        return error(409, "draft_stale", `Có ${draft.newer_message_count} tin mới sau khi agent viết nháp này.`);
      }
      Object.assign(draft, decided, { status: "sent", text, send_attempt_id: 700 + draft.id });
      return json(200, { draft, status: "sent", reason: null, send_attempt_id: draft.send_attempt_id });
    }
    if (rest[2] === "discard") {
      Object.assign(draft, decided, { status: "discarded", discard_reason: "owner", discard_note: write.reason ?? null });
      return json(200, draft);
    }
    return error(404, "not_found", "Không có đường dẫn này trong bản giả lập.");
  }

  /** GET …/send-attempts in the fake: the fixture's log with the server's filters and paging. */
  function handleSendAttempts(state: InstanceState, url: URL): FakeResponse {
    const matches = (key: string, value: string | number | null): boolean => (url.searchParams.get(key) ?? String(value)) === String(value);
    const cursor = Number(url.searchParams.get("cursor") ?? "0");
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const matching = (state.fixture.sendAttempts ?? []).filter((row) =>
      matches("action", row.action) && matches("status", row.status) && matches("origin", row.origin) && matches("conversation_id", row.conversation_id) &&
      (cursor === 0 || row.id < cursor));
    const items = matching.slice(0, limit);
    return json(200, { items, next_cursor: matching.length > limit ? String(items.at(-1)?.id) : null });
  }

  function handleInstance(method: string, state: InstanceState, rest: string[], body: unknown, url: URL): FakeResponse {
    const { fixture } = state;
    const name = fixture.summary.name;
    const route = `${method} ${rest.join("/")}`;
    if (route === "POST upgrade") {
      const isOld = state.isUpgradeNeeded;
      state.isUpgradeNeeded = false;
      return json(200, isOld
        ? { applied_migration_count: 2, is_listener_reinstalled: true, message: "Đã nâng cấp dữ liệu. Nghe tin nền đã chạy lại bằng bản mới." }
        : { applied_migration_count: 0, is_listener_reinstalled: false, message: "Dữ liệu đã dùng được với bản này, không cần nâng cấp." });
    }
    if (state.isUpgradeNeeded) {
      return error(409, "upgrade_needed", "Dữ liệu này do một bản Zano-relay cũ tạo. Bấm Nâng cấp trên trang cấu hình để dùng tiếp.");
    }
    if (route === "GET status") {
      const status = fixture.status;
      if (status === null) return error(422, "instance_unavailable", "Instance này không mở được.");
      const session = { ...status.session, file_state: state.sessionState, state: state.sessionCheck, refused_at: state.refusedAt, login_state: loginStateView(state) };
      if (state.sessionCheck === "valid") session.open_incident_since = null;
      return json(200, { ...status, session, send: sendSettingsView(state), pending_draft_count: pendingDraftCount(state) ?? status.pending_draft_count });
    }
    // ADR-0010: the send switch, as the real server writes send.enabled
    if (route === "GET send-settings") return json(200, sendSettingsView(state));
    if (route === "PUT send-settings") {
      const update = body as Partial<Schemas["SendSettingsUpdate"]> | undefined;
      const isDefaults = update?.default_user_mode !== undefined || update?.default_group_mode !== undefined || update?.default_group_trigger !== undefined;
      if (typeof update?.is_send_enabled !== "boolean" && !isDefaults) {
        return error(422, "invalid_request", "Yêu cầu không hợp lệ: cần is_send_enabled hoặc chế độ mặc định");
      }
      if (isDefaults) {
        if (state.defaults === null) return error(409, "refused", "Chưa có tài khoản nào đăng nhập.");
        if (update.version !== state.defaults.version) return error(409, "version_conflict", "Chế độ mặc định vừa đổi ở nơi khác.");
        const before = { ...state.defaults };
        const next = {
          version: state.defaults.version + 1,
          default_user_mode: update.default_user_mode ?? state.defaults.default_user_mode,
          default_group_mode: update.default_group_mode ?? state.defaults.default_group_mode,
          default_group_trigger: update.default_group_trigger ?? state.defaults.default_group_trigger,
        };
        state.defaults = next;
        for (const row of state.policies) {
          if (!row.is_explicit) row.mode = row.thread_type === "group" ? next.default_group_mode : next.default_user_mode;
          if (row.thread_type === "group" && row.is_trigger_explicit !== true) row.group_trigger = next.default_group_trigger;
        }
        const nextId = Math.max(0, ...state.policyChanges.map((change) => change.id ?? 0)) + 1;
        state.policyChanges.unshift({ id: nextId, subject: "send_policy_defaults", before, after: next, changed_by: "owner_ui", changed_at: now() });
      }
      if (typeof update.is_send_enabled === "boolean") state.isSendEnabled = update.is_send_enabled;
      return json(200, sendSettingsView(state));
    }
    // ADR-0007 §7.2: the Cloud review switch, as the real server writes cloud_review.enabled
    if (route === "GET cloud-review" || route === "PUT cloud-review" || route === "DELETE cloud-review/link" || route === "POST cloud-review/link/confirm") {
      const send = fixture.status?.send;
      if (send === undefined) return error(422, "instance_unavailable", "Instance này không mở được.");
      if (method === "PUT") {
        const update = body as Partial<Schemas["CloudReviewUpdate"]> | undefined;
        if (typeof update?.is_enabled !== "boolean") return error(422, "invalid_request", "Yêu cầu không hợp lệ: is_enabled phải là true hoặc false");
        state.isCloudReviewEnabled = update.is_enabled;
        if (update.is_enabled && state.cloudLink.state === "none") state.cloudLink = { state: "waiting", line: "Zano K7M4", linked_at: null, thread_name: null };
      } else if (method === "POST") {
        if (state.cloudLink.state !== "confirming") return error(409, "refused", "chưa nối hội thoại nào để xác nhận");
        if ((body as { linked_at?: unknown } | undefined)?.linked_at !== state.cloudLink.linked_at) return error(409, "refused", "hội thoại đã nối đã đổi từ lúc trang mở");
        state.cloudLink = { ...state.cloudLink, state: "linked", line: null };
      } else if (method === "DELETE") {
        // Bỏ nối: a new code at once while the switch is on
        state.cloudLinkPolls = 0;
        state.cloudLink = state.isCloudReviewEnabled
          ? { state: "waiting", line: "Zano P3RA", linked_at: null, thread_name: null }
          : { state: "none", line: null, linked_at: null, thread_name: null };
      } else if (state.cloudLink.state === "waiting" && ++state.cloudLinkPolls >= 2) {
        // the owner typed the line: linked, and the page asks him to confirm the name it shows
        state.cloudLink = { state: "confirming", line: "Zano K7M4", linked_at: now(), thread_name: null };
      }
      return json(200, {
        is_enabled: state.isCloudReviewEnabled, is_dry_run: send.config.is_dry_run, config_file: send.config.config_file, config_problem: null, link: state.cloudLink,
      });
    }
    if (route === "GET login") return json(200, loginState(state));
    if (route === "POST login") {
      const current = loginStatus(state).status;
      if (current === "waiting_scan" || current === "scanned") return error(409, "login_in_progress", "Đang có một lần đăng nhập.");
      const isForced = typeof body === "object" && body !== null && (body as { force?: unknown }).force === true;
      // a session Zalo refused needs no force (QA F4)
      if (state.sessionState === "saved" && state.sessionCheck !== "refused" && !isForced) {
        return error(409, "session_valid_use_force", "Phiên đang còn hiệu lực; xác nhận để đăng nhập lại.");
      }
      state.loginAttempts += 1;
      state.isLoginFinalApplied = false;
      state.loginRun = { startedAt: now(), attempt: state.loginAttempts, isExpiring: name === MOCK_INSTANCE.work && state.loginAttempts === 1 };
      return json(202, loginState(state));
    }
    if (route === "GET login/qr") {
      const login = loginStatus(state);
      if (login.status !== "waiting_scan" || state.loginRun === null) return error(404, "not_found", "Không có mã QR đang chờ quét.");
      const seed = `${name}:${state.loginRun.attempt}:${login.qr_renewed_at ?? 0}`;
      return { status: 200, contentType: "image/png", body: createQrPngFake(seed) };
    }
    if (route === "POST daemon/restart") {
      if (fixture.summary.daemon_state === "not_installed") {
        return error(409, "daemon_not_installed", "Instance này chưa cài tiến trình nền (launchd).");
      }
      // launchd started the job again: the daemon runs now, as the real route reports right after the kickstart
      setDaemonState(state, "running");
      return json(202, { launchd_label: fixture.status?.daemon.launchd_label ?? "local.zano-relay.daemon", exit_code: 0, running: true, pid: 4242 });
    }
    if (route === "GET sync") return json(200, fixture.sync);
    if (route === "POST sync-runs") {
      for (const entry of state.syncRuns.values()) {
        if (syncRunView(entry, fixture).status === "running") return error(409, "busy", "Đang có một lần đồng bộ khác.");
      }
      nextRunId += 1;
      const run: Schemas["SyncRun"] = { id: nextRunId, kind: "sync", status: "running", started_at: now(), finished_at: null, reason: null };
      state.syncRuns.set(run.id, { run, startedAt: now() });
      return json(202, run);
    }
    if (method === "GET" && rest[0] === "sync-runs" && rest.length === 2) {
      const entry = state.syncRuns.get(Number(rest[1]));
      return entry === undefined ? error(404, "not_found", "Không thấy lần đồng bộ này.") : json(200, syncRunView(entry, fixture));
    }
    if (route === "POST phone-sync-requests") {
      for (const entry of state.phoneRequests.values()) {
        const status = phoneRequestView(state, entry).status;
        if (status === "queued" || status === "running") return error(409, "busy", "Đang có một yêu cầu kéo lịch sử.");
      }
      // this page's own "Đồng bộ ngay" holds the sync lock: refused, nothing stored (QA df55bfe #3, round 2)
      for (const entry of state.syncRuns.values()) {
        const run = syncRunView(entry, fixture);
        if (run.status === "running") return error(409, "busy", `Trang này đang đồng bộ (lần #${run.id}), chờ xong rồi kéo từ điện thoại.`);
      }
      const sinceMs = phoneSinceMs(body, now());
      if (sinceMs === null) return error(422, "invalid_request", "since: Mốc thời gian không hợp lệ");
      nextPhoneRequestId += 1;
      const request: Schemas["PhoneSyncRequest"] = {
        id: nextPhoneRequestId,
        status: "queued",
        run_by: fixture.summary.daemon_state === "running" ? "daemon" : "ui",
        since_ms: sinceMs,
        progress: null,
        requested_at: now(),
        started_at: null,
        finished_at: null,
        result: null,
        reason: null,
      };
      state.phoneRequests.set(request.id, { request, requestedAt: now() });
      return json(202, request);
    }
    if (route === "GET phone-sync-requests") {
      const views = [...state.phoneRequests.values()].map((entry) => phoneRequestView(state, entry));
      const open = views.find((request) => request.status === "queued" || request.status === "running");
      const failed = views.filter((request) => request.status === "error" || request.status === "cancelled").reverse();
      return json(200, { open_request: open ?? null, recent_requests: [...failed, ...(fixture.failedPhoneRequests ?? [])].slice(0, 10) });
    }
    if (method === "GET" && rest[0] === "phone-sync-requests" && rest.length === 2) {
      const entry = state.phoneRequests.get(Number(rest[1]));
      return entry === undefined ? error(404, "not_found", "Không thấy yêu cầu này.") : json(200, phoneRequestView(state, entry));
    }
    // ADR-0008: the background listener card (from the fixture's daemon state), Bật lại and Đăng xuất
    if (route === "GET daemon") return json(200, listenerStatus(state));
    if (route === "POST daemon/install") {
      if (state.sessionState !== "saved" || state.sessionCheck === "refused") return error(409, "session_refused", "Đăng nhập bằng mã QR trước.");
      setDaemonState(state, "running");
      state.oldListener = null;
      return json(202, listenerStatus(state));
    }
    if (route === "POST logout") {
      const hadSession = state.sessionState === "saved";
      state.sessionState = "no_session";
      state.loginRun = null;
      setDaemonState(state, "not_installed");
      return json(200, { ...loginState(state), had_session: hadSession, is_daemon_removed: hadSession, daemon_message: "Đã dừng và gỡ tiến trình nghe tin nền." });
    }
    if (rest[0] === "ping-targets") return handlePingTargets(method, state, rest, body, url);
    if (route === "GET send-attempts") return handleSendAttempts(state, url);
    if (rest[0] === "drafts") return handleDrafts(method, state, rest, body, url);
    if (rest[0] === "conversations" || rest[0] === "policy-changes") return handlePolicies(method, state, rest, body, url);
    return error(404, "not_found", "Không có đường dẫn này trong bản giả lập.");
  }

  /** Plan and apply as the server does them: nothing changes before apply, a plan works once, tokens stay masked. */
  function handleAgentAppChange(method: string, app: Schemas["AgentApp"], rest: string[], body: unknown): FakeResponse {
    const file = (app.config_path ?? "").replace(/^~/, "/Users/u");
    if (method === "GET" && rest[0] === "backups") return json(200, { items: agentAppBackups.get(app.app_id) ?? [] });
    if (method === "POST" && rest[0] === "plans" && rest.length === 1) {
      const change = (body ?? {}) as { action?: string; instance?: string; transport?: string; backup_id?: string };
      if (app.writable_transports.length === 0) return error(409, "refused", `${app.name}: trang chưa tự ghi được; dùng nút Sao chép.`);
      const entryName = change.instance === "default" ? "zano-relay" : `zano-relay-${change.instance ?? ""}`;
      const isCli = app.write_method === "app_cli";
      const line = change.action === "remove" ? "-" : "+";
      const added = change.transport === "http"
        ? [`"url": "http://127.0.0.1:8765/mcp",`, `"headers": { "Authorization": "Bearer ${MOCK_HTTP_TOKEN_MASKED}" }`]
        : [`"command": "npx",`, `"args": ["-y", "github:vinhmdev/zano-relay", "--instance", "${change.instance ?? ""}", "mcp"]`];
      const isRestore = change.action === "restore";
      const plan: Schemas["AgentAppPlan"] = {
        plan_id: `plan-${++planCount}`, action: change.action as Schemas["AgentAppPlan"]["action"], instance: isRestore ? null : (change.instance ?? null), entry_name: isRestore ? null : entryName, file_path: file,
        diff: [`--- ${file}`, `+++ ${file}`, "@@ -1,5 +1,9 @@", " {", "   \"mcpServers\": {", `${line}    "${entryName}": {`, ...added.map((text) => `${line}      ${text}`), `${line}    },`, "     \"github\": {", "       \"command\": \"…\""].join("\n"),
        file_sha256: "0".repeat(64), backup_path: isCli ? null : `${file}.zano-relay-20261215T080000000Z.bak`, write_method: isCli ? "app_cli" : "file_edit",
        cli_command: isCli ? `claude mcp ${change.action === "remove" ? "remove" : "add-json"} --scope user ${entryName}` : null, restart_note: app.restart_note ?? "", expires_at: now() + 300_000,
      };
      agentAppPlans.set(plan.plan_id, { plan, transport: change.transport === "http" ? "http" : "stdio" });
      return json(201, plan);
    }
    if (method === "POST" && rest[0] === "plans" && rest[2] === "apply") {
      const planned = agentAppPlans.get(rest[1] ?? "");
      agentAppPlans.delete(rest[1] ?? "");
      if (planned === undefined) return error(404, "plan_expired", "Bản xem trước này đã dùng hoặc đã quá 5 phút. Bấm lại để xem thay đổi mới nhất.");
      const { plan, transport } = planned;
      if (plan.instance !== null) {
        const status = plan.action === "remove" ? "missing" : "current";
        const entry = { instance: plan.instance, entry_name: plan.entry_name ?? "", transport: status === "missing" ? null : transport, status, detail: null } as const;
        const others = app.entries.filter((item) => item.instance !== plan.instance);
        app.entries = [entry, ...others];
      }
      if (plan.backup_path !== null) agentAppBackups.set(app.app_id, [{ backup_id: `b${planCount}`, path: plan.backup_path, created_at: now() }, ...(agentAppBackups.get(app.app_id) ?? [])].slice(0, 5));
      return json(200, { is_verified: true, backup_path: plan.backup_path, restart_note: plan.restart_note, app });
    }
    return error(404, "not_found", "Không có đường dẫn này trong bản giả lập.");
  }

  function handleAgentApps(method: string, rest: string[], url: URL, body: unknown): FakeResponse {
    if (method === "GET" && rest.length === 0) return json(200, { apps: agentApps });
    if (method === "GET" && rest.join("/") === "orca/bots") return json(200, ORCA_BOTS_FIXTURE);
    const appId = rest[0] ?? "";
    const isKnownApp = appId === "other" || AGENT_APPS_FIXTURE.some((app) => app.app_id === appId);
    if (!isKnownApp) return error(404, "not_found", "Không biết app này.");
    if (method === "GET" && rest[1] === "snippet" && rest.length === 2) {
      const instance = url.searchParams.get("instance");
      if (instance === null || !instances.has(instance)) return error(422, "invalid_request", "Thiếu hoặc sai instance.");
      const transport = url.searchParams.get("transport") === "http" ? "http" : "stdio";
      const bot = url.searchParams.get("bot")?.trim() ?? "";
      if (appId === "orca" && bot === "") return error(422, "invalid_request", "Chọn bot Orca sẽ nhận công cụ.");
      if ((appId === "orca" || appId === "codex") && transport === "http") return error(422, "invalid_request", "Chỉ có mẫu stdio.");
      const snippet = buildSnippetText(appId, instance, transport, MOCK_HTTP_TOKEN_MASKED, bot === "" ? null : bot);
      // like the server: never the full token over HTTP; the terminal command prints it (ADR-0007 §9)
      const command = `npx github:vinhmdev/zano-relay agent-app snippet ${appId}${instance === "default" ? "" : ` --instance ${instance}`}${transport === "http" ? " --transport http" : ""}`;
      return json(200, {
        format: snippet.format, text_masked: snippet.text, action: snippet.action, file_path: snippet.filePath, file_key: snippet.fileKey, entry_name: snippet.entryName,
        is_complete: transport === "stdio", full_snippet_command: command,
      });
    }
    const app = agentApps.find((item) => item.app_id === appId);
    return app === undefined ? error(404, "not_found", "Không biết app này.") : handleAgentAppChange(method, app, rest.slice(1), body);
  }

  return {
    /** true once POST /shutdown answered: the page's next request fails like a stopped server. */
    isOff(): boolean {
      return isOff;
    },

    /** `make web` again (dev:mock's /__mock/start). */
    turnOn(): void {
      isOff = false;
    },

    /** Test hook: what Zalo or launchd changed behind the page's back, e.g. a session refused or a daemon stopped (QA F4). */
    changeInstance(
      name: string,
      change: { sessionCheck?: Schemas["SessionCheckState"]; daemonState?: NonNullable<Schemas["InstanceSummary"]["daemon_state"]>; oldListener?: InstanceState["oldListener"] },
    ): void {
      const state = instances.get(name);
      if (state === undefined) throw new Error(`no instance ${name} in the fake`);
      if (change.sessionCheck !== undefined) {
        state.sessionCheck = change.sessionCheck;
        state.refusedAt = change.sessionCheck === "refused" ? now() : null;
      }
      if (change.daemonState !== undefined) setDaemonState(state, change.daemonState);
      if (change.oldListener !== undefined) state.oldListener = change.oldListener;
    },

    /** Test hook: what the next phone sync finishes with, or replacing recent runs / failed phone requests. */
    setPhoneSyncOutcome(
      name: string,
      outcome: { status: Schemas["PhoneSyncRequest"]["status"]; result: Record<string, unknown> | null; reason: string | null } | null,
    ): void {
      const state = instances.get(name);
      if (state === undefined) throw new Error(`no instance ${name} in the fake`);
      state.nextPhoneOutcome = outcome;
    },

    setSyncData(
      name: string,
      data: { recentRuns?: Schemas["SyncRun"][]; failedPhoneRequests?: Schemas["PhoneSyncRequest"][] },
    ): void {
      const state = instances.get(name);
      if (state === undefined) throw new Error(`no instance ${name} in the fake`);
      if (data.recentRuns !== undefined) state.fixture.sync.recent_runs = data.recentRuns;
      if (data.failedPhoneRequests !== undefined) state.fixture.failedPhoneRequests = data.failedPhoneRequests;
    },

    handle(request: FakeRequest): FakeResponse {
      const url = new URL(request.url, "http://127.0.0.1");
      const segments = url.pathname.replace(/^\/api\/v1\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
      const method = request.method.toUpperCase();

      // the real server's write check: JSON only (ADR-0007 §3 as amended)
      if (method !== "GET" && !/^application\/json(\s*;|$)/i.test(request.contentType ?? "")) {
        return error(415, "unsupported_media_type", "Chỉ nhận application/json");
      }
      if (method === "POST" && segments.length === 1 && segments[0] === "shutdown") {
        isOff = true;
        return json(202, { message: "Đã tắt trang cấu hình. Mở lại bằng npx github:vinhmdev/zano-relay web." });
      }

      if (method === "GET" && segments.length === 1 && segments[0] === "instances") {
        return json(200, {
          start_instance: options.startInstance ?? null,
          instances: [...instances.values()].map((state) => ({
            ...state.fixture.summary, is_upgrade_needed: state.isUpgradeNeeded, session_state: state.sessionState, session_check_state: state.sessionCheck, session_refused_at: state.refusedAt,
            login_state: loginStateView(state), pending_draft_count: pendingDraftCount(state),
          })),
        });
      }
      if (segments[0] === "instances" && segments.length >= 3) {
        const state = instances.get(segments[1] ?? "");
        if (state === undefined) return error(404, "not_found", "Không có instance này.");
        if (!state.fixture.summary.is_openable) return error(422, "instance_unavailable", state.fixture.summary.error ?? "Không mở được.");
        return handleInstance(method, state, segments.slice(2), request.body, url);
      }
      if (segments[0] === "agent-apps") return handleAgentApps(method, segments.slice(1), url, request.body);
      return error(404, "not_found", "Không có đường dẫn này.");
    },
  };
}

export type ConfigUiApiFake = ReturnType<typeof createConfigUiApiFake>;

/** A `fetch` that answers from the fake, for component tests. Records every request it saw. */
export function createFakeFetch(fake: ConfigUiApiFake) {
  const requests: Array<{ method: string; url: string; headers: Record<string, string>; body: unknown }> = [];
  const fetchFn: typeof fetch = (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
    const method = (init.method ?? "GET").toUpperCase();
    requests.push({ method, url, headers, body });
    // a stopped server: the connection is refused
    if (fake.isOff()) return Promise.reject(new TypeError("Failed to fetch"));
    const answer = fake.handle({ method, url, contentType: headers["content-type"] ?? null, body });
    const responseHeaders = answer.contentType === null ? undefined : { "content-type": answer.contentType };
    const responseBody = answer.body === null ? null : typeof answer.body === "string" ? answer.body : Uint8Array.from(answer.body);
    return Promise.resolve(new Response(responseBody, { status: answer.status, headers: responseHeaders }));
  };
  return { fetchFn, requests };
}

const CONTENT_SECURITY_POLICY =
  "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(text === "" ? null : (JSON.parse(text) as unknown));
      } catch {
        resolve(null);
      }
    });
  });
}

/**
 * Vite plugin for `--mode mock`: serves the fake under /api/v1 (after Tắt trang it drops every API connection, like a
 * stopped server, until `/__mock/start`), and in `vite preview` sends the real CSP of ADR-0007 §3 so the built bundle
 * is checked under it.
 */
export function configUiMockPlugin(): Plugin {
  const latencyMs = Number(process.env.MOCK_LATENCY_MS ?? "150");
  const fake = createConfigUiApiFake({
    loginStepMs: Number(process.env.MOCK_LOGIN_STEP_MS ?? "6000"),
    syncRunMs: Number(process.env.MOCK_SYNC_RUN_MS ?? "5000"),
    phoneSyncStepMs: Number(process.env.MOCK_PHONE_SYNC_STEP_MS ?? "4000"),
  });

  const middleware = (isPreview: boolean) => (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    const url = req.url ?? "/";
    if (isPreview) {
      res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
    }
    if (url === "/__mock/start" || url.startsWith("/__mock/old-listener")) {
      if (url === "/__mock/start") fake.turnOn();
      else fake.changeInstance(MOCK_INSTANCE.primary, { oldListener: url.endsWith("/make") ? OLD_LISTENERS.make : OLD_LISTENERS.reinstall });
      res.statusCode = 302;
      res.setHeader("Location", "/");
      res.end();
      return;
    }
    if (!url.startsWith("/api/")) {
      next();
      return;
    }
    if (fake.isOff()) {
      req.socket.destroy();
      return;
    }
    void readBody(req).then((body) => {
      const answer = fake.handle({ method: req.method ?? "GET", url, contentType: req.headers["content-type"] ?? null, body });
      setTimeout(() => {
        res.statusCode = answer.status;
        res.setHeader("Cache-Control", "no-store");
        if (answer.contentType !== null) res.setHeader("Content-Type", answer.contentType);
        res.end(answer.body ?? undefined);
      }, latencyMs);
    });
  };

  const announce = (port: number | undefined): void => {
    if (port === undefined) return;
    console.log(`\n  Mock Zano-relay web: http://127.0.0.1:${port}/`);
    console.log(`  Sau Tắt trang, bật lại: http://127.0.0.1:${port}/__mock/start\n`);
  };

  return {
    name: "zano-relay-config-ui-mock",
    apply: () => true,
    configureServer(server) {
      server.middlewares.use(middleware(false));
      server.httpServer?.once("listening", () => {
        const address = server.httpServer?.address();
        announce(typeof address === "object" && address !== null ? address.port : undefined);
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware(true));
      server.httpServer.once("listening", () => {
        const address = server.httpServer.address();
        announce(typeof address === "object" && address !== null ? address.port : undefined);
      });
    },
  };
}
