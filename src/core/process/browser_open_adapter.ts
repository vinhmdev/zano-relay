import { execFile } from "node:child_process";

/** Runs a program with an argument array (never a shell); resolves with its exit code (test seam). */
export type OpenRunner = (program: string, args: string[]) => Promise<number>;

const runProgram: OpenRunner = (program, args) => new Promise((resolve) => {
  execFile(program, args, { timeout: 10_000 }, (err) => {
    resolve(err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0);
  });
});

/**
 * Open a URL in the user's default browser: `open <url>` on macOS, `xdg-open <url>` elsewhere. The URL is one argument
 * (no shell), so nothing in it is interpreted. Resolves true when the opener exited 0; never throws.
 */
async function openUrl(url: string, run: OpenRunner = runProgram, platform: string = process.platform): Promise<boolean> {
  try {
    return (await run(platform === "darwin" ? "open" : "xdg-open", [url])) === 0;
  } catch {
    return false;
  }
}

/** Opening URLs in the user's browser. */
export const BrowserOpenAdapter = { openUrl } as const;
