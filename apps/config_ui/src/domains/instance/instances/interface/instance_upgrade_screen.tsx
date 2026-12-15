import { useEffect, useRef, useState } from "preact/hooks";
import type { InstanceApi, UpgradeResult } from "../models/instance_status_model.ts";

export interface InstanceUpgradeScreenProps {
  instance: string;
  instanceApi: Pick<InstanceApi, "upgradeInstance">;
  onUpgraded: (result: UpgradeResult) => void;
}

/**
 * Shown instead of every tab while the instance's data was made by an older build: opening the page changes nothing,
 * so the owner decides when the listener stops and the data is upgraded (ADR-0007, "Upgrade on request").
 */
export function InstanceUpgradeScreen({ instance, instanceApi, onUpgraded }: InstanceUpgradeScreenProps) {
  const [isUpgrading, setIsUpgrading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isMounted = useRef(true);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const upgrade = (): void => {
    setIsUpgrading(true);
    setError(null);
    instanceApi.upgradeInstance(instance).then(
      (result) => {
        if (!isMounted.current) return;
        setIsUpgrading(false);
        onUpgraded(result);
      },
      (failure: unknown) => {
        if (!isMounted.current) return;
        setIsUpgrading(false);
        setError(failure instanceof Error ? failure.message : "Chưa nâng cấp được.");
      },
    );
  };

  return (
    <section class="screen">
      <h2 class="screen__title">Cần nâng cấp dữ liệu</h2>
      <div class="card stack">
        <p>Dữ liệu này do một bản Zano-relay cũ tạo. Bấm Nâng cấp để dùng với bản đang mở.</p>
        <ul class="plain-list">
          <li>Nghe tin nền (nếu đang bật) dừng một lúc, rồi chạy lại bằng bản mới.</li>
          <li>Tin đã lưu, phiên đăng nhập và cài đặt giữ nguyên.</li>
          <li>Nâng cấp xong thì đừng mở lại dữ liệu này bằng bản cũ.</li>
        </ul>
        <p class="muted small">Chưa bấm thì chưa có gì thay đổi: nghe tin nền vẫn chạy như trước.</p>
        {error !== null && (
          <p class="notice notice--bad" role="alert">
            {error}
          </p>
        )}
        <div class="actions">
          <button type="button" class="button button--primary" disabled={isUpgrading} onClick={upgrade}>
            {isUpgrading ? "Đang nâng cấp…" : "Nâng cấp"}
          </button>
        </div>
      </div>
    </section>
  );
}
