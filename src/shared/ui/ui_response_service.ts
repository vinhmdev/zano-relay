import type { z } from "zod";
import type { UiErrorCode, UiResponse } from "./ui_route_model.ts";

/** An API error: HTTP status, a stable code and a Vietnamese message for the owner (never a secret). */
export class UiHttpError extends Error {
  override name = "UiHttpError";
  readonly status: number;
  readonly code: UiErrorCode;

  constructor(status: number, code: UiErrorCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const json = (body: unknown, status = 200): UiResponse => ({ status, json: body });

/** The error body of the contract: `{ "error": { "code", "message" } }`. */
const errorBody = (code: UiErrorCode, message: string): { error: { code: UiErrorCode; message: string } } => ({ error: { code, message } });

/** Validate a JSON body against a strict schema; anything else is 422 invalid_request naming the fields. */
function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    const issues = r.error.issues.map((i) => `${i.path.join(".") || "(gốc)"}: ${i.message}`).join("; ");
    throw new UiHttpError(422, "invalid_request", `Yêu cầu không hợp lệ: ${issues}`);
  }
  return r.data;
}

/** A positive integer path parameter, else 404 (an id that cannot exist). */
function intParam(value: string | undefined, what: string): number {
  const n = Number(value);
  if (!value || !Number.isSafeInteger(n) || n <= 0) throw new UiHttpError(404, "not_found", `Không có ${what} ${value ?? ""}`.trim());
  return n;
}

/** Response helpers shared by every `*_http_handler.ts` and the UI server. */
export const UiResponseService = { json, errorBody, parseBody, intParam } as const;
