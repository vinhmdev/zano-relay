import { useEffect, useRef, useState } from "preact/hooks";
import { DateTimeFormatService } from "../../../../shared/format/date_time_format_service.ts";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { DetailItem } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import { ListenerBuildNoticeScreen, type ListenerApi, type ListenerStatus } from "../../../sync/listener/index.ts";
import type { PingTarget, PingTargetApi, PingTargetList, UpcomingPingKind } from "../models/ping_target_model.ts";
import { EVENT_LABELS, KIND_LABELS, PingTargetFormScreen, type PingTargetDraft } from "./ping_target_form_screen.tsx";

export interface PingTargetScreenProps {
  instance: string;
  pingTargetApi: PingTargetApi;
  /** says whether the running listener follows the changes made here */
  listenerApi: ListenerApi;
  /** how often the listener's build is read again (default 5 s, as its card on Tổng quan) */
  pollIntervalMs?: number;
}

const UPCOMING_LABELS: Record<UpcomingPingKind, { title: string; line: string }> = {
  claude_code_channel: { title: "Kênh Claude Code", line: "Đẩy tin mới vào một phiên Claude Code đang mở (sau này)." },
  api_key_runner: { title: "Tự chạy agent bằng API key", line: "Zano-relay tự chạy agent bằng API key riêng (sau này)." },
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

/** A label inside a sentence: only its first letter changes, so "Zalo" keeps its capital. */
const lowerFirst = (label: string): string => label.charAt(0).toLowerCase() + label.slice(1);

/** When a change made here counts; null = not known yet, or the notice below says it. */
function effectLine(listener: ListenerStatus | null): string | null {
  if (listener === null) return null;
  if (listener.running_build === "current" || listener.running_build === "newer") return "Thay đổi có hiệu lực ngay, không cần khởi động lại.";
  return listener.running_build === null ? "Nghe tin nền đang không chạy: báo tin chỉ được gửi khi nó chạy lại." : null;
}

/** A question the card asks before it acts. */
type Question = "test" | "delete";

interface TargetCardProps {
  target: PingTarget;
  isBusy: boolean;
  error: string | null;
  onToggle: () => void;
  onTest: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

function TargetCard({ target, isBusy, error, onToggle, onTest, onEdit, onDelete }: TargetCardProps) {
  const [question, setQuestion] = useState<Question | null>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const lastTest = target.last_test;
  const httpStatus = lastTest?.http_status ?? null;
  // the masked URL and the HTTP status are technical: behind Chi tiết (owner rule 12/12/2026)
  const items: DetailItem[] = [
    { label: "Địa chỉ nhận (đã che phần bí mật)", value: target.url_masked, canCopy: false },
    ...(httpStatus !== null ? [{ label: "Mã trả lời lần thử gần nhất (HTTP)", value: String(httpStatus), canCopy: false }] : []),
    { label: "Mã nơi nhận", value: target.target_id },
  ];
  useEffect(() => {
    if (question !== null) confirmButton.current?.focus();
  }, [question]);
  const answer = (act: () => void): void => {
    setQuestion(null);
    act();
  };

  return (
    <article class="card" data-testid={`ping-target-${target.target_id}`}>
      <header class="app-card__head">
        <h3 class="card__title wrap">{target.label}</h3>
        <button type="button" role="switch" class="switch" aria-checked={target.is_enabled} aria-label={`Báo tin tới ${target.label}`} disabled={isBusy} onClick={onToggle}>
          <span class="switch__knob" aria-hidden="true" />
        </button>
      </header>
      <p class="small">
        <span class={`pill pill--${target.is_enabled ? "ok" : "neutral"}`}>{target.is_enabled ? "Đang bật" : "Đang tắt"}</span>{" "}
        <span class="pill pill--info">{KIND_LABELS[target.kind]}</span>
      </p>
      <p class="small">Báo khi: {target.events.map((event) => lowerFirst(EVENT_LABELS[event])).join(", ")}</p>
      <p class="small">
        Đang chờ gửi: {target.pending_delivery_count} ·{" "}
        <span class={target.failed_delivery_count > 0 ? "text-bad" : ""}>Không gửi được (30 ngày qua): {target.failed_delivery_count}</span>
      </p>
      <p class="small wrap">
        Lần thử gần nhất:{" "}
        {lastTest === null
          ? "chưa thử"
          : `${DateTimeFormatService.formatAt(lastTest.tested_at)} · ${lastTest.is_ok ? "được" : "lỗi"}${lastTest.error ? ` · ${lastTest.error}` : ""}`}
      </p>
      {question === "test" && (
        <div class="notice notice--warn stack" role="alertdialog" aria-label="Gửi thử">
          <p>
            {target.kind === "orca" ? (
              <>
                <strong>Gửi thử tới Orca sẽ chạy bot thật một lần.</strong> Tin thử ghi rõ không có tin nhắn Zalo nào.
              </>
            ) : (
              <>Trang gửi ngay một tin thử. Nếu nơi nhận này chạy bot hay quy trình nào, nó sẽ chạy thật một lần.</>
            )}
          </p>
          <div class="actions">
            <button type="button" ref={confirmButton} class="button button--primary" onClick={() => answer(onTest)}>
              {target.kind === "orca" ? "Gửi thử và chạy bot" : "Gửi thử ngay"}
            </button>
            <button type="button" class="button" onClick={() => setQuestion(null)}>
              Thôi
            </button>
          </div>
        </div>
      )}
      {question === "delete" && (
        <div class="notice notice--warn stack" role="alertdialog" aria-label="Xoá nơi nhận">
          <p>Xoá nơi nhận này? Các báo tin đang chờ gửi tới đó bị huỷ. Muốn dùng lại thì phải dán lại địa chỉ.</p>
          <div class="actions">
            <button type="button" ref={confirmButton} class="button button--danger" onClick={() => answer(onDelete)}>
              Xoá nơi nhận
            </button>
            <button type="button" class="button" onClick={() => setQuestion(null)}>
              Thôi
            </button>
          </div>
        </div>
      )}
      {error !== null && (
        <p class="notice notice--bad small" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button type="button" class="button button--small" disabled={isBusy} onClick={() => setQuestion("test")}>
          {isBusy ? "Đang chạy…" : "Gửi thử"}
        </button>
        <button type="button" class="button button--small" disabled={isBusy} onClick={onEdit}>
          Sửa
        </button>
        <button type="button" class="button button--small" disabled={isBusy} onClick={() => setQuestion("delete")}>
          Xoá
        </button>
      </div>
      <DetailDisclosureScreen summary="Chi tiết nơi nhận" items={items} />
    </article>
  );
}

/**
 * Báo tin (ADR-0007 §10): the instance's webhook targets. Add, edit, turn on or off, delete and test. A running listener
 * of the page's build picks every change up by itself; an older one may not, and then the page says so instead. A URL
 * goes in and never comes back.
 */
export function PingTargetScreen({ instance, pingTargetApi, listenerApi, pollIntervalMs = 5_000 }: PingTargetScreenProps) {
  const [listener, setListener] = useState<ListenerStatus | null>(null);
  const [isRestarting, setIsRestarting] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);
  const [list, setList] = useState<PingTargetList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadCount, setReloadCount] = useState(0);
  /** the form open now: a new target, an existing one, or none */
  const [form, setForm] = useState<{ target: PingTarget | null } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [cardError, setCardError] = useState<{ targetId: string; text: string } | null>(null);

  useEffect(() => {
    let isCancelled = false;
    pingTargetApi.listPingTargets(instance).then(
      (loaded) => {
        if (isCancelled) return;
        setList(loaded);
        setError(null);
      },
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [instance, pingTargetApi, reloadCount]);

  useEffect(() => {
    let isCancelled = false;
    const load = (): void => {
      listenerApi.getListenerStatus(instance).then(
        (loaded) => !isCancelled && setListener(loaded),
        // unknown again: promise nothing about when a change counts
        () => !isCancelled && setListener(null),
      );
    };
    load();
    const timer = setInterval(load, pollIntervalMs);
    return () => {
      isCancelled = true;
      clearInterval(timer);
    };
  }, [instance, listenerApi, pollIntervalMs]);

  const restartListener = (): void => {
    setIsRestarting(true);
    setRestartError(null);
    listenerApi
      .reinstallListener(instance)
      .then(setListener, (failure: unknown) => setRestartError(messageOf(failure)))
      .finally(() => setIsRestarting(false));
  };

  const reload = (): void => setReloadCount((count) => count + 1);
  const openForm = (target: PingTarget | null): void => {
    setFormError(null);
    setForm({ target });
  };

  const save = (draft: PingTargetDraft): void => {
    const target = form?.target ?? null;
    const { url, ...rest } = draft;
    setIsSaving(true);
    setFormError(null);
    const saved =
      target === null
        ? pingTargetApi.addPingTarget(instance, draft)
        : pingTargetApi.updatePingTarget(instance, target.target_id, { version: target.version, ...rest, ...(url === "" ? {} : { url }) });
    saved.then(
      () => {
        setIsSaving(false);
        setForm(null);
        reload();
      },
      (failure: unknown) => {
        setIsSaving(false);
        setFormError(messageOf(failure));
      },
    );
  };

  /** One action on one card; the list is read again either way, so a change made elsewhere shows up. */
  const run = (targetId: string, work: () => Promise<unknown>): void => {
    setBusyId(targetId);
    setCardError(null);
    work()
      .catch((failure: unknown) => setCardError({ targetId, text: messageOf(failure) }))
      .finally(() => {
        setBusyId(null);
        reload();
      });
  };

  return (
    <section class="subscreen">
      <h2 class="screen__title">Báo tin (webhook)</h2>
      <p class="muted small">
        Khi có tin Zalo mới hoặc mất đăng nhập, Zano-relay gọi các nơi nhận dưới đây, để bot hay quy trình ở đó tự chạy. Báo tin không chứa nội dung tin
        nhắn. {effectLine(listener)}
      </p>
      {listener !== null && (
        <ListenerBuildNoticeScreen status={listener} isRestarting={isRestarting} onRestart={restartListener}>
          Thay đổi ở đây có thể chưa có tác dụng: nơi nhận đã tắt hoặc xoá vẫn có thể được báo tin, nơi nhận mới thêm có thể chưa được báo.
        </ListenerBuildNoticeScreen>
      )}
      {restartError !== null && (
        <p class="notice notice--bad wrap" role="alert">
          {restartError}
        </p>
      )}
      {form === null && list !== null && (
        <div class="actions">
          <button type="button" class="button button--primary" onClick={() => openForm(null)}>
            Thêm nơi nhận
          </button>
        </div>
      )}
      {form !== null && (
        <PingTargetFormScreen
          key={form.target?.target_id ?? "new"}
          target={form.target}
          isSaving={isSaving}
          error={formError}
          onSubmit={save}
          onCancel={() => setForm(null)}
        />
      )}
      {error !== null && <p class="notice notice--bad wrap">{error}</p>}
      {list === null && error === null && <p class="muted">Đang tải…</p>}
      {list !== null && (
        <div class="grid">
          {list.items.length === 0 && <p class="muted">Tài khoản này chưa có nơi nhận tin báo.</p>}
          {list.items.map((target) => (
            <TargetCard
              key={target.target_id}
              target={target}
              isBusy={busyId === target.target_id}
              error={cardError?.targetId === target.target_id ? cardError.text : null}
              onToggle={() => run(target.target_id, () => pingTargetApi.updatePingTarget(instance, target.target_id, { version: target.version, is_enabled: !target.is_enabled }))}
              onTest={() => run(target.target_id, () => pingTargetApi.testPingTarget(instance, target.target_id))}
              onEdit={() => openForm(target)}
              onDelete={() => run(target.target_id, () => pingTargetApi.deletePingTarget(instance, target.target_id, target.version))}
            />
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
