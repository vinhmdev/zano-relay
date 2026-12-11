import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { components, paths } from "../../../../generated/config_ui_api.ts";
import type { DaemonRestartResult, LoginApi, LoginState, LogoutResult } from "../models/login_state_model.ts";

type LoginStateWire = components["schemas"]["LoginState"];
type DaemonRestartWire = paths["/instances/{instance}/daemon/restart"]["post"]["responses"]["202"]["content"]["application/json"];
type LogoutWire = components["schemas"]["LogoutResult"];
type StartLoginRequest = paths["/instances/{instance}/login"]["post"]["requestBody"]["content"]["application/json"];

const instancePath = (instance: string): string => `/instances/${encodeURIComponent(instance)}`;

/** GET/POST /instances/{instance}/login, GET …/login/qr, POST …/daemon/restart, POST …/logout. */
export class LoginApiAdapter implements LoginApi {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  async getLoginState(instance: string): Promise<LoginState> {
    const state: LoginStateWire = await this.apiClient.getJson<LoginStateWire>(`${instancePath(instance)}/login`);
    return state;
  }

  async startLogin(instance: string, isForced: boolean): Promise<LoginState> {
    const request: StartLoginRequest = { force: isForced };
    const state = await this.apiClient.sendJson<LoginStateWire>("POST", `${instancePath(instance)}/login`, request);
    return state ?? (await this.getLoginState(instance));
  }

  getQrDataUrl(instance: string): Promise<string> {
    return this.apiClient.getDataUrl(`${instancePath(instance)}/login/qr`);
  }

  async restartDaemon(instance: string): Promise<DaemonRestartResult> {
    const result: DaemonRestartWire | null = await this.apiClient.sendJson<DaemonRestartWire>("POST", `${instancePath(instance)}/daemon/restart`);
    return result ?? {};
  }

  async logout(instance: string): Promise<LogoutResult> {
    const result = await this.apiClient.sendJson<LogoutWire>("POST", `${instancePath(instance)}/logout`);
    if (result === null) throw new Error("Máy chủ không trả kết quả đăng xuất.");
    return result;
  }
}
