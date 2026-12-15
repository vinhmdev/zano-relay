import { z } from "zod";
import { InstanceConfig } from "../../../../shared/config/instance_config.ts";
import { UiHttpError, UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiErrorCode, UiRequest, UiResponse } from "../../../../shared/ui/ui_route_model.ts";
import { AGENT_APP_IDS, AgentAppError, type AgentAppDeps, type AgentAppProblem } from "../models/agent_app_model.ts";
import type { AgentAppPlan } from "../models/agent_app_plan_model.ts";
import { ChangeAgentAppUseCase } from "../usecases/change_agent_app_usecase.ts";
import { GetAgentAppSnippetUseCase } from "../usecases/get_agent_app_snippet_usecase.ts";
import { ListAgentAppsUseCase } from "../usecases/list_agent_apps_usecase.ts";

const { json, parseBody } = UiResponseService;

const instance = z.string().refine((name) => InstanceConfig.nameProblem(name) === null, "tên instance không hợp lệ");
const transport = z.enum(["stdio", "http"]);
const SnippetQuery = z.object({ instance, transport: transport.default("stdio"), bot: z.string().optional() });
/** Names only: no field carries a command, a path or file content (ADR-0007 §9.4). */
const PlanBody = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["add", "update"]), instance, transport: transport.default("stdio") }).strict(),
  z.object({ action: z.literal("remove"), instance }).strict(),
  z.object({ action: z.literal("restore"), backup_id: z.string().min(1) }).strict(),
]);

const HTTP_ERRORS: Record<AgentAppProblem, [number, UiErrorCode]> = {
  not_found: [404, "not_found"], instance_unavailable: [404, "instance_unavailable"], invalid: [422, "invalid_request"], refused: [409, "refused"],
  managed_elsewhere: [409, "managed_elsewhere"], entry_conflict: [409, "entry_conflict"], unparseable_file: [409, "unparseable_file"],
  path_outside_home: [409, "path_outside_home"], file_changed: [409, "file_changed"], plan_expired: [404, "plan_expired"],
};

function planJson(p: AgentAppPlan, app: { writeMethod: string; restartNote: string }): Record<string, unknown> {
  return {
    plan_id: p.id, action: p.action, instance: p.instance, entry_name: p.entryName, file_path: p.file, diff: p.diff, file_sha256: p.sha256, backup_path: p.backupPath,
    write_method: app.writeMethod, cli_command: p.cliCalls.length === 0 ? null : GetAgentAppSnippetUseCase.shellLine("claude", p.cliCalls), restart_note: app.restartNote, expires_at: p.expiresAt,
  };
}

/** The machine-level routes under /agent-apps (no instance is opened for them); null = no such route. */
export class AgentAppHttpHandler {
  private readonly deps: () => AgentAppDeps;
  private readonly changes: ChangeAgentAppUseCase;

  constructor(deps: () => AgentAppDeps, now: () => number) {
    this.deps = deps;
    this.changes = new ChangeAgentAppUseCase(deps, now);
  }

  async handle(method: string, route: string, req: UiRequest): Promise<UiResponse | null> {
    try {
      return await this.dispatch(method, route, req);
    } catch (err) {
      if (err instanceof AgentAppError) throw new UiHttpError(...HTTP_ERRORS[err.problem], err.message);
      throw err;
    }
  }

  private async dispatch(method: string, route: string, req: UiRequest): Promise<UiResponse | null> {
    if (method === "GET" && route === "/agent-apps") return json({ apps: ListAgentAppsUseCase.execute(this.deps()) });
    if (method === "GET" && route === "/agent-apps/orca/bots") return json(await ListAgentAppsUseCase.listOrcaBots(this.deps()));
    const [, appId = "", action = "", planId, verb] = /^\/agent-apps\/([a-z_]+)\/(snippet|backups|plans)(?:\/([0-9a-f-]{36})\/(apply))?$/.exec(route) ?? [];
    if (action === "") return null;
    if (!(AGENT_APP_IDS as readonly string[]).includes(appId)) throw new AgentAppError("not_found", `Không biết ứng dụng ${appId}`);
    if (action === "snippet" && method === "GET" && planId === undefined) return this.snippet(appId, req);
    if (action === "backups" && method === "GET" && planId === undefined) {
      return json({ items: this.changes.backups(appId).map((b) => ({ backup_id: b.id, path: b.path, created_at: b.createdAt })) });
    }
    if (action !== "plans" || method !== "POST") return null;
    if (planId === undefined) {
      const { backup_id: backupId, ...body } = { backup_id: undefined, ...parseBody(PlanBody, req.body) };
      const plan = this.changes.plan(appId, { ...body, backupId });
      return json(planJson(plan, this.changes.knownApp(appId)), 201);
    }
    if (verb !== "apply") return null;
    const done = await this.changes.apply(appId, planId);
    return json({ is_verified: done.isVerified, backup_path: done.backupPath, restart_note: done.app.restartNote, app: ListAgentAppsUseCase.describeOne(appId, this.deps()) });
  }

  /** GET only, token masked: the full http.token is never sent over HTTP; the terminal command prints it whole (ADR-0007 §9). */
  private snippet(appId: string, req: UiRequest): UiResponse {
    const q = parseBody(SnippetQuery, Object.fromEntries(req.query));
    const s = GetAgentAppSnippetUseCase.execute(appId, q.instance, q.transport, { reveal: false, ...(q.bot === undefined ? {} : { bot: q.bot }) }, this.deps());
    return json({
      format: s.format, text_masked: s.text, action: s.action, file_path: s.file_path, file_key: s.file_key, entry_name: s.entry_name,
      // stdio carries no secret, so the text is the whole snippet; http has the token masked
      is_complete: q.transport === "stdio", full_snippet_command: GetAgentAppSnippetUseCase.terminalCommand(appId, q.instance, q.transport),
    });
  }
}
