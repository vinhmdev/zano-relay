/**
 * Realistic data for the config UI mock (dev:mock) and the component tests. Every value is typed by the generated
 * contract types, so a contract change that breaks a fixture fails `npm run typecheck`. Names and ids are made up.
 */
import type { components } from "../../src/generated/config_ui_api.ts";

type Schemas = components["schemas"];

/** Mock instance names and what each one demonstrates. */
export const MOCK_INSTANCE = {
  /** Logged in, daemon running: login needs `force`, then succeeds and offers a daemon restart. */
  primary: "default",
  /** Not logged in, daemon not installed: the first QR expires, "Tạo mã mới" then succeeds; restart is refused. */
  work: "cong-viec",
  /** Broken config: listed, cannot be opened. */
  broken: "hong",
  /** session.json is there but Zalo refused it (the daemon exited 2): "Cần đăng nhập lại", re-login without force. */
  loggedOut: "bi-dang-xuat",
  /** an older build made its database: only Nâng cấp works, then it is a plain instance */
  old: "ban-cu",
} as const;

export interface MockInstanceFixture {
  summary: Schemas["InstanceSummary"];
  status: Schemas["InstanceStatus"] | null;
  sync: Schemas["SyncOverview"];
  /** phone sync requests that ended in error or cancelled, newest first (GET …/phone-sync-requests `recent_requests`) */
  failedPhoneRequests?: Schemas["PhoneSyncRequest"][];
  pingTargets: { items: Schemas["PingTarget"][]; upcoming_kinds: Array<"claude_code_channel" | "api_key_runner">; is_import_pending: boolean };
  /** the Nháp screen's drafts (ADR-0007 §7.5), open and closed */
  drafts?: Schemas["Draft"][];
  /** Nhật ký gửi, newest first (ADR-0007 §12 item 6) */
  sendAttempts?: Schemas["SendAttempt"][];
  /** the Quyền gửi screen's conversations (ADR-0007 §6, §12 item 5) and its history, newest first */
  policies?: Schemas["ConversationPolicyRow"][];
  policyChanges?: Schemas["PolicyChange"][];
}

/** A draft as the server returns it; the fields a test changes are given. */
function draft(nowMs: number, d: Pick<Schemas["Draft"], "id" | "text"> & Partial<Schemas["Draft"]>): Schemas["Draft"] {
  const createdAt = d.created_at ?? nowMs - 20 * 60_000;
  return {
    version: 1, status: "pending", conversation_id: 11, thread_type: "user", target_label: "Trần Thị Bích", original_text: d.text, mentions: [],
    quote_message_id: null, in_response_to_message_id: null, trigger_kind: "direct", reason: null,
    client_label: "claude-code", newer_message_count: 0, created_at: createdAt, expires_at: createdAt + 24 * HOUR_MS, decided_at: null,
    decided_via: null, discard_reason: null, discard_note: null, short_code: "K7M", cloud_notice_status: "none", send_after: null, send_attempt_id: null,
    ...d,
  };
}

/** One attempt as the server returns it; the fields a test changes are given. */
function attempt(a: Pick<Schemas["SendAttempt"], "id" | "created_at"> & Partial<Schemas["SendAttempt"]>): Schemas["SendAttempt"] {
  return {
    action: "send_message", status: "sent", origin: "mcp", conversation_id: 11, thread_type: "user", target_label: "Trần Thị Bích", draft_id: null, reason: null,
    request: { text: "Dạ vâng ạ." }, finished_at: a.created_at + 900, ...a,
  };
}

