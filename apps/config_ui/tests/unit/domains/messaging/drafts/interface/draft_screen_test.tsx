import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DraftApiAdapter } from "../../../../../../src/domains/messaging/drafts/adapters/draft_api_adapter.ts";
import { DraftScreen } from "../../../../../../src/domains/messaging/drafts/interface/draft_screen.tsx";
import { MOCK_INSTANCE } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";

function setUp(instance: string = MOCK_INSTANCE.primary) {
  const fixture = createApiClientFixture();
  const onChanged = vi.fn();
  render(<DraftScreen instance={instance} draftApi={new DraftApiAdapter(fixture.apiClient)} onChanged={onChanged} />);
  return { ...fixture, onChanged };
}

/** the JSON bodies the page posted to a path ending in `suffix` */
function postsTo(requests: ReturnType<typeof setUp>["requests"], suffix: string): unknown[] {
  return requests.filter((request) => request.method === "POST" && request.url.endsWith(suffix)).map((request) => request.body);
}

describe("DraftScreen: Nháp (ADR-0007 §7.5, §12)", () => {
  afterEach(() => cleanup());

  it("lists the waiting drafts grouped by conversation, with the newer-message warning and no empty reason line", async () => {
    setUp();
    const first = await screen.findByTestId("draft-31");
    expect(first.textContent).toContain("Khoảng 7h anh về nhé.");
    // a send_message the mode held back has no reason: no "Lý do" line at all
    expect(first.textContent).not.toContain("Lý do của agent");
    expect(first.textContent).toContain("Agent: claude-code");
    expect(screen.getByRole("region", { name: "Trần Thị Bích" })).toBeTruthy();
    const group = screen.getByRole("region", { name: "Gia đình" });
    expect(within(group).getByText("Nhóm")).toBeTruthy();
    expect(within(group).getByText("2 tin mới sau nháp này")).toBeTruthy();
    expect(screen.queryByTestId("draft-30")).toBeNull();
  });

  it("Gửi sends the draft as written, with its version, then drops it from the list", async () => {
    const { requests, onChanged } = setUp();
    const card = await screen.findByTestId("draft-31");
    fireEvent.click(within(card).getByRole("button", { name: "Gửi" }));
    expect((await screen.findByRole("status")).textContent).toBe("Đã gửi tới Trần Thị Bích.");
    expect(postsTo(requests, "/drafts/31/send")).toEqual([{ version: 1, text: "Khoảng 7h anh về nhé.", confirm_stale: false }]);
    await waitFor(() => expect(screen.queryByTestId("draft-31")).toBeNull());
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("Sửa rồi gửi sends the owner's text; the closed view shows what the agent wrote next to what was sent", async () => {
    const { requests } = setUp();
    const card = await screen.findByTestId("draft-31");
    fireEvent.click(within(card).getByRole("button", { name: "Sửa rồi gửi" }));
    fireEvent.input(within(card).getByRole("textbox"), { target: { value: "Khoảng 7h30 anh về." } });
    fireEvent.click(within(card).getByRole("button", { name: "Gửi bản đã sửa" }));
    await screen.findByText("Đã gửi tới Trần Thị Bích.");
    expect(postsTo(requests, "/drafts/31/send")).toEqual([{ version: 1, text: "Khoảng 7h30 anh về.", confirm_stale: false }]);

    fireEvent.click(screen.getByRole("tab", { name: "Đã xử lý" }));
    const sent = await screen.findByTestId("draft-31");
    expect(sent.textContent).toContain("Đã gửi, chủ tài khoản đã sửa");
    expect(sent.textContent).toContain("Agent viếtKhoảng 7h anh về nhé.");
    expect(sent.textContent).toContain("Đã gửiKhoảng 7h30 anh về.");
  });

  it("a draft with newer messages asks on the card first; Thôi sends nothing, Vẫn gửi sends with confirm_stale", async () => {
    const { requests } = setUp();
    const card = await screen.findByTestId("draft-32");
    fireEvent.click(within(card).getByRole("button", { name: "Gửi" }));
    const ask = within(card).getByRole("group", { name: "Xác nhận gửi nháp cũ" });
    expect(ask.textContent).toContain("Có 2 tin mới trong hội thoại");
    fireEvent.click(within(ask).getByRole("button", { name: "Thôi" }));
    expect(postsTo(requests, "/drafts/32/send")).toEqual([]);

    fireEvent.click(within(card).getByRole("button", { name: "Gửi" }));
    fireEvent.click(within(card).getByRole("button", { name: "Vẫn gửi" }));
    await screen.findByText("Đã gửi tới Gia đình.");
    expect(postsTo(requests, "/drafts/32/send")).toEqual([{ version: 1, text: "Dạ con về trước 8h ạ.", confirm_stale: true }]);
  });

  it("Bỏ asks on the card, then discards with the owner's optional reason", async () => {
    const { requests } = setUp();
    const card = await screen.findByTestId("draft-31");
    fireEvent.click(within(card).getByRole("button", { name: "Bỏ" }));
    const ask = within(card).getByRole("group", { name: "Xác nhận bỏ nháp" });
    fireEvent.click(within(ask).getByRole("button", { name: "Giữ lại" }));
    expect(postsTo(requests, "/drafts/31/discard")).toEqual([]);

    fireEvent.click(within(card).getByRole("button", { name: "Bỏ" }));
    fireEvent.input(within(card).getByRole("textbox"), { target: { value: "Đã gọi điện rồi" } });
    fireEvent.click(within(card).getByRole("button", { name: "Bỏ nháp" }));
    await screen.findByText("Đã bỏ nháp cho Trần Thị Bích.");
    expect(postsTo(requests, "/drafts/31/discard")).toEqual([{ version: 1, reason: "Đã gọi điện rồi" }]);

    fireEvent.click(screen.getByRole("tab", { name: "Đã xử lý" }));
    const closed = await screen.findByTestId("draft-31");
    expect(closed.textContent).toContain("Chủ tài khoản đã bỏ");
    expect(closed.textContent).toContain("Lý do bỏ: Đã gọi điện rồi");
  });

  it("a draft changed elsewhere (version_conflict) says so and reloads instead of sending an old version", async () => {
    const { fake, requests } = setUp();
    const card = await screen.findByTestId("draft-31");
    // another tab discarded the draft after this page loaded it
    const edited = fake.handle({ method: "POST", url: "/api/v1/instances/default/drafts/31/discard", contentType: "application/json", body: { version: 1 } });
    expect(edited.status).toBe(200);
    fireEvent.click(within(card).getByRole("button", { name: "Gửi" }));
    expect((await screen.findByRole("status")).textContent).toContain("Nháp đã đổi hoặc đã xử lý ở nơi khác");
    await waitFor(() => expect(screen.queryByTestId("draft-31")).toBeNull());
    expect(requests.filter((request) => request.url.endsWith("/drafts?view=open"))).toHaveLength(2);
  });

  it("Xem tin nhắn quanh nháp loads the messages around it on demand", async () => {
    setUp();
    const card = await screen.findByTestId("draft-31");
    fireEvent.click(within(card).getByRole("button", { name: "Xem tin nhắn quanh nháp" }));
    const list = await within(card).findByRole("list", { name: "Tin nhắn quanh nháp" });
    expect(list.textContent).toContain("Tối nay mấy giờ về?");
  });

  it("each draft says where its Cloud notice stands in plain words; the Cloud switch sits above the list", async () => {
    setUp();
    expect((await screen.findByTestId("draft-32-cloud")).textContent).toBe("Đã gửi vào Cloud, mã M3X");
    expect(screen.getByTestId("draft-33-cloud").textContent).toBe("Chưa gửi được vào Cloud");
    expect(screen.getByTestId("draft-33-cloud").getAttribute("title")).toContain("thử lại sau 10 phút");
    expect(screen.queryByTestId("draft-31-cloud")).toBeNull();
    // a draft whose notice did not go out is still sent or discarded here as usual
    expect((within(screen.getByTestId("draft-33")).getByRole("button", { name: "Gửi" }) as HTMLButtonElement).disabled).toBe(false);
    expect(await screen.findByRole("switch", { name: 'Duyệt nháp trong "Cloud của tôi"' })).toBeTruthy();
  });

  it("the closed view tells how each draft ended; an instance with none says so", async () => {
    setUp();
    await screen.findByTestId("draft-31");
    fireEvent.click(screen.getByRole("tab", { name: "Đã xử lý" }));
    expect((await screen.findByTestId("draft-30")).textContent).toContain("Đã gửi, chủ tài khoản đã sửa");
    const discarded = screen.getByTestId("draft-29");
    expect(discarded.textContent).toContain("Chủ tài khoản đã bỏ trong Cloud");
    expect(discarded.textContent).not.toContain("Lý do bỏ");
    expect(screen.getByTestId("draft-28").textContent).toContain("Đã gửi nguyên văn (duyệt trong Cloud)");

    cleanup();
    setUp(MOCK_INSTANCE.work);
    expect(await screen.findByText("Không có nháp nào đang chờ.")).toBeTruthy();
  });

  it("Nhật ký gửi is a third view; a draft opened from it shows how it ended, and one can go back", async () => {
    const fixture = createApiClientFixture();
    render(
      <DraftScreen
        instance={MOCK_INSTANCE.primary}
        draftApi={new DraftApiAdapter(fixture.apiClient)}
        renderSendLog={(onOpenDraft) => <button type="button" onClick={() => onOpenDraft(30)}>log row</button>}
      />,
    );
    await screen.findByTestId("draft-31");
    fireEvent.click(screen.getByRole("tab", { name: "Nhật ký gửi" }));
    expect(screen.queryByTestId("draft-31")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "log row" }));
    expect((await screen.findByTestId("draft-30")).textContent).toContain("Đã gửi");
    fireEvent.click(screen.getByRole("button", { name: "Về nhật ký gửi" }));
    expect(screen.getByRole("button", { name: "log row" })).toBeTruthy();
  });

  it("a waiting draft opened from the log can still be sent there", async () => {
    const fixture = createApiClientFixture();
    render(
      <DraftScreen
        instance={MOCK_INSTANCE.primary}
        draftApi={new DraftApiAdapter(fixture.apiClient)}
        renderSendLog={(onOpenDraft) => <button type="button" onClick={() => onOpenDraft(31)}>log row</button>}
      />,
    );
    fireEvent.click(await screen.findByRole("tab", { name: "Nhật ký gửi" }));
    fireEvent.click(screen.getByRole("button", { name: "log row" }));
    fireEvent.click(within(await screen.findByTestId("draft-31")).getByRole("button", { name: "Gửi" }));
    expect((await screen.findByRole("status")).textContent).toBe("Đã gửi tới Trần Thị Bích.");
  });
});
