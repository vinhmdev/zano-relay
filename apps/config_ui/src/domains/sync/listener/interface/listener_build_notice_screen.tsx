import type { ComponentChildren } from "preact";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { ListenerStatus } from "../models/listener_status_model.ts";

export interface ListenerBuildNoticeScreenProps {
  status: ListenerStatus;
  isRestarting: boolean;
  /** Bật lại */
  onRestart: () => void;
  /** what the older listener means for the screen that shows this */
  children: ComponentChildren;
}

function headline({ running_build: build, update_by: updateBy }: ListenerStatus): string {
  if (build === "older") return "Nghe tin nền còn chạy bản cũ hơn trang này.";
  if (updateBy === "stop_other") return "Việc nghe tin đang do một lệnh khác trên máy này giữ; trang không biết lệnh đó là bản nào.";
  return "Chưa rõ nghe tin nền đang chạy bản nào.";
}

const ADVICE: Record<NonNullable<ListenerStatus["update_by"]>, string> = {
  reinstall: "Bấm Bật lại để nghe tin nền chạy đúng bản của trang này.",
  login: "Đăng nhập lại ở mục Đăng nhập; ngay sau đó nghe tin nền chạy đúng bản của trang này.",
  make: "Nghe tin nền này được cài từ mã nguồn nên trang không tự thay. Chép lệnh dưới đây, chạy trong Terminal.",
  stop_other: "Dừng lệnh đó ở cửa sổ Terminal đang chạy nó, rồi chạy lại bằng bản mới.",
};

/**
 * The listener that runs now is an older build than the page, or nobody can tell (contract `running_build`): what that
 * means here, and how to change it. Nothing for a listener of the page's build, and nothing when none runs.
 */
export function ListenerBuildNoticeScreen({ status, isRestarting, onRestart, children }: ListenerBuildNoticeScreenProps) {
  if (status.running_build !== "older" && status.running_build !== "unknown") return null;
  return (
    <div class="notice notice--warn stack" role="status" data-testid="listener-build-notice">
      <p>
        <strong>{headline(status)}</strong> {children}
      </p>
      {status.update_by !== null && <p>{ADVICE[status.update_by]}</p>}
      {status.update_by === "reinstall" && (
        <div class="actions">
          <button type="button" class="button button--primary" disabled={isRestarting} onClick={onRestart}>
            {isRestarting ? "Đang bật…" : "Bật lại"}
          </button>
        </div>
      )}
      {status.update_command !== null && (
        <DetailDisclosureScreen
          quickCopy={{ value: status.update_command, label: "Sao chép lệnh" }}
          items={[{ label: "Lệnh trong Terminal", value: status.update_command }]}
        />
      )}
    </div>
  );
}