/** The send log, newest first: one attempt per origin and outcome, then 60 older ones so the list has a second page. */
export function createSendAttemptFixtures(nowMs: number): Schemas["SendAttempt"][] {
  const minute = 60_000;
  return [
    attempt({ id: 108, created_at: nowMs - 2 * minute, origin: "system", target_label: "Cloud của tôi", conversation_id: 90, draft_id: 32, request: { text: "Nháp M3X · Gia đình: Dạ con về trước 8h ạ." } }),
    attempt({ id: 107, created_at: nowMs - 6 * minute, status: "refused", conversation_id: 13, target_label: "Nhóm bán hàng", thread_type: "group", reason: "hội thoại này đang Chặn: agent không gửi được" }),
    attempt({ id: 106, created_at: nowMs - 31 * minute, origin: "owner_ui", draft_id: 30, request: { text: "Ok, em gửi báo giá chiều nay." } }),
    attempt({ id: 105, created_at: nowMs - 55 * minute, origin: "owner_zalo", draft_id: 28, target_label: "Anh Tuấn", conversation_id: 16, request: { text: "Ok anh." } }),
    attempt({ id: 104, created_at: nowMs - 70 * minute, action: "send_image", status: "failed", reason: "Zalo không trả lời sau 30 giây", request: { path: "/Users/u/Pictures/bao-gia.png", caption: "Báo giá" } }),
    attempt({ id: 103, created_at: nowMs - 90 * minute, status: "dry_run" }),
    attempt({ id: 102, created_at: nowMs - 120 * minute, action: "react_to_message", request: { message_id: 812, reaction: "heart" } }),
    attempt({ id: 101, created_at: nowMs - 150 * minute, status: "pending", finished_at: null }),
    ...Array.from({ length: 60 }, (_, index) => attempt({ id: 100 - index, created_at: nowMs - (200 + index) * minute, target_label: "Chị Mai", conversation_id: 15 })),
  ];
}

/**
 * Three drafts waiting, each an agent's send_message held back by Chỉ nháp, so with no reason (one posted to "Cloud của
 * tôi" with a newer message in its group, one whose Cloud notice did not go out), and three closed ones (one sent with
 * "ok" in Cloud, one discarded with "huỷ" there), for the primary instance.
 */
export function createDraftFixtures(nowMs: number): Schemas["Draft"][] {
  return [
    draft(nowMs, { id: 31, text: "Khoảng 7h anh về nhé.", created_at: nowMs - 30 * 60_000 }),
    draft(nowMs, {
      id: 32, text: "Dạ con về trước 8h ạ.", conversation_id: 12, thread_type: "group", target_label: "Gia đình", newer_message_count: 2,
      short_code: "M3X", cloud_notice_status: "sent", cloud_notice_at: nowMs - 24 * 60_000, created_at: nowMs - 25 * 60_000,
    }),
    draft(nowMs, {
      id: 33, text: "Dạ em nhận rồi ạ, cảm ơn chị.", conversation_id: 15, target_label: "Chị Mai", short_code: "T4P",
      cloud_notice_status: "failed", cloud_notice_at: nowMs - 4 * 60_000, created_at: nowMs - 5 * 60_000,
    }),
    draft(nowMs, {
      id: 28, text: "Ok anh.", status: "sent", version: 3, target_label: "Anh Tuấn", conversation_id: 16, decided_at: nowMs - 4 * HOUR_MS,
      decided_via: "owner_zalo", send_attempt_id: 87, short_code: "R9C", cloud_notice_status: "sent", cloud_notice_at: nowMs - 5 * HOUR_MS,
    }),
    draft(nowMs, {
      id: 30, text: "Ok, em gửi báo giá chiều nay.", original_text: "Dạ, em gửi báo giá trong hôm nay ạ.", status: "sent", version: 3,
      target_label: "Anh Hùng", conversation_id: 13, decided_at: nowMs - 2 * HOUR_MS, decided_via: "owner_ui", send_attempt_id: 88,
    }),
    draft(nowMs, {
      id: 29, text: "Mai mình gặp nhé.", status: "discarded", version: 2, target_label: "Lan", conversation_id: 14, decided_at: nowMs - 3 * HOUR_MS,
      decided_via: "owner_zalo", discard_reason: "owner", discard_note: null, short_code: "H7D", cloud_notice_status: "sent", cloud_notice_at: nowMs - 3.5 * HOUR_MS,
    }),
  ];
}

const HOUR_MS = 3_600_000;

/** A conversation on Quyền gửi; without its own row it follows the default (draft_only, groups mention_only). */
function policy(nowMs: number, p: Pick<Schemas["ConversationPolicyRow"], "conversation_id" | "name"> & Partial<Schemas["ConversationPolicyRow"]>): Schemas["ConversationPolicyRow"] {
  const isGroup = p.thread_type === "group";
  return {
    thread_type: "user", zalo_thread_id: `${7_100_000_000_000_000 + p.conversation_id}`, last_message_at: nowMs - p.conversation_id * 60_000,
    mode: "draft_only", group_trigger: isGroup ? "mention_only" : null, is_explicit: false, is_trigger_explicit: false, is_hidden_from_mcp: false,
    version: null, ...p,
  };
}

