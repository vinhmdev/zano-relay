/**
 * A LaunchAgent plist as text (pure: no I/O). What the daemon's autostart writes to ~/Library/LaunchAgents (ADR-0008);
 * the keys and their meaning match the Makefile's templates in docs/launchd/ (ADR-0003): RunAtLoad, KeepAlive with
 * SuccessfulExit false, ThrottleInterval 60, ProcessType Background, Umask 077 and one log file for both streams.
 */
export interface LaunchdPlistSpec {
  label: string;
  /** absolute program and its arguments: `<node> <cli.js> --instance <n> daemon --launchd` */
  programArguments: readonly string[];
  workingDirectory: string;
  /** EnvironmentVariables (PATH only in practice; never a secret) */
  environment: Readonly<Record<string, string>>;
  /** StandardOutPath and StandardErrorPath */
  logFile: string;
}

/** The five XML characters; every value in the plist goes through this. */
function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

const str = (value: string): string => `<string>${escapeXml(value)}</string>`;

/** The plist text (UTF-8 XML, Apple's DTD). */
function render(spec: LaunchdPlistSpec): string {
  const args = spec.programArguments.map((a) => `    ${str(a)}`).join("\n");
  const env = Object.entries(spec.environment).map(([k, v]) => `    <key>${escapeXml(k)}</key>\n    ${str(v)}`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Zano-relay: nghe tin nền, cài tự động sau khi đăng nhập trên trang cấu hình (ADR-0008). Không sửa tay. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  ${str(spec.label)}
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>WorkingDirectory</key>
  ${str(spec.workingDirectory)}
  <key>EnvironmentVariables</key>
  <dict>
${env}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>60</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  ${str(spec.logFile)}
  <key>StandardErrorPath</key>
  ${str(spec.logFile)}
</dict>
</plist>
`;
}

/** The `<string>` values of a plist's ProgramArguments array (plists this service wrote); null when it has none. */
function programArgumentsOf(xml: string): string[] | null {
  const m = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml);
  if (!m?.[1]) return null;
  const unescape = (v: string): string => v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  return [...m[1].matchAll(/<string>([\s\S]*?)<\/string>/g)].map((s) => unescape(s[1] ?? ""));
}

/** LaunchAgent plist text: render, and read back the program arguments. */
export const LaunchdPlistService = { render, programArgumentsOf } as const;
