import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SendAttemptApiAdapter } from "../../../../../../src/domains/messaging/send_attempts/adapters/send_attempt_api_adapter.ts";
import { SendAttemptScreen } from "../../../../../../src/domains/messaging/send_attempts/interface/send_attempt_screen.tsx";
import { MOCK_INSTANCE } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";

function setUp(instance: string = MOCK_INSTANCE.primary) {
  const fixture = createApiClientFixture();
  const onOpenDraft = vi.fn();
  render(<SendAttemptScreen instance={instance} sendAttemptApi={new SendAttemptApiAdapter(fixture.apiClient)} onOpenDraft={onOpenDraft} />);
  return { ...fixture, onOpenDraft };
}

const rowIds = (): string[] => screen.getAllByTestId(/^attempt-/).map((row) => row.getAttribute("data-testid") ?? "");

describe("SendAttemptScreen: Nhật ký gửi (ADR-0007 §12 item 6)", () => {
  afterEach(() => cleanup());

  it("lists every attempt newest first and says who asked, what and how it ended in plain words", async () => {
    setUp();
    const notice = await screen.findByTestId("attempt-108");
    expect(rowIds().slice(0, 3)).toEqual(["attempt-108", "attempt-107", "attempt-106"]);
    expect(notice.textContent).toContain("Zano-relay tự gửi thông báo");
    const refused = screen.getByTestId("attempt-107");
    expect(refused.textContent).toContain("Không gửi");
    expect(refused.textContent).toContain("Agent");
    expect(refused.textContent).toContain("Lý do: hội thoại này đang Chặn");
    expect(screen.getByTestId("attempt-106").textContent).toContain("Chủ tài khoản, trên trang này");
    expect(screen.getByTestId("attempt-105").textContent).toContain("Chủ tài khoản, trong Cloud của tôi");
    expect(screen.getByTestId("attempt-104").textContent).toContain("Gửi ảnh");
    // a send whose process ended in the middle is not "Đang gửi" two hours later
    expect(screen.getByTestId("attempt-101").textContent).toContain("Chưa rõ kết quả");
    expect(document.body.textContent).not.toMatch(/owner_ui|owner_zalo|mcp|send_message|dry_run/);
  });

  it("keeps the message and the file path behind Chi tiết", async () => {
    setUp();
    const row = await screen.findByTestId("attempt-104");
    const path = within(row).getByText("/Users/u/Pictures/bao-gia.png");
    expect(path.closest("[hidden]")).not.toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Chi tiết" }));
    expect(path.closest("[hidden]")).toBeNull();
  });

  it("filters on the server by outcome and by one conversation, and Bỏ lọc shows everything again", async () => {
    const { requests } = setUp();
    await screen.findByTestId("attempt-108");
    fireEvent.change(screen.getByLabelText("Kết quả"), { target: { value: "failed" } });
    await waitFor(() => expect(rowIds()).toEqual(["attempt-104"]));
    expect(requests.at(-1)?.url).toContain("status=failed");
    fireEvent.click(screen.getByRole("button", { name: "Bỏ lọc" }));
    const row = await screen.findByTestId("attempt-105");
    fireEvent.click(within(row).getByRole("button", { name: "Chỉ xem hội thoại này" }));
    await waitFor(() => expect(rowIds()).toEqual(["attempt-105"]));
    expect(requests.at(-1)?.url).toContain("conversation_id=16");
    expect(screen.getByText(/Chỉ hội thoại “Anh Tuấn”/)).toBeTruthy();
  });

  it("Xem thêm adds the older page after the newer one", async () => {
    setUp();
    await screen.findByTestId("attempt-108");
    expect(rowIds()).toHaveLength(50);
    fireEvent.click(screen.getByRole("button", { name: "Xem thêm" }));
    await waitFor(() => expect(rowIds()).toHaveLength(68));
    expect(new Set(rowIds()).size).toBe(68);
    expect(screen.queryByRole("button", { name: "Xem thêm" })).toBeNull();
  });

  it("Xem nháp hands over the draft; an attempt without one has no such link", async () => {
    const { onOpenDraft } = setUp();
    fireEvent.click(within(await screen.findByTestId("attempt-106")).getByRole("button", { name: "Xem nháp" }));
    expect(onOpenDraft).toHaveBeenCalledWith(30);
    expect(within(screen.getByTestId("attempt-107")).queryByRole("button", { name: "Xem nháp" })).toBeNull();
  });

  it("an instance with no attempt says so", async () => {
    setUp(MOCK_INSTANCE.work);
    expect(await screen.findByText("Chưa có lần gửi nào.")).toBeTruthy();
  });
});
