/** An ApiClientAdapter wired to the contract fake, for screen tests. */
import { ApiClientAdapter } from "../../src/core/http/api_client_adapter.ts";
import { createConfigUiApiFake, createFakeFetch } from "./config_ui_api_fake.ts";
import type { ConfigUiApiFakeOptions } from "./config_ui_api_fake.ts";

export function createApiClientFixture(options: ConfigUiApiFakeOptions = {}) {
  const fake = createConfigUiApiFake(options);
  const { fetchFn, requests } = createFakeFetch(fake);
  let unreachableCount = 0;
  const apiClient = new ApiClientAdapter({
    onUnreachable: () => {
      unreachableCount += 1;
    },
    fetchFn,
  });
  return { fake, apiClient, requests, unreachableCount: () => unreachableCount };
}