/** Three 1-1 chats, a group with its own mode and a hidden one, and the allowlist import in the history. */
export function createPolicyFixtures(nowMs: number): { policies: Schemas["ConversationPolicyRow"][]; policyChanges: Schemas["PolicyChange"][] } {
  return {
    policies: [
      policy(nowMs, { conversation_id: 11, name: "Trần Thị Bích", mode: "auto_send", is_explicit: true, version: 1 }),
      policy(nowMs, { conversation_id: 12, name: "Gia đình", thread_type: "group", group_trigger: "mention_only" }),
      policy(nowMs, { conversation_id: 13, name: "Anh Hùng" }),
      policy(nowMs, { conversation_id: 15, name: "Nhóm dự án", thread_type: "group", mode: "auto_send", is_explicit: true, group_trigger: "needs_answer", is_trigger_explicit: true, version: 1 }),
      policy(nowMs, { conversation_id: 16, name: "Hồ sơ riêng", mode: "blocked", is_explicit: true, is_hidden_from_mcp: true, version: 2 }),
    ],
    policyChanges: [
      {
        id: 3, subject: "conversation_policy", thread_type: "user", zalo_thread_id: "7100000000000000016", target_label: "Hồ sơ riêng",
        before: { mode: "draft_only", is_hidden_from_mcp: false }, after: { mode: "blocked", is_hidden_from_mcp: true }, changed_by: "cli", changed_at: nowMs - 2 * HOUR_MS,
      },
      {
        id: 2, subject: "conversation_policy", thread_type: "group", zalo_thread_id: "7100000000000000015", target_label: "Nhóm dự án",
        before: null, after: { mode: "auto_send", group_trigger: "needs_answer", is_hidden_from_mcp: false }, changed_by: "import", changed_at: nowMs - 30 * HOUR_MS,
      },
      {
        id: 1, subject: "send_policy_defaults", thread_type: null, zalo_thread_id: null, target_label: null, before: null,
        after: { default_user_mode: "draft_only", default_group_mode: "draft_only", default_group_trigger: "mention_only" }, changed_by: "import", changed_at: nowMs - 30 * HOUR_MS,
      },
    ],
  };
}

/** The send settings of a mock instance (ADR-0010, ADR-0007 §6): the send switch off, the built-in defaults from the database. */
export function sendSettings(overrides: Partial<Schemas["SendSettings"]> = {}): Schemas["SendSettings"] {
  return {
    version: 1,
    source: "database",
    is_send_enabled: false,
    cli_command: "npx github:vinhmdev/zano-relay config send on|off",
    config_problem: null,
    default_user_mode: "draft_only",
    default_group_mode: "draft_only",
    default_group_trigger: "mention_only",
    config: {
      is_dry_run: false,
      per_minute: 2,
      per_hour: 5,
      upload_dirs: ["~/Downloads/zano-relay-upload"],
      config_file: "~/.config/zano-relay/config.yaml",
      is_allowlist_ignored: false,
    },
    updated_at: null,
    updated_by: null,
    ...overrides,
  };
}

