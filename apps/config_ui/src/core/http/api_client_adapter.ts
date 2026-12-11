/** An /api/ call that did not succeed. `code` is the contract's stable error code when the server sent one. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

export interface ApiClientOptions {
  /** Called when the server cannot be reached at all (the `web` process stopped: Ctrl+C or Tắt trang). */
  onUnreachable?: () => void;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}

const NETWORK_ERROR_MESSAGE = "Không kết nối được tới trang cấu hình: có thể nó đã tắt (Ctrl+C hoặc Tắt trang). Mở lại bằng npx github:vinhmdev/zano-relay web (hoặc make web).";

function readErrorBody(body: unknown): { code: string | null; message: string | null } {
  if (typeof body !== "object" || body === null || !("error" in body)) return { code: null, message: null };
  const error = body.error;
  if (typeof error !== "object" || error === null) return { code: null, message: null };
  const { code, message } = error as { code?: unknown; message?: unknown };
  return {
    code: typeof code === "string" ? code : null,
    message: typeof message === "string" ? message : null,
  };
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

/**
 * The only place the page talks HTTP. No token (ADR-0007 §3 as amended): the browser sends the page's own Origin;
 * every write carries a JSON body and `Content-Type: application/json`, which the server requires. Maps the contract's
 * `{ error: { code, message } }` to ApiRequestError, and reports a server that cannot be reached.
 */
export class ApiClientAdapter {
  private readonly onUnreachable: () => void;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: ApiClientOptions = {}) {
    this.onUnreachable = options.onUnreachable ?? (() => undefined);
    this.baseUrl = options.baseUrl ?? "/api/v1";
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  }

  async getJson<T>(path: string): Promise<T> {
    const response = await this.request("GET", path, undefined);
    return (await response.json()) as T;
  }

  /** POST/PUT/DELETE with a JSON body (`{}` when none is given). Resolves to null when the server answers without a body. */
  async sendJson<T>(method: "POST" | "PUT" | "DELETE", path: string, body: unknown = {}): Promise<T | null> {
    const response = await this.request(method, path, body);
    const text = await response.text();
    return text === "" ? null : (JSON.parse(text) as T);
  }

  /**
   * A binary resource as a `data:` URL. The page's CSP allows `img-src 'self' data:`, and a `data:` URL works the same
   * in every browser the page supports.
   */
  async getDataUrl(path: string): Promise<string> {
    const response = await this.request("GET", path, undefined);
    const contentType = response.headers.get("content-type") ?? "application/octet-stream";
    const bytes = new Uint8Array(await response.arrayBuffer());
    return `data:${contentType.split(";")[0] ?? contentType};base64,${encodeBase64(bytes)}`;
  }

  private async request(method: string, path: string, body: unknown): Promise<Response> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (method !== "GET") headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
        credentials: "same-origin",
        cache: "no-store",
      });
    } catch {
      this.onUnreachable();
      throw new ApiRequestError(0, null, NETWORK_ERROR_MESSAGE);
    }
    if (response.ok) return response;
    const parsed: unknown = await response.json().catch(() => null);
    const { code, message } = readErrorBody(parsed);
    throw new ApiRequestError(response.status, code, message ?? `Máy chủ báo lỗi (HTTP ${response.status}).`);
  }
}
