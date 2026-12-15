import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DraftApiAdapter } from "../../../../../../src/domains/messaging/drafts/adapters/draft_api_adapter.ts";
import { CloudReviewSwitchScreen } from "../../../../../../src/domains/messaging/drafts/interface/cloud_review_switch_screen.tsx";
import type { CloudReviewSettings, DraftApi } from "../../../../../../src/domains/messaging/drafts/models/draft_model.ts";
import { ApiRequestError } from "../../../../../../src/core/http/api_client_adapter.ts";
import { MOCK_INSTANCE } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";

const NO_LINK: CloudReviewSettings["link"] = { state: "none", line: null, linked_at: null, thread_name: null };

function setUp(instance: string = MOCK_INSTANCE.primary) {
  const fixture = createApiClientFixture();
  render(<CloudReviewSwitchScreen instance={instance} draftApi={new DraftApiAdapter(fixture.apiClient)} />);
  return fixture;
}

const puts = (requests: ReturnType<typeof setUp>["requests"]): unknown[] =>
  requests.filter((request) => request.method === "PUT" && request.url.endsWith("/cloud-review")).map((request) => request.body);

/** a DraftApi whose Cloud review calls answer as given; the draft calls are not used by the switch */
function stubApi(
  settings: CloudReviewSettings, onSet?: () => Promise<CloudReviewSettings>, onUnlink?: () => Promise<CloudReviewSettings>,
  onConfirm?: () => Promise<CloudReviewSettings>,
): DraftApi {
  const unused = (): never => {
    throw new Error("not used");
  };
  return {
    listDrafts: unused, getDraft: unused, sendDraft: unused, discardDraft: unused,
    getCloudReview: async () => settings,
    setCloudReview: onSet ?? (async () => settings),
    unlinkCloud: onUnlink ?? (async () => settings),
    confirmCloudLink: onConfirm ?? (async () => settings),
  };
}