export function createInstanceFixtures(nowMs: number): Record<string, MockInstanceFixture> {
  const primaryAccount = { zalo_uid: "4471829301234567890", display_name: "Nguyễn Văn An" };
  const workAccount = { zalo_uid: "5582930412345678901", display_name: "An (công việc)" };
  return {
    [MOCK_INSTANCE.primary]: {
      summary: {
        name: MOCK_INSTANCE.primary,
        is_default: true,
        is_openable: true,
        error: null,
        account: primaryAccount,
        session_state: "saved",
        session_check_state: "valid",
        session_refused_at: null,
        daemon_state: "running",
        pending_draft_count: 2,
      },
      status: {
        name: MOCK_INSTANCE.primary,
        account: primaryAccount,
        daemon: {
          launchd_label: "local.zano-relay.daemon",
          state: "running",
          lease_holder: "daemon",
          lease_heartbeat_age_ms: 9_000,
        },
        session: {
          file_state: "saved",
          state: "valid",
          refused_at: null,
          refused_reason: null,
          accepted_at: nowMs - 3 * HOUR_MS,
          login_unavailable_streak: 0,
          open_incident_since: null,
        },
        last_sync_finished_at: nowMs - 42 * 60_000,
        webhook: { is_configured: true, url_masked: "https://hooks.orca.example/…7f3c", target_count: 1, pending_delivery_count: 1, failed_delivery_count: 0 },
        send: sendSettings(),
        pending_draft_count: 2,
        is_draft_feature_ready: true,
      },
      sync: {
        periodic_sync: { is_enabled: true, interval_minutes: 60, scopes: ["contacts", "groups", "group_history"] },
        recent_runs: [
          {
            id: 412,
            kind: "sync",
            status: "done",
            started_at: nowMs - 43 * 60_000,
            finished_at: nowMs - 42 * 60_000,
            summary: {
              accountId: 1, friends: 214, groups: 18, members: 1_342, groupHistoryPages: 4, phoneConversations: 0, phoneUnresolved: 0, apiCalls: 41,
              ingest: { messagesInserted: 96, messagesUpdated: 0, edits: 0, reactions: 2, undos: 0, events: 1 }, errors: [],
            },
            reason: null,
          },
          {
            id: 411,
            kind: "sync",
            status: "error",
            started_at: nowMs - 2 * HOUR_MS,
            finished_at: nowMs - 2 * HOUR_MS + 8_000,
            summary: { accountId: 1, friends: 214, groups: 0, members: 0, groupHistoryPages: 0, apiCalls: 2, errors: ["429"] },
            reason: "Zalo trả lỗi 429 (quá nhiều yêu cầu); lần sau sẽ chạy tiếp.",
          },
          {
            // a phone sync of the last 7 days (ADR-0009, QA df55bfe #4)
            id: 410,
            kind: "sync",
            status: "done",
            started_at: nowMs - 4 * HOUR_MS,
            finished_at: nowMs - 4 * HOUR_MS + 95_000,
            summary: { accountId: 1, phoneConversations: 12, phoneUnresolved: 1, apiCalls: 3, errors: [] },
            reason: null,
            phone_sync: true,
            phone_since_ms: nowMs - 4 * HOUR_MS - 7 * 24 * HOUR_MS - 20_000,
          },
          {
            id: 409,
            kind: "listen",
            status: "stopped",
            started_at: nowMs - 26 * HOUR_MS,
            finished_at: nowMs - 3 * HOUR_MS,
            summary: {
              accountId: 1, stopReason: "signal", connects: 1, reconnects: 2, handlerErrors: 0,
              ingest: { messagesInserted: 1_532, messagesUpdated: 7, edits: 3, reactions: 40, undos: 2, events: 5 },
            },
            reason: null,
          },
          {
            // an all-history phone sync the phone turned down; its request (#68) carries the same reason
            id: 408,
            kind: "sync",
            status: "error",
            started_at: nowMs - 28 * HOUR_MS,
            finished_at: nowMs - 28 * HOUR_MS + 40_000,
            summary: { accountId: 1, phoneConversations: 0, apiCalls: 1, errors: [] },
            reason: null,
            phone_sync: true,
            phone_since_ms: 0,
          },
        ],
        conversation_count: 186,
        message_count: 48_213,
      },
      failedPhoneRequests: [
        {
          id: 68, status: "error", run_by: "ui", since_ms: 0, requested_at: nowMs - 28 * HOUR_MS - 1_000, started_at: nowMs - 28 * HOUR_MS - 1_000,
          finished_at: nowMs - 28 * HOUR_MS + 40_000, progress: null, result: null, reason: "Điện thoại đã từ chối yêu cầu.", run_id: 408,
        },
        {
          id: 66, status: "error", run_by: "daemon", since_ms: nowMs - 30 * HOUR_MS - 30 * 24 * HOUR_MS, requested_at: nowMs - 30 * HOUR_MS,
          started_at: null, finished_at: nowMs - 30 * HOUR_MS + 60_000, progress: null, result: null,
          reason: "tiến trình nền không nhận yêu cầu trong 60 giây", run_id: null,
        },
      ],
      drafts: createDraftFixtures(nowMs),
      sendAttempts: createSendAttemptFixtures(nowMs),
      ...createPolicyFixtures(nowMs),
      pingTargets: {
        items: [
          {
            target_id: "t1",
            version: 2,
            kind: "orca",
            label: "Orca – bot Zalo",
            url_masked: "https://hooks.orca.example/…7f3c",
            events: ["zalo.messages", "zalo.session_lost"],
            is_enabled: true,
            last_test: { tested_at: nowMs - 5 * HOUR_MS, is_ok: true, http_status: 202, duration_ms: 312, error: null },
            pending_delivery_count: 1,
            failed_delivery_count: 0,
          },
          {
            target_id: "t2",
            version: 1,
            kind: "n8n",
            label: "n8n ở nhà",
            url_masked: "http://127.0.0.1/…a9d0",
            events: ["zalo.session_lost"],
            is_enabled: false,
            last_test: { tested_at: nowMs - 30 * HOUR_MS, is_ok: false, http_status: null, duration_ms: 10_000, error: "Hết 10 giây chờ" },
            pending_delivery_count: 0,
            failed_delivery_count: 3,
          },
        ],
        upcoming_kinds: ["claude_code_channel", "api_key_runner"],
        is_import_pending: false,
      },
    },
    [MOCK_INSTANCE.work]: {
      summary: {
        name: MOCK_INSTANCE.work,
        is_default: false,
        is_openable: true,
        error: null,
        account: workAccount,
        session_state: "no_session",
        session_check_state: "missing",
        daemon_state: "not_installed",
        pending_draft_count: 0,
      },
      status: {
        name: MOCK_INSTANCE.work,
        account: workAccount,
        daemon: { launchd_label: "local.zano-relay.cong-viec", state: "not_installed", lease_holder: null, lease_heartbeat_age_ms: null },
        session: { file_state: "no_session", state: "missing", login_unavailable_streak: 2, open_incident_since: nowMs - 3 * HOUR_MS },
        last_sync_finished_at: null,
        webhook: { is_configured: false, url_masked: null, target_count: 0, pending_delivery_count: 0, failed_delivery_count: 0 },
        send: sendSettings({
          cli_command: "npx github:vinhmdev/zano-relay --instance cong-viec config send on|off",
          config: {
            is_dry_run: true,
            per_minute: 5,
            per_hour: 30,
            config_file: "~/.config/zano-relay/instances/cong-viec/config.yaml",
          },
        }),
        pending_draft_count: 0,
      },
      sync: {
        periodic_sync: { is_enabled: false, interval_minutes: 60, scopes: [] },
        recent_runs: [],
        conversation_count: 0,
        message_count: 0,
      },
      pingTargets: { items: [], upcoming_kinds: ["claude_code_channel", "api_key_runner"], is_import_pending: false },
    },
    [MOCK_INSTANCE.loggedOut]: {
      summary: {
        name: MOCK_INSTANCE.loggedOut,
        is_default: false,
        is_openable: true,
        error: null,
        account: { zalo_uid: "6693041523456789012", display_name: "An (bán hàng)" },
        session_state: "saved",
        session_check_state: "refused",
        session_refused_at: nowMs - 20 * 60_000,
        daemon_state: "stopped",
        pending_draft_count: 0,
      },
      status: {
        name: MOCK_INSTANCE.loggedOut,
        account: { zalo_uid: "6693041523456789012", display_name: "An (bán hàng)" },
        daemon: { launchd_label: "local.zano-relay.bi-dang-xuat", state: "stopped", pid: null, lease_holder: null, lease_heartbeat_age_ms: null },
        session: {
          file_state: "saved",
          state: "refused",
          refused_at: nowMs - 20 * 60_000,
          refused_reason: "login_failed",
          accepted_at: null,
          login_unavailable_streak: 0,
          open_incident_since: null,
        },
        last_sync_finished_at: nowMs - 26 * HOUR_MS,
        webhook: { is_configured: false, url_masked: null, target_count: 0, pending_delivery_count: 0, failed_delivery_count: 0 },
        send: sendSettings(),
        pending_draft_count: 0,
      },
      sync: { recent_runs: [], conversation_count: 12, message_count: 840 },
      pingTargets: { items: [], upcoming_kinds: ["claude_code_channel", "api_key_runner"], is_import_pending: false },
    },
    [MOCK_INSTANCE.old]: {
      summary: {
        name: MOCK_INSTANCE.old, is_default: false, is_openable: true, error: null, is_upgrade_needed: true,
        account: { zalo_uid: "5512907734561234098", display_name: "An (kho)" }, session_state: "saved", session_check_state: "valid",
        daemon_state: "running", pending_draft_count: 0,
      },
      status: {
        name: MOCK_INSTANCE.old,
        account: { zalo_uid: "5512907734561234098", display_name: "An (kho)" },
        daemon: { launchd_label: "local.zano-relay.ban-cu", state: "running", pid: 5120, lease_holder: "daemon", lease_heartbeat_age_ms: 4_000 },
        session: { file_state: "saved", state: "valid", login_unavailable_streak: 0, open_incident_since: null },
        last_sync_finished_at: nowMs - 2 * HOUR_MS,
        webhook: { is_configured: false, url_masked: null, target_count: 0, pending_delivery_count: 0, failed_delivery_count: 0 },
        send: sendSettings(),
        pending_draft_count: 0,
      },
      sync: { recent_runs: [], conversation_count: 31, message_count: 2_410 },
      pingTargets: { items: [], upcoming_kinds: ["claude_code_channel", "api_key_runner"], is_import_pending: false },
    },
    [MOCK_INSTANCE.broken]: {
      summary: {
        name: MOCK_INSTANCE.broken,
        is_default: false,
        is_openable: false,
        error: "config.yaml dòng 7: http.port phải từ 1024 đến 65535",
        account: null,
      },
      status: null,
      sync: { recent_runs: [] },
      pingTargets: { items: [], upcoming_kinds: [], is_import_pending: false },
    },
  };
}

