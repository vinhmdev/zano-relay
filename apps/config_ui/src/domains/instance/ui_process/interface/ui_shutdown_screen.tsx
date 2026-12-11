import { useState } from "preact/hooks";
import type { UiProcess } from "../models/ui_process_model.ts";

export interface UiShutdownScreenProps {
  uiProcess: UiProcess;
  /** Called once the server has answered: the page then shows that the UI is off. */
  onStopped: () => void;
}

/** "Tắt trang": asks once, then stops the `zano-relay web` process (like Ctrl+C in its terminal). */
export function UiShutdownScreen({ uiProcess, onStopped }: UiShutdownScreenProps) {
  const [step, setStep] = useState<"idle" | "confirm" | "stopping">("idle");
  const [failure, setFailure] = useState<string | null>(null);
  const stop = (): void => {
    setStep("stopping");
    setFailure(null);
    uiProcess.shutdown().then(onStopped, (error: unknown) => {
      setStep("confirm");
      setFailure(error instanceof Error ? error.message : "Không tắt được.");
    });
  };
  if (step === "idle") {
    return (
      <button type="button" class="button" onClick={() => setStep("confirm")}>
        Tắt trang
      </button>
    );
  }
  return (
    <span class="shutdown" role="group" aria-label="Tắt trang cấu hình">
      <span class="small">Tắt trang cấu hình? Việc đang chạy ở đây (đăng nhập, đồng bộ) sẽ dừng.</span>{" "}
      <button type="button" class="button button--danger" disabled={step === "stopping"} onClick={stop}>
        {step === "stopping" ? "Đang tắt…" : "Tắt trang"}
      </button>{" "}
      <button type="button" class="button" disabled={step === "stopping"} onClick={() => setStep("idle")}>
        Huỷ
      </button>
      {failure !== null && <span class="small notice--bad"> {failure}</span>}
    </span>
  );
}
