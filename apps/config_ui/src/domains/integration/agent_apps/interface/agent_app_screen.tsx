import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type {
  AgentApp,
  AgentAppApi,
  AgentAppEntry,
  AgentAppEntryStatus,
  AgentAppId,
  AgentAppSnippet,
  McpTransport,
  OrcaBotList,
} from "../models/agent_app_model.ts";
import { AGENT_APP_IDS } from "../models/agent_app_model.ts";
import { AgentAppChangeScreen } from "./agent_app_change_screen.tsx";
import { copyTextToClipboard } from "../../../../shared/interface/copy_button_screen.tsx";
import type { CopyText } from "../../../../shared/interface/copy_button_screen.tsx";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { DetailItem } from "../../../../shared/interface/detail_disclosure_screen.tsx";

export interface AgentAppScreenProps {
  instance: string;
  agentAppApi: AgentAppApi;
  /** Writes to the clipboard; defaults to navigator.clipboard. */
  copyText?: (text: string) => Promise<void>;
}

const ENTRY_STATUS_LABELS: Record<AgentAppEntryStatus, string> = {
  missing: "chưa kết nối",
  current: "đã kết nối",
  outdated: "cần cập nhật",
  conflict: "trùng tên, không phải Zano-relay",
  managed_elsewhere: "do Orca quản lý",
  unreadable: "không đọc được",
};

const ENTRY_STATUS_TONES: Record<AgentAppEntryStatus, string> = {
  missing: "neutral",
  current: "ok",
  outdated: "warn",
  conflict: "bad",
  managed_elsewhere: "info",
  unreadable: "bad",
};

const PROBLEM_LABELS: Record<NonNullable<AgentApp["problem"]>, string> = {
  unparseable_file: "File cấu hình đang lỗi cú pháp; sửa file trước khi dán.",
  unknown_format: "Không nhận ra định dạng file cấu hình.",
};

/** Apps whose snippet exists only for stdio (the server answers 422 for http). */
const STDIO_ONLY_APPS: readonly AgentAppId[] = ["codex", "orca"];

/** What to do with a command, said before it; the command itself is one click away (owner rule 12/12/2026). */
const RUN_COMMAND_LABEL = "Chạy lệnh trong Terminal";
/**
 * Downloads and builds Zano-relay into npx's cache and exits 0, so the first start from an app does not time out:
 * on an empty cache that took 20 s here and over 4 minutes on QA's network (QA f374c9d); the `mcp` launcher then
 * reuses the same cache entry (about 3 s).
 */
const PREWARM_COMMAND = "npx -y github:vinhmdev/zano-relay --help";