export const AGENT_APPS_FIXTURE: Schemas["AgentApp"][] = [
  {
    app_id: "claude_code",
    name: "Claude Code",
    is_installed: true,
    install_url: "https://code.claude.com/docs/en/setup",
    config_path: "~/.claude.json",
    write_method: "app_cli",
    writable_transports: ["stdio"],
    restart_note: "Phiên mới thấy ngay; phiên đang mở cần /mcp kết nối lại.",
    problem: null,
    entries: [
      { instance: "default", entry_name: "zano-relay", transport: "stdio", status: "current", detail: null },
      { instance: "cong-viec", entry_name: "zano-relay-cong-viec", transport: "stdio", status: "outdated", detail: "đường dẫn Node không còn" },
    ],
  },
  {
    app_id: "antigravity",
    name: "Antigravity",
    is_installed: true,
    install_url: "https://antigravity.google/download",
    config_path: "~/.gemini/config/mcp_config.json",
    write_method: "file_edit",
    writable_transports: ["stdio", "http"],
    restart_note: "Mở phiên Antigravity mới, hoặc làm mới trong bảng MCP của ứng dụng.",
    problem: null,
    entries: [
      { instance: "default", entry_name: "zano-relay", transport: null, status: "missing", detail: null },
      { instance: null, entry_name: "zano-relay-orca-78b399", transport: "stdio", status: "managed_elsewhere", detail: "Orca tự ghi mục này" },
    ],
  },
  {
    app_id: "vscode",
    name: "VS Code (Copilot agent)",
    is_installed: true,
    install_url: "https://code.visualstudio.com/download",
    config_path: "~/Library/Application Support/Code/User/mcp.json",
    write_method: "file_edit",
    writable_transports: ["stdio", "http"],
    restart_note: "Reload Window.",
    problem: null,
    entries: [{ instance: "default", entry_name: "zano-relay", transport: null, status: "missing", detail: "file chưa có" }],
  },
  {
    app_id: "orca",
    name: "Orca",
    is_installed: true,
    install_url: "https://github.com/stablyai/orca",
    config_path: null,
    write_method: "snippet_only",
    writable_transports: [],
    restart_note: "Bot nhận công cụ ngay, không cần mở lại.",
    problem: null,
    entries: [],
  },
  {
    app_id: "claude_desktop",
    name: "Claude Desktop",
    is_installed: false,
    install_url: "https://claude.com/download",
    config_path: "~/Library/Application Support/Claude/claude_desktop_config.json",
    write_method: "file_edit",
    writable_transports: ["stdio"],
    restart_note: "Thoát hẳn rồi mở lại app.",
    problem: null,
    entries: [],
  },
  {
    app_id: "cursor",
    name: "Cursor",
    is_installed: false,
    install_url: "https://cursor.com/download",
    config_path: "~/.cursor/mcp.json",
    write_method: "file_edit",
    writable_transports: ["stdio", "http"],
    restart_note: "Bật lại server trong Cursor Settings.",
    problem: null,
    entries: [],
  },
  {
    app_id: "codex",
    name: "Codex CLI",
    is_installed: false,
    install_url: "https://developers.openai.com/codex/cli",
    config_path: "~/.codex/config.toml",
    write_method: "snippet_only",
    writable_transports: [],
    restart_note: "Phiên mới.",
    problem: null,
    entries: [],
  },
];

