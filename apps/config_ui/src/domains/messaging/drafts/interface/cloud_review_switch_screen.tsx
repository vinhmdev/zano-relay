import { useEffect, useRef, useState } from "preact/hooks";
import { DateTimeFormatService } from "../../../../shared/format/date_time_format_service.ts";
import { CopyButtonScreen, type CopyText } from "../../../../shared/interface/copy_button_screen.tsx";
import { DetailDisclosureScreen, type DetailItem } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { CloudReviewSettings, DraftApi } from "../models/draft_model.ts";

/** How often the card asks again while it is on and not unlinked: the link line, a confirmation, someone else writing there (the daemon looks every 3 s). */
const LINK_POLL_MS = 5_000;

export interface CloudReviewSwitchScreenProps {
  instance: string;
  draftApi: DraftApi;
  /** Writes to the clipboard; defaults to navigator.clipboard. */
  copyText?: CopyText;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

/**
 * The switch "Duyệt nháp trong Cloud của tôi" (ADR-0007 §7.2), at the top of Nháp: saved as `cloud_review.enabled` in
 * the instance's config.yaml and read by the listener on its next round, so nothing restarts. On, the listener posts each
 * new draft to the owner's own "Cloud của tôi"; a reply "ok" to it sends the draft, "huỷ" discards it, anything else
 * does nothing (owner decision 2026-12-12). Turning it on asks once more on the card (never a browser dialog), because
 * a reply there then sends; turning it off is immediate. Until "Cloud của tôi" is linked the card shows the one line
 * to type there, and asks again every few seconds; once linked it names the thread the line was typed in and asks the
 * owner to confirm it is "Cloud của tôi" before anything is posted there (the line typed in a person's chat by mistake
 * would otherwise send that person the notices); then it names the thread and offers "Bỏ nối" (confirmed on the card),
 * and says so plainly when someone else wrote there, since Zano-relay then stops posting. Plain words first: the config
 * key, the file path and raw errors sit in a collapsed "Chi tiết" with a copy button (owner UI rule, 2026-12-12).
 */
export function CloudReviewSwitchScreen({ instance, draftApi, copyText }: CloudReviewSwitchScreenProps) {
  const [settings, setSettings] = useState<CloudReviewSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** a failed "Bỏ nối" or confirmation: what was tried, and the raw error (behind "Xem lỗi") */
  const [linkError, setLinkError] = useState<{ action: string; message: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const [isConfirmingUnlink, setIsConfirmingUnlink] = useState(false);
  const isMounted = useRef(true);
  const switchButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  useEffect(() => {
    isMounted.current = true;
    let isCancelled = false;
    setSettings(null);
    setError(null);
    setIsConfirming(false);
    draftApi.getCloudReview(instance).then(
      (loaded) => !isCancelled && setSettings(loaded),
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
      isMounted.current = false;
    };
  }, [instance, draftApi]);

  useEffect(() => {
    if (isConfirming) confirmButton.current?.focus();
    else if (wasConfirming.current) switchButton.current?.focus();
    wasConfirming.current = isConfirming;
  }, [isConfirming]);

  const save = (isEnabled: boolean): void => {
    setIsSaving(true);
    setSaveError(null);
    draftApi.setCloudReview(instance, isEnabled).then(
      (next) => {
        if (!isMounted.current) return;
        setIsSaving(false);
        setIsConfirming(false);
        setSettings(next);
      },
      (failure: unknown) => {
        if (!isMounted.current) return;
        setIsSaving(false);
        setIsConfirming(false);
        setSaveError(messageOf(failure));
      },
    );
  };

  /** "Bỏ nối" or the confirmation that the linked thread is "Cloud của tôi". */
  const changeLink = (call: () => Promise<CloudReviewSettings>, action: string): void => {
    setIsSaving(true);
    setSaveError(null);
    setLinkError(null);
    call().then(
      (next) => {
        if (!isMounted.current) return;
        setIsSaving(false);
        setIsConfirmingUnlink(false);
        setSettings(next);
      },
      (failure: unknown) => {
        if (!isMounted.current) return;
        setIsSaving(false);
        setIsConfirmingUnlink(false);
        setLinkError({ action, message: messageOf(failure) });
      },
    );
  };
  const unlink = (): void => changeLink(() => draftApi.unlinkCloud(instance), "bỏ nối");
  const confirmLink = (linkedAt: number): void => changeLink(() => draftApi.confirmCloudLink(instance, linkedAt), "xác nhận");

  const isOn = settings?.is_enabled === true;
  const problem = settings?.config_problem ?? null;
  const link = settings?.link ?? null;
  // also while off: a link shown on the card (to confirm, or someone else writing there) must stay current;
  // also while on without a code yet: wait for the daemon to open one
  const isWatchingLink = (link !== null && link.state !== "none") || (isOn && problem === null);
  const fileItems: DetailItem[] = settings === null ? [] : [{ label: "File cấu hình", value: settings.config_file, copyLabel: "Sao chép đường dẫn" }];
  const detailItems: DetailItem[] = [
    ...fileItems,
    { label: "Khoá trong file cấu hình", value: "cloud_review.enabled", copyLabel: "Sao chép khoá" },
    ...((link?.state === "linked" || link?.state === "foreign" || link?.state === "confirming") && link.linked_at !== null
      ? [{ label: "Đã nối \"Cloud của tôi\" lúc", value: DateTimeFormatService.formatAt(link.linked_at), isCode: false, canCopy: false }]
      : []),
  ];

  useEffect(() => {
    if (!isWatchingLink) return undefined;
    const timer = setInterval(() => {
      draftApi.getCloudReview(instance).then(
        (loaded) => isMounted.current && setSettings(loaded),
        () => undefined,
      );
    }, LINK_POLL_MS);
    return () => clearInterval(timer);
  }, [isWatchingLink, instance, draftApi]);
  const toggle = (): void => {
    if (settings === null || isSaving) return;
    if (isOn) save(false);
    else setIsConfirming(true);
  };

  return (
    <div class={`card send-switch${isOn ? " send-switch--on" : ""}`} data-testid="cloud-review-card">
      <div class="send-switch__head">
        <div class="send-switch__text">
          <h3 class="card__title" id="cloud-review-label">
            Duyệt nháp trong "Cloud của tôi"
          </h3>
          <p class="muted small">Tiến trình nghe tin gửi mỗi nháp mới vào "Cloud của tôi" trên Zalo; trả lời tin đó "ok" để gửi hoặc "huỷ" để bỏ.</p>
        </div>
        <div class="send-switch__control">
          <span class={`pill pill--${isOn ? "ok" : "neutral"}`} data-testid="cloud-review-state">
            {settings === null ? "…" : isOn ? "Đang bật" : "Đang tắt"}
          </span>
          <button
            type="button"
            role="switch"
            ref={switchButton}
            class="switch"
            aria-checked={isOn}
            aria-labelledby="cloud-review-label"
            disabled={settings === null || isSaving || problem !== null}
            onClick={toggle}
            data-testid="cloud-review-switch"
          >
            <span class="switch__knob" aria-hidden="true" />
          </button>
        </div>
      </div>

      {settings === null && error === null && <p class="muted">Đang tải…</p>}
      {settings !== null && problem === null && (
        <p class="small" data-testid="cloud-review-meaning">
          {isOn
            ? 'Trong Cloud, giữ tin nháp, chọn Trả lời rồi viết "ok" để gửi hoặc "huỷ" để bỏ. Câu khác không gửi gì. Muốn sửa nháp thì sửa ở trang này.'
            : "Nháp chỉ hiện ở trang này; không có tin nào gửi vào Cloud."}
        </p>
      )}

      {isConfirming && (
        <div class="notice notice--warn stack" role="alertdialog" aria-labelledby="cloud-review-confirm" data-testid="cloud-review-confirm">
          <p id="cloud-review-confirm">
            <strong>Bật duyệt nháp trong Cloud?</strong>{" "}
            {settings?.is_dry_run
              ? 'Đang bật chế độ chạy thử: anh có thể nối và xác nhận sẵn "Cloud của tôi", nhưng chưa có tin nào gửi vào Cloud hay gửi thật tới hội thoại cho tới khi tắt chạy thử.'
              : 'Từ giờ trả lời "ok" vào tin nháp trong "Cloud của tôi" sẽ gửi tin thật tới hội thoại đó, kể cả khi công tắc "Cho phép gửi tin qua Zalo" đang tắt. Tin vẫn tính vào giới hạn số tin.'}
          </p>
          <div class="actions">
            <button type="button" ref={confirmButton} class="button button--primary" disabled={isSaving} onClick={() => save(true)}>
              {isSaving ? "Đang bật…" : "Bật duyệt trong Cloud"}
            </button>
            <button type="button" class="button" disabled={isSaving} onClick={() => setIsConfirming(false)}>
              Huỷ
            </button>
          </div>
        </div>
      )}

      {settings !== null && isOn && problem === null && link?.state === "waiting" && link.line !== null && (
        <div class="notice notice--info stack" data-testid="cloud-review-link">
          <p>
            <strong>Bước cuối: nối "Cloud của tôi".</strong> Mở Zalo trên điện thoại, vào "Cloud của tôi" và gửi đúng dòng này:
          </p>
          <p>
            <strong class="mono" data-testid="cloud-review-link-line">{link.line}</strong>{" "}
            <CopyButtonScreen value={link.line} label="Sao chép dòng nối" copyText={copyText} testId="cloud-review-link-copy" />
          </p>
          <p class="small muted">Zano-relay nhận ra "Cloud của tôi" từ dòng này và không gửi tin nào trước khi nối xong. Trang tự cập nhật.</p>
        </div>
      )}
      {settings !== null && problem === null && link?.state === "confirming" && link.linked_at !== null && (
        <div class="notice notice--warn stack" data-testid="cloud-review-confirm-link">
          <p>
            <strong>Kiểm lại trước khi dùng.</strong> Dòng nối được gõ trong{" "}
            {link.thread_name === null ? "một hội thoại chưa rõ tên" : `hội thoại «${link.thread_name}»`}. Zano-relay chưa gửi gì
            vào đó cho tới khi anh xác nhận.
          </p>
          <p data-testid="cloud-review-confirm-link-check">
            Mở "Cloud của tôi" trên điện thoại: thấy dòng <strong class="mono">{link.line ?? "Zano …"}</strong> anh vừa gửi ở đó thì
            bấm Đúng. Không thấy (dòng đó nằm trong chat với một người) thì bấm Không phải.
          </p>
          <div class="actions">
            <button type="button" class="button button--primary" disabled={isSaving} onClick={() => link.linked_at !== null && confirmLink(link.linked_at)} data-testid="cloud-review-confirm-link-yes">
              {isSaving ? "Đang lưu…" : "Đúng, là Cloud của tôi"}
            </button>
            <button type="button" class="button" disabled={isSaving} onClick={unlink} data-testid="cloud-review-confirm-link-no">
              Không phải, bỏ nối
            </button>
          </div>
        </div>
      )}
      {settings !== null && problem === null && (link?.state === "linked" || link?.state === "foreign") && (
        <div class={`notice notice--${link.state === "foreign" ? "bad" : "info"} small stack`} data-testid="cloud-review-linked">
          {link.state === "foreign" ? (
            <p role="alert">
              Có người khác nhắn trong hội thoại đã nối{link.thread_name ? ` («${link.thread_name}»)` : ""}, nên đó có thể không phải "Cloud của
              tôi". Zano-relay ngừng gửi tin vào đó. Bấm Bỏ nối rồi nối lại trong "Cloud của tôi".
            </p>
          ) : (
            <p>
              {link.thread_name === null ? "Đã nối với một hội thoại chưa rõ tên." : `Đã nối với hội thoại «${link.thread_name}».`} Nếu đó không
              phải "Cloud của tôi", bấm Bỏ nối.
            </p>
          )}
          {isConfirmingUnlink ? (
            <div class="actions" role="group" aria-label="Xác nhận bỏ nối">
              <span>Bỏ nối thì tin nháp chờ tới khi nối lại.</span>
              <button type="button" class="button button--primary" disabled={isSaving} onClick={unlink} data-testid="cloud-review-unlink-confirm">
                {isSaving ? "Đang bỏ nối…" : "Bỏ nối"}
              </button>
              <button type="button" class="button" disabled={isSaving} onClick={() => setIsConfirmingUnlink(false)}>
                Thôi
              </button>
            </div>
          ) : (
            <div class="actions">
              <button type="button" class="button" onClick={() => setIsConfirmingUnlink(true)} data-testid="cloud-review-unlink">
                Bỏ nối
              </button>
            </div>
          )}
        </div>
      )}
      {settings !== null && isOn && problem === null && link?.state === "none" && (
        <p class="notice notice--warn small" data-testid="cloud-review-link">
          Chưa có mã nối "Cloud của tôi". Mã hiện ở đây khi phiên bản này có tài khoản Zalo đã đăng nhập và tiến trình nền đang chạy.
        </p>
      )}
      {settings !== null && isOn && settings.is_dry_run && (
        <div class="notice notice--warn small" data-testid="cloud-review-dry-run">
          <p>
            {link?.state === "linked"
              ? 'Đang bật chế độ chạy thử (mặc định khi mới cài): đã nối "Cloud của tôi", nhưng việc gửi nháp vào Cloud đang tạm dừng cho tới khi tắt chạy thử. Tạm thời duyệt nháp ở trang này.'
              : 'Đang bật chế độ chạy thử (mặc định khi mới cài): anh vẫn nối và xác nhận sẵn "Cloud của tôi" ở trên được, nhưng việc gửi nháp vào Cloud đang tạm dừng cho tới khi tắt chạy thử. Tạm thời duyệt nháp ở trang này.'}
          </p>
          <DetailDisclosureScreen summary="Cách tắt chạy thử" items={fileItems} copyText={copyText}>
            Trong file cấu hình, thêm hoặc đổi send.dry_run thành false (mục send), rồi khởi động lại tiến trình nghe tin nền.
          </DetailDisclosureScreen>
        </div>
      )}
      {problem !== null && (
        <div class="notice notice--bad small" data-testid="cloud-review-problem">
          <p role="alert">Không đọc được file cấu hình nên duyệt trong Cloud đang tắt và công tắc chưa đổi được.</p>
          <DetailDisclosureScreen summary="Xem lỗi" items={[{ label: "Lỗi", value: problem, isCode: false }, ...fileItems]} copyText={copyText} />
        </div>
      )}
      {error !== null && (
        <div class="notice notice--bad small" data-testid="cloud-review-load-error">
          <p role="alert">Chưa tải được trạng thái công tắc. Tải lại trang để thử lại.</p>
          <DetailDisclosureScreen summary="Xem lỗi" items={[{ label: "Lỗi", value: error, isCode: false }]} copyText={copyText} />
        </div>
      )}
      {linkError !== null && (
        <div class="notice notice--bad small" data-testid="cloud-review-link-error">
          <p role="alert">Chưa {linkError.action} được.</p>
          <DetailDisclosureScreen summary="Xem lỗi" items={[{ label: "Lỗi", value: linkError.message, isCode: false }]} copyText={copyText} />
        </div>
      )}
      {saveError !== null && (
        <div class="notice notice--bad small" data-testid="cloud-review-save-error">
          <p role="alert">Chưa lưu được công tắc: không ghi được file cấu hình.</p>
          <DetailDisclosureScreen summary="Xem lỗi" items={[{ label: "Lỗi", value: saveError, isCode: false }, ...fileItems]} copyText={copyText} />
        </div>
      )}

      {settings !== null && (
        <>
          <p class="muted small">Cần tiến trình nghe tin nền đang chạy. Đổi công tắc có hiệu lực sau vài giây, không cần khởi động lại.</p>
          <DetailDisclosureScreen summary="Chi tiết công tắc" items={detailItems} copyText={copyText} testId="cloud-review-details" />
        </>
      )}
    </div>
  );
}
