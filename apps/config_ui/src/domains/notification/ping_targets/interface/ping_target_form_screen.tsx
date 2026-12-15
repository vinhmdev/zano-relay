import { useState } from "preact/hooks";
import type { PingEvent, PingTarget, PingTargetCreate, PingTargetKind } from "../models/ping_target_model.ts";

/** What the owner filled in; an empty `url` while editing keeps the stored one. */
export type PingTargetDraft = PingTargetCreate;

export interface PingTargetFormScreenProps {
  /** null = a new target */
  target: PingTarget | null;
  isSaving: boolean;
  error: string | null;
  onSubmit: (draft: PingTargetDraft) => void;
  onCancel: () => void;
}

export const KIND_LABELS: Record<PingTargetKind, string> = { orca: "Orca", n8n: "n8n", custom: "Nơi khác" };

const KIND_HELP: Record<PingTargetKind, string> = {
  orca: "Trong Orca, mở automation, bấm Copy URL trên thẻ, rồi dán vào đây.",
  n8n: "Trong n8n, mở node Webhook (phương thức POST), chép Production URL, rồi dán vào đây.",
  custom: "Địa chỉ https:// nhận được yêu cầu POST. Địa chỉ http:// chỉ dùng được cho máy này.",
};

export const EVENT_LABELS: Record<PingEvent, string> = { "zalo.messages": "Có tin mới", "zalo.session_lost": "Mất đăng nhập Zalo" };
const EVENTS = Object.keys(EVENT_LABELS) as PingEvent[];
const KINDS = Object.keys(KIND_LABELS) as PingTargetKind[];

/** Add or edit one target. The stored URL is never shown, so changing it means pasting a new one (ADR-0007 §10). */
export function PingTargetFormScreen({ target, isSaving, error, onSubmit, onCancel }: PingTargetFormScreenProps) {
  const [kind, setKind] = useState<PingTargetKind>(target?.kind ?? "orca");
  const [label, setLabel] = useState(target?.label ?? "");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<PingEvent[]>(target?.events ?? EVENTS);
  const isReady = label.trim() !== "" && events.length > 0 && (target !== null || url.trim() !== "");

  return (
    <form
      class="card"
      aria-label={target === null ? "Thêm nơi nhận" : `Sửa nơi nhận ${target.label}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (isReady && !isSaving) onSubmit({ kind, label: label.trim(), url: url.trim(), events });
      }}
    >
      <h3 class="card__title">{target === null ? "Thêm nơi nhận" : "Sửa nơi nhận"}</h3>
      <label class="field">
        <span class="field__label">Nơi nhận</span>
        <select class="field__input" value={kind} onChange={(event) => setKind(event.currentTarget.value as PingTargetKind)}>
          {KINDS.map((item) => (
            <option key={item} value={item}>
              {KIND_LABELS[item]}
            </option>
          ))}
        </select>
      </label>
      <label class="field">
        <span class="field__label">Tên để nhận ra</span>
        <input class="field__input" type="text" maxLength={60} value={label} onInput={(event) => setLabel(event.currentTarget.value)} />
      </label>
      <label class="field">
        <span class="field__label">{target === null ? "Địa chỉ nhận" : "Địa chỉ nhận mới (để trống nếu giữ địa chỉ cũ)"}</span>
        <input
          class="field__input"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellcheck={false}
          maxLength={2048}
          value={url}
          onInput={(event) => setUrl(event.currentTarget.value)}
        />
      </label>
      <p class="muted small">{KIND_HELP[kind]} Ai có địa chỉ này đều gọi được nơi nhận, nên lưu xong trang chỉ hiện vài ký tự cuối.</p>
      <fieldset class="ping-form__events">
        <legend class="field__label">Báo khi</legend>
        {EVENTS.map((item) => (
          <label key={item} class="ping-form__event">
            <input
              type="checkbox"
              checked={events.includes(item)}
              onChange={(event) => setEvents(event.currentTarget.checked ? [...events, item] : events.filter((other) => other !== item))}
            />
            {EVENT_LABELS[item]}
          </label>
        ))}
      </fieldset>
      {error !== null && (
        <p class="notice notice--bad" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button type="submit" class="button button--primary" disabled={!isReady || isSaving}>
          {isSaving ? "Đang lưu…" : "Lưu"}
        </button>
        <button type="button" class="button" disabled={isSaving} onClick={onCancel}>
          Thôi
        </button>
      </div>
    </form>
  );
}
