import { cleanup, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { PingTargetApiAdapter } from "../../../../../../src/domains/notification/ping_targets/adapters/ping_target_api_adapter.ts";
import { PingTargetScreen } from "../../../../../../src/domains/notification/ping_targets/interface/ping_target_screen.tsx";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";

describe("PingTargetScreen (ADR-0007 §10, read-only)", () => {
  afterEach(() => cleanup());

  it("shows each target with its masked URL and the later kinds as disabled cards", async () => {
    const { apiClient } = createApiClientFixture();
    render(<PingTargetScreen instance="default" pingTargetApi={new PingTargetApiAdapter(apiClient)} />);
    expect(await screen.findByText("https://hooks.orca.example/…7f3c")).toBeTruthy();
    const lastTests = screen.getAllByText("Lần thử gần nhất:", { exact: false }).map((node) => node.textContent);
    expect(lastTests[0]).toContain("được (HTTP 202)");
    expect(lastTests[1]).toContain("lỗi · Hết 10 giây chờ");
    expect(screen.getByText("Kênh Claude Code").closest("[aria-disabled='true']")).not.toBeNull();
  });
});