/** The fake HTTP token the mock puts into HTTP snippets: masked on screen; only the terminal command prints it whole. */
export const MOCK_HTTP_TOKEN = "zr_mock_4c1d7a9e0b2f6c3d8e5a1b7c9f2c";
export const MOCK_HTTP_TOKEN_MASKED = "zr_…9f2c";

/** The file each mock app reads, as the server reports it (absolute, a made-up home). */
const MOCK_CONFIG_FILES: Record<string, { path: string; key: string } | undefined> = {
  claude_desktop: { path: "/Users/u/Library/Application Support/Claude/claude_desktop_config.json", key: "mcpServers" },
  codex: { path: "/Users/u/.codex/config.toml", key: "mcp_servers" },
  cursor: { path: "/Users/u/.cursor/mcp.json", key: "mcpServers" },
  antigravity: { path: "/Users/u/.gemini/config/mcp_config.json", key: "mcpServers" },
  vscode: { path: "/Users/u/Library/Application Support/Code/User/mcp.json", key: "servers" },
};

/**
 * Like the server's snippet: the short npx launcher with `--instance` always (default too), the chosen Orca bot quoted,
 * and for Claude Code `claude mcp remove … && claude mcp add …` when the fixture already lists an entry for the instance.
 */
export function buildSnippetText(appId: string, instance: string, transport: "stdio" | "http", token: string, bot: string | null): {
  format: "json" | "toml" | "shell";
  text: string;
  action: "run_command" | "paste_into_file";
  filePath: string | null;
  fileKey: string | null;
  entryName: string;
} {
  const entryName = instance === "default" ? "zano-relay" : `zano-relay-${instance}`;
  const args = ["-y", "github:vinhmdev/zano-relay", "--instance", instance, "mcp"];
  const command = { format: "shell" as const, action: "run_command" as const, filePath: null, fileKey: null, entryName };
  if (appId === "claude_code") {
    const add =
      transport === "stdio"
        ? `claude mcp add --scope user ${entryName} -- npx ${args.join(" ")}`
        : `claude mcp add --scope user --transport http ${entryName} http://127.0.0.1:8787/mcp --header 'Authorization: Bearer ${token}'`;
    const status = AGENT_APPS_FIXTURE.find((app) => app.app_id === "claude_code")?.entries.find((entry) => entry.instance === instance)?.status ?? "missing";
    const isReplace = status !== "missing" && status !== "conflict";
    return { ...command, text: isReplace ? `claude mcp remove --scope user ${entryName} && ${add}` : add };
  }
  if (appId === "orca") {
    return { ...command, text: `orca bot tools add 'npx ${args.join(" ")}' --name ${entryName} --bot '${(bot ?? "").replace(/'/g, "'\\''")}'` };
  }
  const file = MOCK_CONFIG_FILES[appId];
  if (appId === "codex") {
    return {
      format: "toml", action: "paste_into_file", filePath: file?.path ?? null, fileKey: "mcp_servers", entryName,
      text: `[mcp_servers.${entryName}]\ncommand = "npx"\nargs = [${args.map((a) => JSON.stringify(a)).join(", ")}]\n`,
    };
  }
  const key = file?.key ?? "mcpServers";
  // like the server: apps opened from the Dock that do not load the shell's PATH get env.PATH
  const env = ["claude_desktop", "cursor", "antigravity", "windsurf"].includes(appId) ? { env: { PATH: "/Users/u/.nvm/versions/node/v24.15.0/bin:/usr/bin:/bin" } } : {};
  const entry =
    transport === "stdio"
      ? { command: "npx", args, ...env }
      : { url: "http://127.0.0.1:8787/mcp", headers: { Authorization: `Bearer ${token}` } };
  return { format: "json", action: "paste_into_file", filePath: file?.path ?? null, fileKey: key, entryName, text: JSON.stringify({ [key]: { [entryName]: entry } }, null, 2) };
}

/** What `orca bot list` gives the mock. */
export const ORCA_BOTS_FIXTURE = { bot_names: ["Bot Manager", "Google Workspace"], is_list_available: true };
