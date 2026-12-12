import { cleanup, fireEvent, render, screen, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DetailDisclosureScreen } from "../../../../src/shared/interface/detail_disclosure_screen.tsx";

const PATH = "/Users/an/Library/Application Support/Claude/claude_desktop_config.json";
const COMMAND = "npx github:vinhmdev/zano-relay config send on|off";

describe("DetailDisclosureScreen (owner rule 12/12/2026: long code and paths one click away)", () => {
  afterEach(() => cleanup());

  it("collapsed: closed at first, opens and closes with its button, and says so with aria-expanded/aria-controls", () => {
    render(
      <DetailDisclosureScreen items={[{ label: "File cấu hình", value: PATH }]}>
        Đổi trong file này.
      </DetailDisclosureScreen>,
    );
    const toggle = screen.getByRole("button", { name: "Chi tiết" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(panel?.hidden).toBe(true);
    expect(panel?.textContent).toContain(PATH);
    // hidden content is out of the accessibility tree: no copy button to tab to while closed
    expect(screen.queryByRole("button", { name: "Sao chép" })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(panel?.hidden).toBe(false);
    expect(within(panel as HTMLElement).getByText("Đổi trong file này.")).toBeTruthy();
    // the name is the visible words (WCAG 2.5.3); what is copied is its description
    expect(screen.getByRole("button", { name: "Sao chép", description: "File cấu hình" })).toBeTruthy();

    fireEvent.click(toggle);
    expect(panel?.hidden).toBe(true);
  });

  it("Escape closes it and puts focus back on its button", () => {
    render(<DetailDisclosureScreen items={[{ label: "Lệnh", value: COMMAND }]} />);
    const toggle = screen.getByRole("button", { name: "Chi tiết" });
    fireEvent.click(toggle);
    const copy = screen.getByRole("button", { name: "Sao chép", description: "Lệnh" });
    copy.focus();
    fireEvent.keyDown(copy, { key: "Escape" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
  });

  it("each item's Sao chép copies exactly its value and says Đã sao chép; a value marked canCopy: false has no button", async () => {
    const copyText = vi.fn((_text: string) => Promise.resolve());
    render(
      <DetailDisclosureScreen
        items={[
          { label: "File cấu hình", value: PATH, copyLabel: "Sao chép đường dẫn" },
          { label: "Khoá", value: "send.enabled", canCopy: false },
        ]}
        copyText={copyText}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Chi tiết" }));
    expect(screen.getAllByRole("button", { name: /^Sao chép/ })).toHaveLength(1);
    const copy = screen.getByRole("button", { name: "Sao chép đường dẫn", description: "File cấu hình" });
    fireEvent.click(copy);
    expect(await screen.findByRole("button", { name: "Đã sao chép", description: "File cấu hình" })).toBe(copy);
    expect(copyText.mock.calls).toEqual([[PATH]]);
    expect(screen.getByRole("status").textContent).toBe("Đã sao chép");
  });

  it("quickCopy: a primary Sao chép button beside the toggle copies without opening anything", async () => {
    const copyText = vi.fn((_text: string) => Promise.resolve());
    render(
      <DetailDisclosureScreen
        summary="Xem lệnh"
        quickCopy={{ value: COMMAND, label: "Sao chép lệnh" }}
        items={[{ label: "Lệnh", value: COMMAND, canCopy: false }]}
        copyText={copyText}
      />,
    );
    const quick = screen.getByRole("button", { name: "Sao chép lệnh" });
    expect(quick.className).toContain("button--primary");
    fireEvent.click(quick);
    await screen.findByRole("button", { name: "Đã sao chép" });
    expect(copyText.mock.calls).toEqual([[COMMAND]]);
    expect(screen.getByRole("button", { name: "Xem lệnh" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("a refused quick copy says so in words, and opens the panel so the text can be selected by hand", async () => {
    const copyText = vi.fn((_text: string) => Promise.reject(new Error("denied")));
    render(
      <DetailDisclosureScreen
        summary="Xem lệnh"
        quickCopy={{ value: COMMAND, label: "Sao chép lệnh" }}
        items={[{ label: "Lệnh", value: COMMAND, canCopy: false }]}
        copyText={copyText}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sao chép lệnh" }));
    expect((await screen.findByText(/Trình duyệt không cho sao chép/)).textContent).toContain("chọn chữ trong khung bên dưới rồi bấm Cmd+C");
    expect(screen.getByRole("button", { name: "Xem lệnh" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(COMMAND).closest("[hidden]")).toBeNull();
    expect(screen.getByRole("button", { name: "Sao chép lệnh" })).toBeTruthy();
  });

  it("info: a small (i) button named by its summary, built of phrasing elements only so it fits in a sentence", () => {
    render(
      <p>
        Nguyễn Văn An
        <DetailDisclosureScreen kind="info" summary="Mã tài khoản Zalo" items={[{ label: "Mã tài khoản Zalo", value: "4471829301234567890" }]} />
      </p>,
    );
    const info = screen.getByRole("button", { name: "Mã tài khoản Zalo" });
    expect(info.className).toContain("disclosure__info");
    const root = info.closest(".disclosure");
    expect(root?.tagName).toBe("SPAN");
    expect(root?.querySelectorAll("div, p, ul, pre")).toHaveLength(0);
    fireEvent.click(info);
    expect(screen.getByText("4471829301234567890").closest("[hidden]")).toBeNull();
  });
});
