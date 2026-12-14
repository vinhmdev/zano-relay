/**
 * Spike S1 (ADR-0007 §7.2, "Before building"): does "Cloud của tôi" work as the draft review channel on a real account?
 * Run only by the owner, or with his go-ahead, on his own account. Two steps, nothing else:
 *
 *   node scripts/spike_s1_cloud_reply_script.ts --instance NAME --cloud-thread ID send     # one fixed text to Cloud
 *   node scripts/spike_s1_cloud_reply_script.ts --instance NAME --cloud-thread ID report   # read-only: what was stored
 *
 * "Cloud của tôi" is a 1-1 thread with a Zalo-owned account, not the account's own uid (Zalo refuses a send to the own
 * uid with code 114, S1 on 2026-12-12). The owner finds its id by typing a note there: the listener stores it as a
 * message from the account in that thread. `send` first checks, read-only, that the archive holds such a note in the
 * thread given as `--cloud-thread` (a user thread, written by the account, live, and nobody else ever wrote in it), and
 * refuses otherwise. Then it logs in with the saved session over HTTP only (no listener, like `mcp` over stdio, so the
 * running daemon keeps its websocket), prints the target, sends exactly one fixed text there, and prints Zalo's answer
 * (msgId). `report` opens the database read-only and prints the last 20 messages and their recall/edit events in that
 * thread, with the quote fields the Cloud review matches on. Neither step changes config.yaml, the send switch, the
 * allowlist or `cloud_review`. `send` refuses while `cloud_review.enabled` is on: the daemon would then read the
 * owner's reply to the test text as a command.
 * `--instance` is optional (default instance); `--data-dir` and `--config` work as for the CLI.
 */
import { ConnectSessionUseCase } from "../src/domains/identity/session/index.ts";
import { DatabaseAdapter } from "../src/core/database/database_adapter.ts";
import { CliContextAdapter, type GlobalOpts } from "../src/shared/cli/cli_context_adapter.ts";
import { AppConfig } from "../src/shared/config/app_config.ts";

/** The one text `send` posts; it names itself so the owner knows what it is and that it went nowhere else. */
const SPIKE_TEXT = "Zano-relay S1: tin thử chỉ gửi vào Cloud của tôi. Giữ tin này, chọn Trả lời và viết: ok";
/** zca-js ThreadType.User */
const THREAD_TYPE_USER = 0;

function argValue(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}

const step = process.argv.at(-1);
const cloudThreadArg = argValue("--cloud-thread");
if ((step !== "send" && step !== "report") || cloudThreadArg === undefined || !/^\d+$/.test(cloudThreadArg)) {
  console.error("Cách dùng: node scripts/spike_s1_cloud_reply_script.ts [--instance TÊN] --cloud-thread ID-CLOUD send|report");
  process.exit(64);
}
const cloudThread: string = cloudThreadArg;
const opts: GlobalOpts = { instance: argValue("--instance"), dataDir: argValue("--data-dir"), config: argValue("--config") };
const { paths, log, config } = CliContextAdapter.resolveInstanceContext(opts);
/** The account logged in last, as the daemon and the config page pick it. */
const ACCOUNT_SQL = "SELECT id, zalo_uid FROM accounts ORDER BY COALESCE(last_login_at, 0) DESC, id LIMIT 1";

/** The Cloud conversation, if the archive proves it: the account's own live note there, and nobody else ever wrote in it. */
function provenCloud(): { accountUid: string; conversationId: number; noteCount: number } {
  const db = DatabaseAdapter.openReadOnlyConnection(paths.dbFile);
  try {
    const account = db.prepare(ACCOUNT_SQL).get() as { id: number; zalo_uid: string } | undefined;
    if (!account) throw new Error("Chưa có tài khoản trong cơ sở dữ liệu; không gửi gì.");
    if (cloudThread === account.zalo_uid) throw new Error("ID-CLOUD là uid của chính tài khoản, không phải Cloud của tôi; không gửi gì.");
    const conversation = db.prepare("SELECT id FROM conversations WHERE account_id = ? AND thread_type = 'user' AND zalo_thread_id = ?")
      .get(account.id, cloudThread) as { id: number } | undefined;
    if (!conversation) throw new Error(`Không có hội thoại 1-1 ${cloudThread} trong cơ sở dữ liệu; không gửi gì.`);
    const notes = db.prepare("SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND sender_zalo_uid = ? AND source = 'listen'")
      .get(conversation.id, account.zalo_uid) as { n: number };
    const others = db.prepare("SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND (sender_zalo_uid IS NULL OR sender_zalo_uid <> ?)")
      .get(conversation.id, account.zalo_uid) as { n: number };
    if (notes.n === 0) throw new Error(`Chưa có ghi chú nào chủ tài khoản gõ trong hội thoại ${cloudThread}; không gửi gì.`);
    if (others.n > 0) throw new Error(`Hội thoại ${cloudThread} có ${others.n} tin của người khác, không phải Cloud của tôi; không gửi gì.`);
    return { accountUid: account.zalo_uid, conversationId: conversation.id, noteCount: notes.n };
  } finally {
    db.close();
  }
}

if (step === "send") {
  if (AppConfig.readConfigFileNow(config.source.path).cloud_review.enabled) {
    throw new Error("cloud_review.enabled đang bật: daemon sẽ đọc câu trả lời cho tin thử như một lệnh. Tắt nó trước; không gửi gì.");
  }
  const proof = provenCloud();
  const client = await ConnectSessionUseCase.execute(paths, log);
  if (client.ownId !== proof.accountUid) throw new Error("Phiên đăng nhập không phải tài khoản trong cơ sở dữ liệu; không gửi gì.");
  console.log(`Gửi 1 tin vào Cloud của tôi (thread ${cloudThread}; có ${proof.noteCount} ghi chú của chủ tài khoản, không ai khác viết ở đó):\n${SPIKE_TEXT}`);
  const answer = await client.sendMessage({ msg: SPIKE_TEXT }, cloudThread, THREAD_TYPE_USER);
  console.log(`Zalo trả về: ${JSON.stringify(answer)}`);
  process.exit(0);
}

const db = DatabaseAdapter.openReadOnlyConnection(paths.dbFile);
try {
  const account = db.prepare(ACCOUNT_SQL).get() as { id: number; zalo_uid: string } | undefined;
  if (!account) throw new Error("Chưa có tài khoản trong cơ sở dữ liệu.");
  const conversation = db.prepare("SELECT id FROM conversations WHERE account_id = ? AND thread_type = 'user' AND zalo_thread_id = ?")
    .get(account.id, cloudThread) as { id: number } | undefined;
  if (!conversation) {
    console.log(`Chưa có hội thoại Cloud của tôi (thread ${cloudThread}) trong cơ sở dữ liệu.`);
  } else {
    const messages = db.prepare(`SELECT id, msg_id, cli_msg_id, sender_zalo_uid, source, quote_msg_id, quote_cli_msg_id, is_deleted, sent_at,
        substr(content_text, 1, 60) AS text FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 20`).all(conversation.id);
    console.log(`Cloud của tôi (thread ${cloudThread}), 20 tin mới nhất:`);
    console.table(messages);
    const events = db.prepare(`SELECT id, event_type, target_msg_id, target_cli_msg_id, actor_zalo_uid, created_at FROM message_events
        WHERE conversation_id = ? ORDER BY id DESC LIMIT 20`).all(conversation.id);
    console.log("Thu hồi / sửa trong Cloud của tôi:");
    console.table(events);
  }
} finally {
  db.close();
}
