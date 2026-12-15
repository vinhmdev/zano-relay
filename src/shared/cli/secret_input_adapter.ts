import readline from "node:readline";
import { Writable } from "node:stream";

/**
 * Read one secret line (a webhook URL) without putting it on a command line, where shell history and `ps` would show
 * it: typed at a prompt that does not echo it, or the first line of a pipe.
 */
function readSecret(prompt: string, input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stderr): Promise<string> {
  const isTerminal = input.isTTY;
  if (isTerminal) output.write(prompt);
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const lines = readline.createInterface({ input, output: silent, terminal: isTerminal });
  return new Promise((resolve) => {
    let answer = "";
    lines.once("line", (line) => {
      answer = line.trim();
      lines.close();
    });
    // Ctrl+C or Ctrl+D: closed with no answer
    lines.once("SIGINT", () => lines.close());
    lines.once("close", () => {
      if (isTerminal) output.write("\n");
      input.pause();
      resolve(answer);
    });
  });
}

export const SecretInputAdapter = { readSecret } as const;