describe("CloudReviewSwitchScreen (ADR-0007 §7.2)", () => {
  afterEach(() => cleanup());

  it("is off by default, says drafts stay on this page, and where the switch is saved", async () => {
    setUp();
    expect((await screen.findByTestId("cloud-review-meaning")).textContent).toContain("Nháp chỉ hiện ở trang này");
    const toggle = screen.getByRole("switch", { name: 'Duyệt nháp trong "Cloud của tôi"' });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("cloud-review-state").textContent).toBe("Đang tắt");
    // owner UI rule: no key or path inline; both sit in the collapsed "Chi tiết" with a copy button
    const details = screen.getByTestId("cloud-review-details");
    expect(within(details).getByRole("button", { name: "Chi tiết công tắc" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("cloud-review-card").textContent?.replace(details.textContent ?? "", "")).not.toMatch(/config\.yaml|cloud_review/);
    expect(details.textContent).toContain("cloud_review.enabled");
    expect(details.textContent).toContain("~/.config/zano-relay/config.yaml");
  });

  it("Sao chép in Chi tiết copies the config file path", async () => {
    const copied: string[] = [];
    const fixture = createApiClientFixture();
    const copyText = async (text: string): Promise<void> => {
      copied.push(text);
    };
    render(<CloudReviewSwitchScreen instance={MOCK_INSTANCE.primary} draftApi={new DraftApiAdapter(fixture.apiClient)} copyText={copyText} />);
    await screen.findByTestId("cloud-review-details");
    fireEvent.click(within(screen.getByTestId("cloud-review-details")).getByRole("button", { name: "Chi tiết công tắc" }));
    fireEvent.click(screen.getByRole("button", { name: "Sao chép đường dẫn" }));
    expect(await screen.findByRole("button", { name: "Đã sao chép" })).toBeTruthy();
    expect(copied).toEqual(["~/.config/zano-relay/config.yaml"]);
  });

  it("turning on asks on the card first; Huỷ sends nothing; confirming sends PUT { is_enabled: true }; off is immediate", async () => {
    const { requests } = setUp();
    await screen.findByTestId("cloud-review-meaning");
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByTestId("cloud-review-confirm").textContent).toContain('kể cả khi công tắc "Cho phép gửi tin qua Zalo" đang tắt');
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Bật duyệt trong Cloud" }));
    fireEvent.click(screen.getByRole("button", { name: "Huỷ" }));
    expect(puts(requests)).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole("switch"));

    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Bật duyệt trong Cloud" }));
    expect((await screen.findByText("Đang bật")).getAttribute("data-testid")).toBe("cloud-review-state");
    const meaning = screen.getByTestId("cloud-review-meaning").textContent ?? "";
    expect(meaning).toContain('"ok" để gửi hoặc "huỷ" để bỏ');
    expect(meaning).toContain("Câu khác không gửi gì. Muốn sửa nháp thì sửa ở trang này.");
    expect(meaning).not.toMatch(/10 giây|thu hồi/);
    expect(puts(requests)).toEqual([{ is_enabled: true }]);

    fireEvent.click(screen.getByRole("switch"));
    await screen.findByText("Đang tắt");
    expect(screen.queryByTestId("cloud-review-confirm")).toBeNull();
    expect(puts(requests)).toEqual([{ is_enabled: true }, { is_enabled: false }]);
  });

  it("turned on before Cloud is linked: the one line to type there, with Sao chép, until the daemon has seen it", async () => {
    const copied: string[] = [];
    const fixture = createApiClientFixture();
    const copyText = async (text: string): Promise<void> => {
      copied.push(text);
    };
    render(<CloudReviewSwitchScreen instance={MOCK_INSTANCE.primary} draftApi={new DraftApiAdapter(fixture.apiClient)} copyText={copyText} />);
    await screen.findByTestId("cloud-review-meaning");
    expect(screen.queryByTestId("cloud-review-link")).toBeNull();
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Bật duyệt trong Cloud" }));
    const link = await screen.findByTestId("cloud-review-link");
    expect(link.textContent).toContain('vào "Cloud của tôi" và gửi đúng dòng này');
    expect(screen.getByTestId("cloud-review-link-line").textContent).toBe("Zano K7M4");
    fireEvent.click(within(link).getByRole("button", { name: "Sao chép dòng nối" }));
    expect(await within(link).findByRole("button", { name: "Đã sao chép" })).toBeTruthy();
    expect(copied).toEqual(["Zano K7M4"]);
  });

  it("once linked the card names the linked thread in plain words, with Bỏ nối; when it was linked sits in Chi tiết", async () => {
    const settings: CloudReviewSettings = {
      is_enabled: true, is_dry_run: false, config_file: "/x/config.yaml", config_problem: null,
      link: { state: "linked", line: null, linked_at: Date.UTC(2026, 11, 12, 2, 19), thread_name: "Cloud của tôi" },
    };
    render(<CloudReviewSwitchScreen instance="default" draftApi={stubApi(settings)} />);
    await screen.findByTestId("cloud-review-meaning");
    expect(screen.queryByTestId("cloud-review-link")).toBeNull();
    expect(screen.getByTestId("cloud-review-linked").textContent).toContain("Đã nối với hội thoại «Cloud của tôi»");
    expect(screen.getByRole("button", { name: "Bỏ nối" })).toBeTruthy();
    expect(screen.getByTestId("cloud-review-details").textContent).toContain('Đã nối "Cloud của tôi"');
  });

  it("someone else wrote in the linked thread: an alert says posting stopped; Bỏ nối asks on the card, then sends DELETE and shows the new line", async () => {
    const foreign: CloudReviewSettings = {
      is_enabled: true, is_dry_run: false, config_file: "/x/config.yaml", config_problem: null,
      link: { state: "foreign", line: null, linked_at: Date.UTC(2026, 11, 12, 2, 19), thread_name: "Nguyễn Văn Đạt" },
    };
    let unlinked = 0;
    const after: CloudReviewSettings = { ...foreign, link: { state: "waiting", line: "Zano P3RA", linked_at: null, thread_name: null } };
    render(<CloudReviewSwitchScreen instance="default" draftApi={stubApi(foreign, undefined, async () => {
      unlinked += 1;
      return after;
    })} />);
    const card = await screen.findByTestId("cloud-review-linked");
    expect(within(card).getByRole("alert").textContent).toContain("Có người khác nhắn trong hội thoại đã nối («Nguyễn Văn Đạt»)");
    expect(card.textContent).toContain("Zano-relay ngừng gửi tin vào đó");
    fireEvent.click(within(card).getByRole("button", { name: "Bỏ nối" }));
    expect(unlinked).toBe(0);
    fireEvent.click(within(card).getByRole("button", { name: "Thôi" }));
    fireEvent.click(within(card).getByRole("button", { name: "Bỏ nối" }));
    fireEvent.click(screen.getByTestId("cloud-review-unlink-confirm"));
    expect((await screen.findByTestId("cloud-review-link-line")).textContent).toBe("Zano P3RA");
    expect(unlinked).toBe(1);
    expect(screen.queryByTestId("cloud-review-linked")).toBeNull();
  });

  it("with the switch off the link still shows, with Bỏ nối; a thread with no known name is not named by its id; a failed Bỏ nối clears its error on retry", async () => {
    const off: CloudReviewSettings = {
      is_enabled: false, is_dry_run: false, config_file: "/x/config.yaml", config_problem: null,
      link: { state: "linked", line: null, linked_at: Date.UTC(2026, 11, 12, 2, 19), thread_name: null },
    };
    let calls = 0;
    render(<CloudReviewSwitchScreen instance="default" draftApi={stubApi(off, undefined, async () => {
      calls += 1;
      if (calls === 1) throw new Error("mạng lỗi");
      return { ...off, link: { state: "none", line: null, linked_at: null, thread_name: null } };
    })} />);
    const card = await screen.findByTestId("cloud-review-linked");
    expect(card.textContent).toContain("Đã nối với một hội thoại chưa rõ tên.");
    fireEvent.click(within(card).getByRole("button", { name: "Bỏ nối" }));
    fireEvent.click(screen.getByTestId("cloud-review-unlink-confirm"));
    expect(await screen.findByTestId("cloud-review-link-error")).toBeTruthy();
    fireEvent.click(within(screen.getByTestId("cloud-review-linked")).getByRole("button", { name: "Bỏ nối" }));
    fireEvent.click(screen.getByTestId("cloud-review-unlink-confirm"));
    await waitFor(() => expect(screen.queryByTestId("cloud-review-linked")).toBeNull());
    expect(screen.queryByTestId("cloud-review-link-error")).toBeNull();
    expect(calls).toBe(2);
  });

  it("linked from the owner's line: the card names the thread and nothing is used until he confirms it is Cloud; \"Không phải\" unlinks (QA round 3, blocker)", async () => {
    const base: CloudReviewSettings = { is_enabled: true, is_dry_run: false, config_file: "/x/config.yaml", config_problem: null, link: NO_LINK };
    const confirming: CloudReviewSettings = { ...base, link: { state: "confirming", line: "Zano K7M4", linked_at: Date.UTC(2026, 11, 12, 2, 19), thread_name: "Lê Khách" } };
    let confirmed = 0;
    let unlinked = 0;
    const { unmount } = render(<CloudReviewSwitchScreen instance="default" draftApi={stubApi(confirming, undefined, async () => {
      unlinked += 1;
      return { ...base, link: { state: "waiting", line: "Zano P3RA", linked_at: null, thread_name: null } };
    }, async () => {
      confirmed += 1;
      return { ...confirming, link: { ...confirming.link, state: "linked" } };
    })} />);
    const ask = await screen.findByTestId("cloud-review-confirm-link");
    expect(ask.textContent).toContain("Dòng nối được gõ trong hội thoại «Lê Khách». Zano-relay chưa gửi gì vào đó cho tới khi anh xác nhận.");
    // a check he can do whatever the name says (a chat with no stored name reads like Cloud's): find the line in Cloud
    expect(screen.getByTestId("cloud-review-confirm-link-check").textContent).toBe(
      'Mở "Cloud của tôi" trên điện thoại: thấy dòng Zano K7M4 anh vừa gửi ở đó thì bấm Đúng. Không thấy (dòng đó nằm trong chat với một người) thì bấm Không phải.',
    );
    expect(screen.queryByTestId("cloud-review-linked")).toBeNull();
    fireEvent.click(within(ask).getByRole("button", { name: "Không phải, bỏ nối" }));
    expect((await screen.findByTestId("cloud-review-link-line")).textContent).toBe("Zano P3RA");
    expect([unlinked, confirmed]).toEqual([1, 0]);
    unmount();
    render(<CloudReviewSwitchScreen instance="default" draftApi={stubApi(confirming, undefined, undefined, async () => {
      confirmed += 1;
      return { ...confirming, link: { ...confirming.link, state: "linked" } };
    })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Đúng, là Cloud của tôi" }));
    expect((await screen.findByTestId("cloud-review-linked")).textContent).toContain("Đã nối với hội thoại «Lê Khách»");
    expect(screen.queryByTestId("cloud-review-confirm-link")).toBeNull();
    expect(confirmed).toBe(1);
  });

  it("a failed load is named in plain words, with the raw error only behind Xem lỗi", async () => {
    const api = { ...stubApi({ is_enabled: false, is_dry_run: false, config_file: "/x/config.yaml", config_problem: null, link: NO_LINK }),
      getCloudReview: async () => { throw new Error("ECONNREFUSED 127.0.0.1:8765"); } };
    render(<CloudReviewSwitchScreen instance="default" draftApi={api} />);
    const box = await screen.findByTestId("cloud-review-load-error");
    expect(within(box).getByRole("alert").textContent).toBe("Chưa tải được trạng thái công tắc. Tải lại trang để thử lại.");
    expect(within(box).getByRole("button", { name: "Xem lỗi" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("the mock goes through the real adapter: the line links after two reads, POST …/link/confirm confirms, DELETE …/cloud-review/link unlinks", async () => {
    const fixture = setUp();
    await screen.findByTestId("cloud-review-meaning");
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Bật duyệt trong Cloud" }));
    await screen.findByTestId("cloud-review-link");
    // the mock links after two more reads, waiting for the owner's confirmation
    await fixture.apiClient.getJson(`/instances/${MOCK_INSTANCE.primary}/cloud-review`);
    await fixture.apiClient.getJson(`/instances/${MOCK_INSTANCE.primary}/cloud-review`);
    const adapter = new DraftApiAdapter(fixture.apiClient);
    const confirming = await adapter.getCloudReview(MOCK_INSTANCE.primary);
    expect(confirming.link.state).toBe("confirming");
    // a stale tab's confirmation (another link time) is refused
    await expect(adapter.confirmCloudLink(MOCK_INSTANCE.primary, 1)).rejects.toThrow();
    expect((await adapter.confirmCloudLink(MOCK_INSTANCE.primary, confirming.link.linked_at ?? 0)).link.state).toBe("linked");
    expect(fixture.requests.some((r) => r.method === "POST" && r.url.endsWith("/cloud-review/link/confirm"))).toBe(true);
    const settings = await adapter.unlinkCloud(MOCK_INSTANCE.primary);
    expect(settings.link).toEqual({ state: "waiting", line: "Zano P3RA", linked_at: null, thread_name: null });
    expect(fixture.requests.some((r) => r.method === "DELETE" && r.url.endsWith("/cloud-review/link"))).toBe(true);
  });

  it("on with the dry run says the Cloud review is paused, allows linking, and keeps send.dry_run instructions behind Chi tiết", async () => {
    setUp(MOCK_INSTANCE.work);
    await screen.findByTestId("cloud-review-meaning");
    expect(screen.queryByTestId("cloud-review-dry-run")).toBeNull();
    fireEvent.click(screen.getByRole("switch"));
    const confirm = screen.getByTestId("cloud-review-confirm");
    expect(confirm.textContent).toContain("Đang bật chế độ chạy thử");
    expect(confirm.textContent).toContain('nối và xác nhận sẵn "Cloud của tôi"');
    fireEvent.click(screen.getByRole("button", { name: "Bật duyệt trong Cloud" }));
    const dryRun = await screen.findByTestId("cloud-review-dry-run");
    expect(dryRun.textContent).toContain("mặc định khi mới cài");
    expect(dryRun.textContent).toContain('vẫn nối và xác nhận sẵn "Cloud của tôi" ở trên được');
    expect(dryRun.textContent).toContain("gửi nháp vào Cloud đang tạm dừng");
    const toggle = within(dryRun).getByRole("button", { name: "Cách tắt chạy thử" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("cloud-review-card").textContent?.replace(screen.getByTestId("cloud-review-details").textContent ?? "", "").replace(dryRun.querySelector(".disclosure__panel")?.textContent ?? "", "")).not.toMatch(/send\.dry_run|config\.yaml/);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(dryRun.querySelector(".disclosure__panel")?.textContent).toContain("send.dry_run thành false");
    expect(within(dryRun).getByRole("button", { name: "Sao chép đường dẫn" })).toBeTruthy();
  });

  it("polls every 5s while waiting and completes waiting -> confirming -> linked under both dry_run true and false", async () => {
    for (const isDryRun of [true, false]) {
      vi.useFakeTimers();
      try {
        const linkedAt = Date.UTC(2026, 11, 15, 8, 10);
        const waiting: CloudReviewSettings = {
          is_enabled: true, is_dry_run: isDryRun, config_file: "/x/config.yaml", config_problem: null,
          link: { state: "waiting", line: "Zano CY3C", linked_at: null, thread_name: null },
        };
        const confirming: CloudReviewSettings = {
          ...waiting,
          link: { state: "confirming", line: "Zano CY3C", linked_at: linkedAt, thread_name: null },
        };
        const linked: CloudReviewSettings = {
          ...waiting,
          link: { state: "linked", line: null, linked_at: linkedAt, thread_name: null },
        };
        let calls = 0;
        const getCloudReview = vi.fn(async () => {
          calls += 1;
          return calls === 1 ? waiting : confirming;
        });
        const confirmCloudLink = vi.fn(async () => linked);
        const api = { ...stubApi(waiting), getCloudReview, confirmCloudLink };
        render(<CloudReviewSwitchScreen instance="default" draftApi={api} />);
        await vi.waitFor(() => expect(screen.getByTestId("cloud-review-link-line").textContent).toBe("Zano CY3C"));
        if (isDryRun) expect(screen.getByTestId("cloud-review-dry-run").textContent).toContain("vẫn nối và xác nhận sẵn");
        else expect(screen.queryByTestId("cloud-review-dry-run")).toBeNull();

        await vi.advanceTimersByTimeAsync(5_000);
        await vi.waitFor(() => expect(screen.getByTestId("cloud-review-confirm-link")).toBeTruthy());
        expect(screen.getByTestId("cloud-review-confirm-link-check").textContent).toContain("Zano CY3C");
        expect(getCloudReview).toHaveBeenCalledTimes(2);

        fireEvent.click(screen.getByTestId("cloud-review-confirm-link-yes"));
        await vi.waitFor(() => expect(screen.getByTestId("cloud-review-linked")).toBeTruthy());
        expect(confirmCloudLink).toHaveBeenCalledWith("default", linkedAt);
        if (isDryRun) {
          expect(screen.getByTestId("cloud-review-dry-run").textContent).toContain('đã nối "Cloud của tôi", nhưng việc gửi nháp vào Cloud đang tạm dừng');
        } else {
          expect(screen.queryByTestId("cloud-review-dry-run")).toBeNull();
        }
        cleanup();
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it("an unreadable config.yaml disables the switch and says why", async () => {
    const settings = { is_enabled: false, is_dry_run: false, config_file: "/x/config.yaml", config_problem: "dòng 3: sai cú pháp YAML", link: NO_LINK };
    render(<CloudReviewSwitchScreen instance="default" draftApi={stubApi(settings)} />);
    const problem = await screen.findByTestId("cloud-review-problem");
    expect(within(problem).getByRole("alert").textContent).toBe("Không đọc được file cấu hình nên duyệt trong Cloud đang tắt và công tắc chưa đổi được.");
    // the raw error is one click away, behind "Xem lỗi"
    expect(within(problem).getByRole("button", { name: "Xem lỗi" }).getAttribute("aria-expanded")).toBe("false");
    expect(problem.textContent).toContain("dòng 3: sai cú pháp YAML");
    expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
  });

  it("a refused save is a plain alert, the raw error only in Chi tiết, and the switch keeps its state", async () => {
    const settings = { is_enabled: false, is_dry_run: false, config_file: "/x/config.yaml", config_problem: null, link: NO_LINK };
    const refuse = async (): Promise<CloudReviewSettings> => {
      throw new ApiRequestError(409, "refused", "EACCES: permission denied, open '/Users/x/.config/zano-relay/config.yaml.tmp'");
    };
    render(<CloudReviewSwitchScreen instance="default" draftApi={stubApi(settings, refuse)} />);
    await screen.findByTestId("cloud-review-meaning");
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Bật duyệt trong Cloud" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Chưa lưu được công tắc: không ghi được file cấu hình.");
    const saveError = screen.getByTestId("cloud-review-save-error");
    expect(within(saveError).getByRole("button", { name: "Xem lỗi" }).getAttribute("aria-expanded")).toBe("false");
    expect(saveError.textContent).toContain("EACCES: permission denied");
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  });
});
