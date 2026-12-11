import { describe, expect, it } from "vitest";
import { ApiClientAdapter, ApiRequestError } from "../../../../src/core/http/api_client_adapter.ts";

describe("ApiClientAdapter: a server that cannot be reached", () => {
  it("reports it once and says how to open the page again with npx, never make", async () => {
    let unreachable = 0;
    const client = new ApiClientAdapter({
      onUnreachable: () => {
        unreachable += 1;
      },
      fetchFn: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const err: unknown = await client.getJson("/api/v1/instances").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    const { status, code, message } = err as ApiRequestError;
    expect(status).toBe(0);
    expect(code).toBeNull();
    expect(message).toBe("Không kết nối được tới trang cấu hình: có thể nó đã tắt (Ctrl+C hoặc Tắt trang). Mở lại bằng npx github:vinhmdev/zano-relay web.");
    expect(message).not.toMatch(/\bmake\b/);
    expect(unreachable).toBe(1);
  });
});
