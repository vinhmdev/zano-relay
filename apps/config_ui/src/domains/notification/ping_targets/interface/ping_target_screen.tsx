import { useEffect, useState } from "preact/hooks";
import { DateTimeFormatService } from "../../../../shared/format/date_time_format_service.ts";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { DetailItem } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { PingEvent, PingTarget, PingTargetApi, PingTargetList, UpcomingPingKind } from "../models/ping_target_model.ts";

export interface PingTargetScreenProps {
  instance: string;
  pingTargetApi: PingTargetApi;
}

const KIND_LABELS: Record<PingTarget["kind"], string> = {
  orca: "Orca",
  n8n: "n8n",
  custom: "URL khác",
};

const EVENT_LABELS: Record<PingEvent, string> = {
  "zalo.messages": "tin mới",
  "zalo.session_lost": "mất đăng nhập",
  "zalo.drafts_pending": "nháp đang chờ",
};

const UPCOMING_LABELS: Record<UpcomingPingKind, { title: string; line: string }> = {
  claude_code_channel: { title: "Kênh Claude Code", line: "Đẩy tin mới vào một phiên Claude Code đang mở (sau này)." },
  api_key_runner: { title: "Tự chạy agent bằng API key", line: "Zano-relay tự chạy agent bằng API key riêng (sau này)." },
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

function TargetCard({ target }: { target: PingTarget }) {
  const lastTest = target.last_test ?? null;
  const failed = target.failed_delivery_count ?? 0;
  const hasHttpStatus = lastTest !== null && lastTest.http_status !== null && lastTest.http_status !== undefined;
  // the masked URL and the HTTP status are technical: behind Chi tiết (owner rule 12/12/2026)
  const items: DetailItem[] = [
    { label: "Địa chỉ nhận (đã che phần bí mật)", value: target.url_masked, canCopy: false },
    ...(lastTest !== null && hasHttpStatus ? [{ label: "Mã trả lời lần thử gần nhất (HTTP)", value: String(lastTest.http_status), canCopy: false }] : []),
  ];
  return (
    <article class="card">
      <header class="app-card__head">
        <h3 class="card__title">{target.label}</h3>
        <span class={`pill pill--${target.is_enabled ? "ok" : "neutral"}`}>{target.is_enabled ? "Đang bật" : "Đang tắt"}</span>
      </header>
      <p class="small">
        <span class="pill pill--info">{KIND_LABELS[target.kind]}</span> <span class="muted">Báo khi có: {target.events.map((event) => EVENT_LABELS[event]).join(", ") || "—"}</span>
      </p>
      <p class="small">
        Đang chờ gửi: {target.pending_delivery_count ?? 0} · <span class={failed > 0 ? "text-bad" : ""}>Gửi lỗi: {failed}</span>
      </p>
      <p class="small">
        Lần thử gần nhất:{" "}
        {lastTest === null
          ? "chưa thử"
          : `${DateTimeFormatService.formatAt(lastTest.tested_at)} · ${lastTest.is_ok ? "được" : "lỗi"}${
              lastTest.error !== null && lastTest.error !== undefined ? ` · ${lastTest.error}` : ""
            }`}
      </p>
      <DetailDisclosureScreen summary="Chi tiết nơi nhận" items={items} />
    </article>
  );
}

/** Báo tin, read-only in phase A: each target with its masked URL (ADR-0007 §10). */
export function PingTargetScreen({ instance, pingTargetApi }: PingTargetScreenProps) {
  const [list, setList] = useState<PingTargetList | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isCancelled = false;
    pingTargetApi.listPingTargets(instance).then(
      (loaded) => !isCancelled && setList(loaded),
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [instance, pingTargetApi]);

  return (
    <section class="subscreen">
      <h2 class="screen__title">Báo tin (webhook)</h2>
      <p class="muted small">
        Nơi nhận báo tin khi có tin mới, mất đăng nhập hoặc nháp đang chờ. Địa chỉ nhận là bí mật nên trang chỉ hiện một phần. Thêm, sửa và thử gửi sẽ có
        ở bản sau.
      </p>
      {list === null ? (
        error === null ? <p class="muted">Đang tải…</p> : <p class="notice notice--bad">{error}</p>
      ) : (
        <div class="grid">
          {list.items.length === 0 && <p class="muted">Tài khoản này chưa có nơi nhận tin báo.</p>}
          {list.items.map((target) => (
            <TargetCard key={target.target_id} target={target} />
          ))}
          {list.upcoming_kinds.map((kind) => (
            <article key={kind} class="card card--disabled" aria-disabled="true">
              <h3 class="card__title">{UPCOMING_LABELS[kind].title}</h3>
              <p class="muted small">{UPCOMING_LABELS[kind].line}</p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
