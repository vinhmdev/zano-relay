import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { components } from "../../../../generated/config_ui_api.ts";
import type { PingTarget, PingTargetApi, PingTargetCreate, PingTargetList, PingTargetUpdate, PingTestResult } from "../models/ping_target_model.ts";

type Wire = components["schemas"];

/** The `/instances/{instance}/ping-targets` routes. */
export class PingTargetApiAdapter implements PingTargetApi {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  listPingTargets(instance: string): Promise<PingTargetList> {
    return this.apiClient.getJson<PingTargetList>(this.path(instance));
  }

  async addPingTarget(instance: string, target: PingTargetCreate): Promise<PingTarget> {
    const body: Omit<Wire["PingTargetCreate"], "is_enabled"> = target;
    return this.answered(await this.apiClient.sendJson<Wire["PingTarget"]>("POST", this.path(instance), body));
  }

  async updatePingTarget(instance: string, targetId: string, update: PingTargetUpdate): Promise<PingTarget> {
    const body: Wire["PingTargetUpdate"] = update;
    return this.answered(await this.apiClient.sendJson<Wire["PingTarget"]>("PUT", this.path(instance, targetId), body));
  }

  async deletePingTarget(instance: string, targetId: string, version: number): Promise<void> {
    await this.apiClient.sendJson("DELETE", `${this.path(instance, targetId)}?version=${version}`);
  }

  async testPingTarget(instance: string, targetId: string): Promise<PingTestResult> {
    return this.answered(await this.apiClient.sendJson<Wire["PingTestResult"]>("POST", `${this.path(instance, targetId)}/test`));
  }

  private path(instance: string, targetId?: string): string {
    const base = `/instances/${encodeURIComponent(instance)}/ping-targets`;
    return targetId === undefined ? base : `${base}/${encodeURIComponent(targetId)}`;
  }

  private answered<T>(body: T | null): T {
    if (body === null) throw new Error("Máy chủ trả lời trống.");
    return body;
  }
}
