import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type {
  AgentApp,
  AgentAppApi,
  AgentAppEntryStatus,
  AgentAppId,
  AgentAppSnippet,
  McpTransport,
  OrcaBotList,
} from "../models/agent_app_model.ts";
import { AGENT_APP_IDS } from "../models/agent_app_model.ts";

export interface AgentAppScreenProps {
  instance: string;
  agentAppApi: AgentAppApi;
  /** Writes to the clipboard; defaults to navigator.clipboard. */
  copyText?: (text: string) => Promise<void>;
}

type CopyText = (text: string) => Promise<void>;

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

const RUN_COMMAND_LABEL = "Chạy lệnh này trong Terminal";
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
  restart_note: "Mở lại ứng dụng nếu nó không tự nhận.",
  entries: [],
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

function toAppId(value: string): AgentAppId | null {
  return (AGENT_APP_IDS as readonly string[]).includes(value) ? (value as AgentAppId) : null;
}

function defaultCopyText(text: string): Promise<void> {
  const clipboard = globalThis.navigator?.clipboard;
  if (clipboard === undefined) return Promise.reject(new Error("Trình duyệt không cho phép sao chép."));
  return clipboard.writeText(text);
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
 * What to do with the snippet, said once above it: run it, or paste it into this exact file (path on its own line).
 * `isNextStep`: the second step after a command ("Rồi dán vào file …"), so the verb is not capitalised mid-sentence.
 */
function SnippetActionLabel({ snippet, isNextStep = false }: { snippet: AgentAppSnippet; isNextStep?: boolean }) {
  const lead = (verb: string): string => (isNextStep ? `Rồi ${verb.charAt(0).toLowerCase()}${verb.slice(1)}` : verb);
  if (snippet.action === "run_command") return <p class="snippet__label">{lead(RUN_COMMAND_LABEL)}</p>;
  if (snippet.file_path === null) return <p class="snippet__label">{lead("Dán vào file cấu hình MCP của ứng dụng")}</p>;
  return (
    <p class="snippet__label">
      {lead("Dán vào file")}{" "}
      <span class="snippet__path mono">
        <WrappedText text={snippet.file_path} splitAt="slash" />
      </span>
    </p>
  );
}

const FORMAT_LABELS: Record<AgentAppSnippet["format"], string> = { shell: "Lệnh", json: "JSON", toml: "TOML" };

/** How to merge into a file that may already hold servers, or an older Zano-relay entry; null for a command. */
function pasteNote(snippet: AgentAppSnippet): string | null {
  if (snippet.action !== "paste_into_file") return null;
  const entry = snippet.entry_name;
  if (snippet.format === "toml") return `Thêm vào cuối file (chưa có file thì tạo mới). Đã có bảng [mcp_servers.${entry}]: thay bảng đó, đừng thêm bảng thứ hai.`;
  const key = snippet.file_key ?? "mcpServers";
  return `Chưa có file: tạo mới với nội dung này. File đã có "${key}": chép mục "${entry}" vào đó; nếu đã có "${entry}" thì thay mục cũ, đừng thêm mục thứ hai.`;
}

type CopyState = { kind: "idle" } | { kind: "copying" } | { kind: "copied" } | { kind: "error"; message: string };

/** One snippet: what to do with it, the text (wrapped, never a horizontal scroll), and its own Sao chép button. */
function SnippetBlock({
  label,
  format,
  text,
  testId,
  note,
  copyText,
}: {
  label: ComponentChildren;
  format: AgentAppSnippet["format"];
  text: string;
  testId: string;
  note?: string | null;
  copyText: CopyText;
}) {
  const [copyState, setCopyState] = useState<CopyState>({ kind: "idle" });
  useEffect(() => setCopyState({ kind: "idle" }), [text]);
  const copy = (): void => {
    setCopyState({ kind: "copying" });
    copyText(text).then(
      () => setCopyState({ kind: "copied" }),
      (failure: unknown) => setCopyState({ kind: "error", message: messageOf(failure) }),
    );
  };
  return (
    <div class="snippet">
      {label}
      <div class="snippet__box">
        <div class="snippet__bar">
          <span class="snippet__format">{FORMAT_LABELS[format]}</span>
          <button type="button" class="button button--small" disabled={copyState.kind === "copying"} onClick={copy}>
            {copyState.kind === "copied" ? "Đã sao chép" : copyState.kind === "copying" ? "Đang sao chép…" : "Sao chép"}
          </button>
        </div>
        <pre class="snippet__code" data-testid={testId}>
          <WrappedText text={text} splitAt="code" />
        </pre>
      </div>
      {note !== undefined && note !== null && <p class="muted small">{note}</p>}
      {copyState.kind === "error" && (
        <p class="notice notice--bad small" role="alert">
          {copyState.message}
        </p>
      )}
    </div>
  );
}

/**
 * The snippet for one app and instance. stdio carries no secret: one block, copied as shown. http has the token masked
 * and no endpoint returns it (ADR-0007 §9): the copyable block is the terminal command that prints the whole snippet,
 * and the masked text is a preview without a copy button.
 */
function SnippetPanel({
  appId,
  instance,
  bot,
  agentAppApi,
  copyText,
}: {
  appId: AgentAppId;
  instance: string;
  bot?: string;
  agentAppApi: AgentAppApi;
  copyText: CopyText;
}) {
  const [transport, setTransport] = useState<McpTransport>("stdio");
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

  const canUseHttp = !STDIO_ONLY_APPS.includes(appId);
  return (
    <div class="connect">
      {snippet === null && error === null && <p class="muted small">Đang lấy đoạn cấu hình…</p>}
      {error !== null && <p class="notice notice--bad small">{error}</p>}
      {snippet !== null && snippet.is_complete && (
        <SnippetBlock
          label={<SnippetActionLabel snippet={snippet} />}
          format={snippet.format}
          text={snippet.text_masked}
          testId={`snippet-${appId}`}
          note={pasteNote(snippet)}
          copyText={copyText}
        />
      )}
      {snippet !== null && !snippet.is_complete && (
        <>
          <SnippetBlock
            label={<p class="snippet__label">{RUN_COMMAND_LABEL} để in đoạn cấu hình đầy đủ (kèm token)</p>}
            format="shell"
            text={snippet.full_snippet_command}
            testId={`snippet-command-${appId}`}
            copyText={copyText}
          />
          <div class="snippet">
            <SnippetActionLabel snippet={snippet} isNextStep />
            <div class="snippet__box">
              <pre class="snippet__code snippet__code--preview" data-testid={`snippet-${appId}`}>
                <WrappedText text={snippet.text_masked} splitAt="code" />
              </pre>
            </div>
            <p class="muted small">Token bị che. Lấy bản đủ: chạy lệnh ở trên.</p>
          </div>
        </>
      )}
      {canUseHttp && (
        <label class="field field--row">
          <span class="field__label">Kiểu kết nối</span>
          <select
            class="field__input"
            value={transport}
            onChange={(event) => setTransport(event.currentTarget.value === "http" ? "http" : "stdio")}
          >
            <option value="stdio">Mặc định (khuyên dùng)</option>
            <option value="http">Nâng cao: HTTP (cần daemon)</option>
          </select>
        </label>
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
          {botList.is_list_available ? "Orca chưa có bot nào; tạo bot trong Orca rồi gõ tên ở đây." : "Không lấy được danh sách bot; gõ đúng tên bot trong Orca (lệnh orca bot list)."}
        </p>
      )}
      {bot === "" ? (
        <p class="muted small" data-testid="orca-bot-needed">
          Chọn bot để hiện lệnh.
        </p>
      ) : (
        <SnippetPanel appId="orca" instance={instance} bot={bot} agentAppApi={agentAppApi} copyText={copyText} />
      )}
    </div>
  );
}

function AppCard({ app, instance, agentAppApi, copyText }: { app: AgentApp; instance: string; agentAppApi: AgentAppApi; copyText: CopyText }) {
  const [isConnectOpen, setIsConnectOpen] = useState(app.is_installed);
  const appId = toAppId(app.app_id);
  const isOther = app.app_id === "other";
  const entries = [...app.entries].sort((left, right) => Number(right.instance === instance) - Number(left.instance === instance));
  const installUrl = app.install_url ?? null;
  return (
    <article class="card app-card" aria-label={app.name}>
      <header class="app-card__head">
        <h3 class="card__title">{app.name}</h3>
        {!isOther && <span class={`pill pill--${app.is_installed ? "ok" : "neutral"}`}>{app.is_installed ? "Đã cài" : "Chưa cài"}</span>}
      </header>
      {!app.is_installed && installUrl !== null && (
        <div class="actions">
          <a class="button button--primary" href={installUrl} target="_blank" rel="noopener noreferrer">
            Tải {app.name}
          </a>
        </div>
      )}
      {app.problem !== null && app.problem !== undefined && <p class="notice notice--bad small">{PROBLEM_LABELS[app.problem]}</p>}
      {entries.length > 0 && (
        <ul class="entries">
          {entries.map((entry, index) => (
            <li key={`${entry.entry_name ?? "entry"}-${index}`} class="entries__item">
              <div class="entries__line">
                <span class="mono wrap">{entry.entry_name ?? "—"}</span>
                <span class={`pill pill--${ENTRY_STATUS_TONES[entry.status]}`}>{ENTRY_STATUS_LABELS[entry.status]}</span>
              </div>
              {((entry.instance !== null && entry.instance !== instance) || (entry.detail !== null && entry.detail !== undefined)) && (
                <div class="muted small wrap">
                  {entry.instance !== null && entry.instance !== instance ? `instance ${entry.instance}` : ""}
                  {entry.instance !== null && entry.instance !== instance && entry.detail ? " · " : ""}
                  {entry.detail ?? ""}
                </div>
              )}
            </li>
          ))}
        </ul>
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
            <SnippetPanel appId={appId} instance={instance} agentAppApi={agentAppApi} copyText={copyText} />
          )}
          {app.restart_note !== undefined && app.restart_note !== "" && <p class="muted small">Sau đó: {app.restart_note}</p>}
        </>
      )}
    </article>
  );
}

