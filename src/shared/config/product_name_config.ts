/** The product's machine name (ADR-0006): `zano-relay` (product name Zano-relay). */
export const MACHINE_NAME = "zano-relay";

/** The package spec npx fetches (GitHub, no npm registry); agent apps start the MCP server with `npx -y <spec> mcp`. */
export const NPX_PACKAGE = `github:vinhmdev/${MACHINE_NAME}`;

/** How the README runs the CLI (no clone, no install); the help usage line shows it. */
export const NPX_COMMAND = `npx ${NPX_PACKAGE}`;

/** The config page: where user-facing advice sends the owner to log in again (QR), before any terminal command. */
export const PAGE_COMMAND = `${NPX_COMMAND} web`;

const ENV_PREFIX = "ZANO_RELAY_";

/** Settings that can come from the environment; each is `ZANO_RELAY_<key>`. */
export type EnvKey = "CONFIG" | "DATA_DIR" | "MEDIA_DIR" | "HTTP_PORT" | "HTTP_TOKEN" | "DELAY_MS";

/** `$ZANO_RELAY_<key>`, the name the docs and messages use. */
function envName(key: EnvKey): string {
  return `${ENV_PREFIX}${key}`;
}

/** `$ZANO_RELAY_<key>`; empty counts as not set. */
function readEnv(env: NodeJS.ProcessEnv, key: EnvKey): string | undefined {
  return env[envName(key)] || undefined;
}

/**
 * A CLI command as the owner should type it for one instance: `npx github:vinhmdev/zano-relay [--instance <name>] <subcommand>`,
 * with `--instance` only for a named instance, so advice never sends a named instance's user to the default one.
 */
function cliCommand(subcommand: string, instance: { name: string; isDefault: boolean }): string {
  return `${NPX_COMMAND}${instance.isDefault ? "" : ` --instance ${instance.name}`} ${subcommand}`;
}

/**
 * `cliCommand` for a command that must act on the config file this process loaded: adds `--config '<file>'` when that
 * file is not the instance's own config.yaml (given by `--config` or `$ZANO_RELAY_CONFIG`), so the command edits the
 * same file. Single-quoted for a POSIX shell, so a path with spaces, `$` or a backtick pastes as it is.
 */
function cliCommandForConfig(subcommand: string, config: { instance: { name: string; isDefault: boolean; configFile: string }; source: { path: string } }): string {
  const own = config.source.path === config.instance.configFile;
  const quoted = `'${config.source.path.replaceAll("'", `'\\''`)}'`;
  return cliCommand(own ? subcommand : `--config ${quoted} ${subcommand}`, config.instance);
}

/** Product and machine names, the one rule that reads a setting from the environment, and instance-aware commands. */
export const ProductNameConfig = { envName, readEnv, cliCommand, cliCommandForConfig } as const;
