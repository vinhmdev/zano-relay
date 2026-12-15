import { useEffect, useRef, useState } from "preact/hooks";
import { ApiRequestError } from "../../../../core/http/api_client_adapter.ts";
import { DateTimeFormatService } from "../../../../shared/format/date_time_format_service.ts";
import type { CopyText } from "../../../../shared/interface/copy_button_screen.tsx";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { DetailItem } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { AgentApp, AgentAppApi, AgentAppBackup, AgentAppChange, AgentAppEntry, AgentAppPlan, McpTransport } from "../models/agent_app_model.ts";

export interface AgentAppChangeScreenProps {
  app: AgentApp;
  instance: string;
  transport: McpTransport;
  agentAppApi: AgentAppApi;
  /** the app's card after a change was written */
  onChanged: (app: AgentApp) => void;
  copyText: CopyText;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

/** The preview no longer fits the file (or is too old): the same change can be looked at again. */
const isStale = (error: unknown): boolean => error instanceof ApiRequestError && (error.code === "file_changed" || error.code === "plan_expired");

const CONFIRM_LABELS: Record<AgentAppPlan["action"], string> = { add: "Kết nối", update: "Cập nhật", remove: "Gỡ kết nối", restore: "Khôi phục" };

/** What Đồng ý will do, in words; the file, the diff and the command are in Xem thay đổi. */
function summaryOf(plan: AgentAppPlan, appName: string): string {
  switch (plan.action) {
    case "add":
      return `Thêm Zano-relay vào ${appName}. Các server khác trong ${appName} giữ nguyên.`;
    case "update":
      return `Thay mục Zano-relay trong ${appName} bằng cách kết nối mới. Các server khác giữ nguyên.`;
    case "remove":
      return `Gỡ Zano-relay khỏi ${appName}: agent ở đó không đọc tin Zalo được nữa. Các server khác giữ nguyên.`;
    case "restore":
      return `Đưa cả tệp cấu hình của ${appName} về bản sao lưu đã chọn. Thay đổi sau bản đó, kể cả của server khác, sẽ mất khỏi tệp.`;
  }
}

function planItems(plan: AgentAppPlan): DetailItem[] {
  return [
    { label: "Tệp sẽ thay đổi", value: plan.file_path, copyLabel: "Sao chép đường dẫn" },
    { label: "Thay đổi (dòng + là thêm, dòng - là bỏ)", value: plan.diff, canCopy: false, valueClass: "change__diff", testId: "plan-diff" },
    ...(plan.backup_path !== null ? [{ label: "Bản cũ được giữ ở", value: plan.backup_path, copyLabel: "Sao chép đường dẫn" }] : []),
    ...(plan.cli_command !== null ? [{ label: "Lệnh sẽ chạy", value: plan.cli_command, copyLabel: "Sao chép lệnh" }] : []),
  ];
}

const DONE_LABELS: Record<AgentAppPlan["action"], string> = { add: "Đã kết nối.", update: "Đã cập nhật.", remove: "Đã gỡ kết nối.", restore: "Đã khôi phục." };

/** The changes the card offers for the selected instance's entry; none for an entry that is not ours. */
function offeredChanges(entry: AgentAppEntry | undefined, transport: McpTransport): Array<"add" | "update" | "remove"> {
  switch (entry?.status) {
    case undefined:
    case "missing":
      return ["add"];
    case "outdated":
      return ["update", "remove"];
    case "current":
      return entry.transport === transport ? ["remove"] : ["update", "remove"];
    default:
      return [];
  }
}

/**
 * Add, update, remove or restore without leaving the page (ADR-0007 §9.3): the server works out the change first, the
 * owner reads it and agrees, then it is written. Nothing here holds a command, a path or file content to send. The card
 * mounts it anew for another instance or transport, so a preview is never about something else.
 */
export function AgentAppChangeScreen({ app, instance, transport, agentAppApi, onChanged, copyText }: AgentAppChangeScreenProps) {
  const [change, setChange] = useState<AgentAppChange | null>(null);
  const [plan, setPlan] = useState<AgentAppPlan | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<{ message: string; canRetry: boolean } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [backups, setBackups] = useState<AgentAppBackup[] | null>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (plan !== null) confirmButton.current?.focus();
  }, [plan]);

  const run = (work: () => Promise<void>): void => {
    setIsBusy(true);
    setError(null);
    work()
      .catch((failure: unknown) => {
        setPlan(null);
        setError({ message: messageOf(failure), canRetry: isStale(failure) });
      })
      .finally(() => setIsBusy(false));
  };
  const preview = (next: AgentAppChange): void => {
    setChange(next);
    setDone(null);
    setPlan(null);
    run(async () => setPlan(await agentAppApi.planChange(app.app_id, next)));
  };
  const apply = (agreed: AgentAppPlan): void =>
    run(async () => {
      const result = await agentAppApi.applyPlan(app.app_id, agreed.plan_id);
      setPlan(null);
      setBackups(null);
      setDone(`${DONE_LABELS[agreed.action]} ${agreed.action === "remove" ? "" : result.restart_note}`.trim());
      onChanged(result.app);
    });

  const entry = app.entries.find((item) => item.instance === instance);
  const canWrite = app.writable_transports.includes(transport);
  const offered = app.problem ? [] : offeredChanges(entry, transport).filter((action) => action === "remove" || canWrite);

  return (
    <div class="change stack">
      {plan === null && offered.length > 0 && (
        <div class="actions">
          {offered.map((action) => (
            <button
              key={action}
              type="button"
              class={`button${action === "remove" ? "" : " button--primary"}`}
              disabled={isBusy}
              onClick={() => preview(action === "remove" ? { action, instance } : { action, instance, transport })}
            >
              {isBusy && change?.action === action ? "Đang xem…" : CONFIRM_LABELS[action]}
            </button>
          ))}
        </div>
      )}
      {!canWrite && <p class="muted small">Kiểu kết nối này phải tự làm theo hướng dẫn bên dưới.</p>}
      {plan !== null && (
        <div class="notice notice--info stack" role="alertdialog" aria-label={`Xem trước: ${CONFIRM_LABELS[plan.action]}`}>
          <p>{summaryOf(plan, app.name)}</p>
          {plan.action !== "remove" && transport === "http" && plan.instance !== null && <p class="small">Tệp này sẽ chứa mã bí mật để gọi Zano-relay; đừng gửi tệp cho ai.</p>}
          <DetailDisclosureScreen summary="Xem thay đổi" items={planItems(plan)} copyText={copyText}>
            Dấu … là phần được che: mã bí mật và giá trị của các mục khác.
          </DetailDisclosureScreen>
          <div class="actions">
            <button type="button" ref={confirmButton} class="button button--primary" disabled={isBusy} onClick={() => apply(plan)}>
              {isBusy ? "Đang ghi…" : `Đồng ý, ${CONFIRM_LABELS[plan.action].toLowerCase()}`}
            </button>
            <button type="button" class="button" disabled={isBusy} onClick={() => setPlan(null)}>
              Thôi
            </button>
          </div>
        </div>
      )}
      {error !== null && (
        <div class="notice notice--bad small stack" role="alert">
          <p>{error.message}</p>
          {error.canRetry && change !== null && (
            <button type="button" class="button" disabled={isBusy} onClick={() => preview(change)}>
              Xem lại thay đổi
            </button>
          )}
        </div>
      )}
      {done !== null && (
        <p class="notice notice--ok small" role="status">
          {done}
        </p>
      )}
      {app.write_method === "file_edit" && plan === null && (
        <button
          type="button"
          class="button button--link"
          aria-expanded={backups !== null}
          disabled={isBusy}
          onClick={() => (backups === null ? run(async () => setBackups(await agentAppApi.listBackups(app.app_id))) : setBackups(null))}
        >
          {backups === null ? "Xem bản sao lưu" : "Ẩn bản sao lưu"}
        </button>
      )}
      {plan === null && backups !== null && (
        <>
          {backups.length === 0 && <p class="muted small">Chưa có bản sao lưu nào. Trang tự giữ 5 bản gần nhất mỗi khi sửa tệp của {app.name}.</p>}
          {backups.length > 0 && (
            <ul class="entries" aria-label="Bản sao lưu">
              {backups.map((backup) => (
                <li key={backup.backup_id} class="entries__item entries__line">
                  <span>{DateTimeFormatService.formatAt(backup.created_at)}</span>
                  <button type="button" class="button" disabled={isBusy} onClick={() => preview({ action: "restore", backup_id: backup.backup_id })}>
                    Khôi phục
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