const OTHER_APP: AgentApp = {
  app_id: "other",
  name: "Ứng dụng khác",
  is_installed: true,
  install_url: null,
  config_path: null,
  write_method: "snippet_only",
  writable_transports: [],
  restart_note: "Mở lại ứng dụng nếu nó không tự nhận.",
  entries: [],
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

function toAppId(value: string): AgentAppId | null {
  return (AGENT_APP_IDS as readonly string[]).includes(value) ? (value as AgentAppId) : null;
}

/** A path at or under this length is said whole in the step ("~/.cursor/mcp.json"); a longer one by its last folders. */
const SHORT_PATH_LENGTH = 45;

/**
 * Which file, said so it cannot be mistaken (Antigravity and Windsurf both use mcp_config.json, Gemini CLI and VS Code
 * both have a settings.json): "~/.cursor/mcp.json" when short, else "mcp.json trong thư mục Code/User". The full path
 * is in Xem nội dung with its own Sao chép button.
 */
function fileLabelOf(filePath: string): string {
  const shown = filePath.replace(/^\/Users\/[^/]+(?=\/)/, "~");
  if (shown.length <= SHORT_PATH_LENGTH) return shown;
  const parts = shown.split("/").filter((part) => part !== "");
  const name = parts.pop() ?? shown;
  return `${name} trong thư mục ${parts.slice(-2).join("/")}`;
}

/**
 * Inside code a line may break at spaces, after a "/" that ends a path segment (not the first "/" of `"/Users`, `//`),
 * and after a ":" that starts the next folder of a PATH value (`…/bin:/usr/bin`), never inside `--scope` or
 * `zano-relay`, nor mid-segment in `v24.15.0/bin`.
 */
const CODE_BREAK = /(?<=[^\s"/:]\/)|(?<=:)(?=\/[^/])/;

/**
 * Text split into unbreakable pieces: lines wrap only between pieces (`code`: see CODE_BREAK; `slash`: after every "/"
 * of a file path); a piece wider than the block on its own still wraps inside (CSS .snippet__token).
 * The DOM text stays exactly `text`, so selecting and copying by hand gives the same characters.
 */
function WrappedText({ text, splitAt }: { text: string; splitAt: "code" | "slash" }) {
  const pieces = splitAt === "code" ? text.split(/(\s+)/).flatMap((word) => (/^\s*$/.test(word) ? [word] : word.split(CODE_BREAK))) : text.split(/(?<=\/)/);
  return (
    <>
      {pieces.map((piece, index) =>
        piece === "" || /^\s+$/.test(piece) ? (
          piece
        ) : (
          <span key={index} class="snippet__token">
            {piece}
          </span>
        ),
      )}
    </>
  );
}

/**
 * What to do with the snippet, in plain words: run a command, or paste into a file named by its file name (the full
 * path is in Chi tiết). `isNextStep`: the step after the command that prints the whole snippet.
 */
function actionLabel(snippet: AgentAppSnippet, isNextStep = false): string {
  if (snippet.action === "run_command") return isNextStep ? "Rồi chạy lệnh mà bước trên in ra, cũng trong Terminal" : RUN_COMMAND_LABEL;
  const target = snippet.file_path === null ? "file cấu hình MCP của ứng dụng" : `file ${fileLabelOf(snippet.file_path)}`;
  return isNextStep ? `Rồi dán đoạn mà bước trên in ra vào ${target}` : `Dán vào ${target}`;
}

/** How to merge into a file that may already hold servers, or an older Zano-relay entry; null for a command. */
function pasteNote(snippet: AgentAppSnippet): string | null {
  if (snippet.action !== "paste_into_file") return null;
  const entry = snippet.entry_name;
  if (snippet.format === "toml") return `Thêm vào cuối file (chưa có file thì tạo mới). Đã có bảng [mcp_servers.${entry}]: thay bảng đó, đừng thêm bảng thứ hai.`;
  const key = snippet.file_key ?? "mcpServers";
  return `Chưa có file: tạo mới với nội dung này. File đã có "${key}": chép mục "${entry}" vào đó; nếu đã có "${entry}" thì thay mục cũ, đừng thêm mục thứ hai.`;
}

/**
 * The one merge rule that must be seen before Sao chép nội dung, said under the step (review b9d0863 #1): pasting over
 * a file that already lists other servers deletes them. The full rule (new file, an older entry) is in Xem nội dung.
 */
function pasteWarning(snippet: AgentAppSnippet): string | null {
  if (snippet.action !== "paste_into_file") return null;
  // the replace case is said too: a second [mcp_servers.<name>] table makes the whole TOML file unreadable (re-review S1)
  if (snippet.format === "toml") {
    return `File đã có nội dung: thêm vào cuối file; đã có [mcp_servers.${snippet.entry_name}] thì thay khối đó. Đừng thay cả file.`;
  }
  return `File đã có nội dung: chỉ thêm (hoặc thay) mục "${snippet.entry_name}" trong phần "${snippet.file_key ?? "mcpServers"}", đừng thay cả file.`;
}

/** The file to paste into, as a Chi tiết item with its own Sao chép button; none for a command. */
function fileItems(snippet: AgentAppSnippet): DetailItem[] {
  if (snippet.action !== "paste_into_file" || snippet.file_path === null) return [];
  return [
    {
      label: "File cần dán vào",
      value: snippet.file_path,
      copyLabel: "Sao chép đường dẫn",
      display: <WrappedText text={snippet.file_path} splitAt="slash" />,
      valueClass: "snippet__path",
    },
  ];
}

/**
 * One step: the plain instruction, a Sao chép button for the whole text, and the text itself behind "Xem lệnh" /
 * "Xem nội dung" (with the file path and how to merge into an existing file). Never a wall of code on the card.
 */
function SnippetBlock({
  label,
  hint,
  warning,
  format,
  text,
  testId,
  extraItems = [],
  note,
  copyText,
}: {
  label: ComponentChildren;
  hint?: string;
  /** a short rule shown under the step, never hidden */
  warning?: string | null;
  format: AgentAppSnippet["format"];
  text: string;
  testId: string;
  extraItems?: DetailItem[];
  note?: string | null;
  copyText: CopyText;
}) {
  const isCommand = format === "shell";
  return (
    <div class="snippet">
      <p class="snippet__label">
        {label}
        {hint !== undefined && <span class="snippet__hint">{hint}</span>}
        {warning !== undefined && warning !== null && <span class="snippet__hint snippet__warning">{warning}</span>}
      </p>
      <DetailDisclosureScreen
        summary={isCommand ? "Xem lệnh" : "Xem nội dung"}
        quickCopy={{ value: text, label: isCommand ? "Sao chép lệnh" : "Sao chép nội dung" }}
        items={[
          ...extraItems,
          {
            label: isCommand ? "Lệnh" : format === "toml" ? "Nội dung (TOML)" : "Nội dung (JSON)",
            value: text,
            canCopy: false,
            display: <WrappedText text={text} splitAt="code" />,
            testId,
          },
        ]}
        copyText={copyText}
      >
        {note ?? undefined}
      </DetailDisclosureScreen>
    </div>
  );
}

/**
 * The snippet for one app and instance. stdio carries no secret: one step, copied as shown. http has the token masked
 * and no endpoint returns it (ADR-0007 §9): step one is the terminal command that prints the whole snippet, step two
 * says what to do with what it prints; the masked text is only a preview, without a copy button.
 */
function SnippetPanel({
  appId,
  instance,
  bot,
  transport,
  onTransportChange,
  agentAppApi,
  copyText,
}: {
  appId: AgentAppId;
  instance: string;
  bot?: string;
  transport: McpTransport;
  /** null: this app has one kind of connection */
  onTransportChange: ((transport: McpTransport) => void) | null;
  agentAppApi: AgentAppApi;
  copyText: CopyText;
}) {
  const [snippet, setSnippet] = useState<AgentAppSnippet | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isCancelled = false;
    setSnippet(null);
    setError(null);
    agentAppApi.getSnippet(appId, instance, transport, bot).then(
      (loaded) => !isCancelled && setSnippet(loaded),
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [appId, instance, transport, bot, agentAppApi]);

  return (
    <div class="connect">
      {snippet === null && error === null && <p class="muted small">Đang lấy cách kết nối…</p>}
      {error !== null && <p class="notice notice--bad small">{error}</p>}
      {snippet !== null && snippet.is_complete && (
        <SnippetBlock
          label={actionLabel(snippet)}
          format={snippet.format}
          text={snippet.text_masked}
          testId={`snippet-${appId}`}
          extraItems={fileItems(snippet)}
          warning={pasteWarning(snippet)}
          note={pasteNote(snippet)}
          copyText={copyText}
        />
      )}
      {snippet !== null && !snippet.is_complete && (
        <>
          <SnippetBlock
            label={`${RUN_COMMAND_LABEL} để in cấu hình đầy đủ (kèm mã bí mật)`}
            format="shell"
            text={snippet.full_snippet_command}
            testId={`snippet-command-${appId}`}
            copyText={copyText}
          />
          <div class="snippet">
            <p class="snippet__label">
              {actionLabel(snippet, true)}
              {pasteWarning(snippet) !== null && <span class="snippet__hint snippet__warning">{pasteWarning(snippet)}</span>}
            </p>
            <DetailDisclosureScreen
              summary="Xem mẫu (mã bí mật đã che)"
              items={[
                ...fileItems(snippet),
                {
                  label: "Mẫu, không dùng để dán",
                  value: snippet.text_masked,
                  canCopy: false,
                  display: <WrappedText text={snippet.text_masked} splitAt="code" />,
                  valueClass: "snippet__code--preview",
                  testId: `snippet-${appId}`,
                },
              ]}
              copyText={copyText}
            >
              {pasteNote(snippet) ?? undefined}
            </DetailDisclosureScreen>
          </div>
        </>
      )}
      {onTransportChange !== null && (
        <DetailDisclosureScreen summary="Tuỳ chọn nâng cao" isInitiallyOpen={transport === "http"}>
          <label class="field field--row">
            <span class="field__label">Kiểu kết nối</span>
            <select
              class="field__input"
              value={transport}
              onChange={(event) => onTransportChange(event.currentTarget.value === "http" ? "http" : "stdio")}
            >
              <option value="stdio">Mặc định (khuyên dùng)</option>
              <option value="http">Qua tiến trình nền (HTTP)</option>
            </select>
          </label>
        </DetailDisclosureScreen>
      )}
    </div>
  );
}

const OTHER_BOT = "__other__";

/** Orca: the bot that gets the tool is picked (or typed) first; until then there is no command to copy. */
function OrcaConnect({ instance, agentAppApi, copyText }: { instance: string; agentAppApi: AgentAppApi; copyText: CopyText }) {
  const [botList, setBotList] = useState<OrcaBotList | null>(null);
  const [choice, setChoice] = useState("");
  const [typedBot, setTypedBot] = useState("");

  useEffect(() => {
    let isCancelled = false;
    agentAppApi.listOrcaBots().then(
      (loaded) => !isCancelled && setBotList(loaded),
      () => !isCancelled && setBotList({ bot_names: [], is_list_available: false }),
    );
    return () => {
      isCancelled = true;
    };
  }, [agentAppApi]);

  if (botList === null) return <p class="muted small">Đang lấy danh sách bot Orca…</p>;
  const hasList = botList.bot_names.length > 0;
  const isTyping = !hasList || choice === OTHER_BOT;
  const bot = (isTyping ? typedBot : choice).trim();
  return (
    <div class="connect">
      {hasList && (
        <label class="field">
          <span class="field__label">Bot nhận công cụ</span>
          <select class="field__input" value={choice} onChange={(event) => setChoice(event.currentTarget.value)}>
            <option value="">Chọn bot…</option>
            {botList.bot_names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
            <option value={OTHER_BOT}>Tên khác…</option>
          </select>
        </label>
      )}
      {isTyping && (
        <label class="field">
          <span class="field__label">Tên bot Orca</span>
          <input
            class="field__input"
            type="text"
            value={typedBot}
            maxLength={100}
            placeholder="vd. Trợ lý Zalo"
            onInput={(event) => setTypedBot(event.currentTarget.value)}
          />
        </label>
      )}
      {!hasList && (
        <p class="muted small">
          {botList.is_list_available ? "Orca chưa có bot nào; tạo bot trong Orca rồi gõ tên ở đây." : "Không lấy được danh sách bot; gõ đúng tên bot như trong Orca."}
        </p>
      )}
      {bot === "" ? (
        <p class="muted small" data-testid="orca-bot-needed">
          Chọn bot để lấy lệnh.
        </p>
      ) : (
        <SnippetPanel appId="orca" instance={instance} bot={bot} transport="stdio" onTransportChange={null} agentAppApi={agentAppApi} copyText={copyText} />
      )}
    </div>
  );
}

/** Which instance an entry serves, in words: the selected one, another named one, or one Zano-relay cannot tell. */
function entryLabel(entry: AgentAppEntry, instance: string): string {
  if (entry.instance === null) return "Mục Zano-relay khác";
  return entry.instance === instance ? "Instance đang chọn" : `Instance “${entry.instance}”`;
}

/**
 * The server's detail of an entry, split into a plain line for the card and the technical value (argv, a path, a URL,
 * a flag) for its (i) (review b9d0863 #3). Detail texts of src/domains/integration/agent_apps/services/server_entry_service.ts `statusOf`; any
 * other text is already plain words and stays on the card.
 */
const DETAIL_PATTERNS: ReadonlyArray<{ pattern: RegExp; line: string; label: string }> = [
  { pattern: /^Tham số khác: (.+)$/s, line: "Lệnh chạy khác với cách kết nối mới.", label: "Lệnh đang có trong file" },
  { pattern: /^URL khác (.+)$/s, line: "Địa chỉ khác với cách kết nối mới.", label: "Địa chỉ đúng" },
  { pattern: /^Đường dẫn Node không còn \((.+)\)$/s, line: "Đường dẫn Node.js trong mục này không còn trên máy.", label: "Đường dẫn không còn" },
  { pattern: /^Không còn file (.+)$/s, line: "File Zano-relay mà mục này trỏ tới không còn.", label: "File không còn" },
  { pattern: /^Thiếu (--instance \S+): (.+)$/s, line: "Lệnh chưa ghi tên instance, nên có thể mở nhầm tài khoản Zalo khác.", label: "Phần còn thiếu" },
  { pattern: /^Mở instance khác \((.*)\)$/s, line: "Mục này mở một instance khác.", label: "Instance mục này mở" },
  { pattern: /^Chỉ đọc \((mcp --read-only)\): (.+)$/s, line: "Chỉ đọc: agent chỉ có công cụ đọc, không đồng bộ, không tải tệp, không gửi tin.", label: "Tuỳ chọn trong lệnh" },
];

function splitDetail(detail: string): { line: string; item: DetailItem | null } {
  for (const { pattern, line, label } of DETAIL_PATTERNS) {
    const match = pattern.exec(detail);
    if (match !== null) return { line, item: { label, value: match[1] ?? detail } };
  }
  return { line: detail, item: null };
}

/** One entry: who it is for and its state in words; its name in the app's file and any technical value behind (i). */
function EntryRow({ entry, instance, copyText }: { entry: AgentAppEntry; instance: string; copyText: CopyText }) {
  const detail = entry.detail !== null && entry.detail !== undefined && entry.detail !== "" ? splitDetail(entry.detail) : null;
  const items: DetailItem[] = [
    ...(entry.entry_name !== undefined ? [{ label: "Tên mục trong file cấu hình", value: entry.entry_name }] : []),
    ...(detail?.item !== null && detail?.item !== undefined ? [detail.item] : []),
  ];
  const label = entryLabel(entry, instance);
  return (
    <li class="entries__item">
      <div class="entries__line">
        <span>
          {label}
          {items.length > 0 && <DetailDisclosureScreen kind="info" summary={`Chi tiết mục: ${label}`} items={items} copyText={copyText} />}
        </span>
        <span class={`pill pill--${ENTRY_STATUS_TONES[entry.status]}`}>{ENTRY_STATUS_LABELS[entry.status]}</span>
      </div>
      {detail !== null && <p class="muted small wrap">{detail.line}</p>}
    </li>
  );
}

interface AppCardProps {
  app: AgentApp;
  instance: string;
  agentAppApi: AgentAppApi;
  onChanged?: (app: AgentApp) => void;
  copyText: CopyText;
}

function AppCard({ app, instance, agentAppApi, onChanged, copyText }: AppCardProps) {
  const [transport, setTransport] = useState<McpTransport>("stdio");
  const [isConnectOpen, setIsConnectOpen] = useState(app.is_installed);
  const appId = toAppId(app.app_id);
  const isOther = app.app_id === "other";
  const entries = [...app.entries].sort((left, right) => Number(right.instance === instance) - Number(left.instance === instance));
  const installUrl = app.install_url ?? null;
  // the app's config file: technical, so behind Chi tiết (owner rule 12/12/2026); each entry's name is in its own (i)
  const technicalItems: DetailItem[] =
    app.config_path !== null && app.config_path !== undefined ? [{ label: "File cấu hình của ứng dụng", value: app.config_path, copyLabel: "Sao chép đường dẫn" }] : [];
  const canChange = onChanged !== undefined && app.is_installed && app.writable_transports.length > 0;
  return (
    <article class="card app-card" aria-label={app.name}>
      <header class="app-card__head">
        <h3 class="card__title">{app.name}</h3>
        {!isOther && <span class={`pill pill--${app.is_installed ? "ok" : "neutral"}`}>{app.is_installed ? "Đã cài" : "Chưa cài"}</span>}
      </header>
      {!app.is_installed && installUrl !== null && (
        <p class="muted small">
          Chưa có trên máy này.{" "}
          <a class="link" href={installUrl} target="_blank" rel="noopener noreferrer">
            Tải {app.name}
          </a>
        </p>
      )}
      {app.problem !== null && app.problem !== undefined && <p class="notice notice--bad small">{PROBLEM_LABELS[app.problem]}</p>}
      {entries.length > 0 && (
        <ul class="entries">
          {entries.map((entry, index) => (
            <EntryRow key={`${entry.entry_name ?? "entry"}-${index}`} entry={entry} instance={instance} copyText={copyText} />
          ))}
        </ul>
      )}
      {canChange && (
        <>
          <AgentAppChangeScreen key={`${instance} ${transport}`} app={app} instance={instance} transport={transport} agentAppApi={agentAppApi} onChanged={onChanged} copyText={copyText} />
          <p class="muted small">Hoặc tự làm:</p>
        </>
      )}
      {appId !== null && !app.is_installed && (
        <button type="button" class="button button--link" aria-expanded={isConnectOpen} onClick={() => setIsConnectOpen(!isConnectOpen)}>
          {isConnectOpen ? "Ẩn cách kết nối" : "Xem cách kết nối"}
        </button>
      )}
      {appId !== null && isConnectOpen && (
        <>
          {appId === "orca" ? (
            <OrcaConnect instance={instance} agentAppApi={agentAppApi} copyText={copyText} />
          ) : (
            <SnippetPanel
              appId={appId}
              instance={instance}
              transport={transport}
              onTransportChange={STDIO_ONLY_APPS.includes(appId) ? null : setTransport}
              agentAppApi={agentAppApi}
              copyText={copyText}
            />
          )}
          {app.restart_note !== undefined && app.restart_note !== "" && <p class="muted small">Sau đó: {app.restart_note}</p>}
        </>
      )}
      {technicalItems.length > 0 && <DetailDisclosureScreen summary="File cấu hình của ứng dụng" items={technicalItems} copyText={copyText} />}
    </article>
  );
}

/** Escape closes the native "Chưa cài trên máy này" group like every Chi tiết (QA F5); an open Chi tiết inside closes first. */
function closeOnEscape(event: KeyboardEvent): void {
  const details = event.currentTarget as HTMLDetailsElement;
  if (event.key !== "Escape" || !details.open) return;
  details.open = false;
  details.querySelector("summary")?.focus();
}

/** Kết nối: one card per agent app, each snippet labelled with exactly what to do with it, and, where the page can write, a Kết nối button (ADR-0007 §9). */
export function AgentAppScreen({ instance, agentAppApi, copyText = copyTextToClipboard }: AgentAppScreenProps) {
  const [apps, setApps] = useState<AgentApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isCancelled = false;
    agentAppApi.listAgentApps().then(
      (loaded) => !isCancelled && setApps(loaded),
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [agentAppApi]);

  if (apps === null) {
    return (
      <section class="subscreen">
        <h2 class="screen__title">Ứng dụng agent</h2>
        {error === null ? <p class="muted">Đang tải…</p> : <p class="notice notice--bad">{error}</p>}
      </section>
    );
  }

  const replaceApp = (changed: AgentApp): void => setApps((shown) => (shown ?? []).map((app) => (app.app_id === changed.app_id ? changed : app)));
  const installed = apps.filter((app) => app.is_installed);
  const absent = apps.filter((app) => !app.is_installed);
  const hasOther = apps.some((app) => app.app_id === "other");

  return (
    <section class="subscreen">
      <h2 class="screen__title">Ứng dụng agent</h2>
      <p class="muted small">
        Bấm Kết nối, xem thay đổi rồi đồng ý. Ứng dụng không có nút Kết nối thì bấm Sao chép và làm đúng dòng in đậm ở trên nút.
        {instance !== "default" && ` Cách kết nối dưới đây dành cho instance “${instance}”.`}
      </p>
      <div class="prewarm">
        <SnippetBlock
          label={`Trước lần kết nối đầu tiên: ${RUN_COMMAND_LABEL.charAt(0).toLowerCase()}${RUN_COMMAND_LABEL.slice(1)}`}
          hint="Chạy lại sau mỗi lần cập nhật Zano-relay. Lần đầu cần mạng và có thể mất vài phút."
          format="shell"
          text={PREWARM_COMMAND}
          testId="snippet-prewarm"
          copyText={copyText}
        />
      </div>
      <div class="grid grid--apps">
        {installed.map((app) => (
          <AppCard key={app.app_id} app={app} instance={instance} agentAppApi={agentAppApi} onChanged={replaceApp} copyText={copyText} />
        ))}
        {!hasOther && <AppCard app={OTHER_APP} instance={instance} agentAppApi={agentAppApi} copyText={copyText} />}
      </div>
      {absent.length > 0 && (
        <details class="absent" onKeyDown={closeOnEscape}>
          <summary>Chưa cài trên máy này ({absent.length})</summary>
          <div class="grid grid--apps">
            {absent.map((app) => (
              <AppCard key={app.app_id} app={app} instance={instance} agentAppApi={agentAppApi} copyText={copyText} />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