/** Kết nối: one card per agent app, each snippet labelled with exactly what to do with it (ADR-0007 §9, read-only). */
export function AgentAppScreen({ instance, agentAppApi, copyText = defaultCopyText }: AgentAppScreenProps) {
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

  const installed = apps.filter((app) => app.is_installed);
  const absent = apps.filter((app) => !app.is_installed);
  const hasOther = apps.some((app) => app.app_id === "other");

  return (
    <section class="subscreen">
      <h2 class="screen__title">Ứng dụng agent</h2>
      <p class="muted small">
        Bấm Sao chép rồi làm đúng dòng in đậm phía trên đoạn đó.
        {instance !== "default" && ` Các đoạn dưới đây dành cho instance “${instance}”.`}
      </p>
      <div class="prewarm">
        <SnippetBlock
          label={
            <p class="snippet__label">
              {RUN_COMMAND_LABEL}
              <span class="snippet__hint">Chạy một lần trước khi kết nối và sau mỗi lần cập nhật Zano-relay: lần đầu cần mạng và có thể mất vài phút.</span>
            </p>
          }
          format="shell"
          text={PREWARM_COMMAND}
          testId="snippet-prewarm"
          copyText={copyText}
        />
      </div>
      <div class="grid grid--apps">
        {installed.map((app) => (
          <AppCard key={app.app_id} app={app} instance={instance} agentAppApi={agentAppApi} copyText={copyText} />
        ))}
        {!hasOther && <AppCard app={OTHER_APP} instance={instance} agentAppApi={agentAppApi} copyText={copyText} />}
      </div>
      {absent.length > 0 && (
        <details class="absent">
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
