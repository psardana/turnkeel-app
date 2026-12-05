/*
 * The configuration an agent's client needs to reach Turnkeel: the MCP
 * server's entry and Claude Code's http hooks. `turnkeel mcp config` prints the first,
 * the Agents and tokens view copies it, and `turnkeel hooks install` writes the second.
 * Every form names the environment variable `TURNKEEL_TOKEN` and never holds a token.
 */

/** The name MCP clients know the server by. The hook receiver links sessions by it. */
export const MCP_SERVER_NAME = 'turnkeel';

/** The path of the MCP endpoint. */
export const MCP_PATH = '/mcp';

/** The path of the hook receiver. */
export const HOOKS_PATH = '/hooks/claude-code';

/** The environment variable that holds the agent token, which nothing writes into a file. */
export const TOKEN_VARIABLE = 'TURNKEEL_TOKEN';

/** The clients `turnkeel mcp config` knows the shape of. */
export const mcpClients = ['claude-code', 'cursor', 'codex'] as const;

export type McpClient = (typeof mcpClients)[number];

/** The server's address without a slash at the end. */
const base = (url: string) => url.replace(/\/+$/, '');

/**
 * The entry of the server for Claude Code, alone: what `claude mcp add-json turnkeel` takes,
 * and what `.mcp.json` holds under `mcpServers.turnkeel`. The header names the variable as
 * `${TURNKEEL_TOKEN}`, which Claude Code fills in.
 */
export function claudeCodeMcpEntry(serverUrl: string): {
  type: 'http';
  url: string;
  headers: { Authorization: string };
} {
  return {
    type: 'http',
    url: `${base(serverUrl)}${MCP_PATH}`,
    headers: { Authorization: `Bearer \${${TOKEN_VARIABLE}}` },
  };
}

/**
 * The MCP client configuration for a server, as text to paste:
 *
 * - Claude Code: a `.mcp.json` entry of type `http`, with the header filled from the
 *   environment as `${TURNKEEL_TOKEN}`.
 * - Cursor: an `mcp.json` entry with the header filled from `${env:TURNKEEL_TOKEN}`.
 * - Codex: a `config.toml` table that names the variable in `bearer_token_env_var`.
 */
export function mcpClientConfig(serverUrl: string, client: McpClient = 'claude-code'): string {
  const url = `${base(serverUrl)}${MCP_PATH}`;
  switch (client) {
    case 'claude-code':
      return JSON.stringify(
        { mcpServers: { [MCP_SERVER_NAME]: claudeCodeMcpEntry(serverUrl) } },
        null,
        2,
      );
    case 'cursor':
      return JSON.stringify(
        {
          mcpServers: {
            [MCP_SERVER_NAME]: {
              url,
              headers: { Authorization: `Bearer \${env:${TOKEN_VARIABLE}}` },
            },
          },
        },
        null,
        2,
      );
    case 'codex':
      return [
        `[mcp_servers.${MCP_SERVER_NAME}]`,
        `url = "${url}"`,
        `bearer_token_env_var = "${TOKEN_VARIABLE}"`,
      ].join('\n');
  }
}

/** The hook events `turnkeel hooks install` adds. */
export const hookEventNames = [
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Notification',
  'Stop',
  'StopFailure',
  'SessionEnd',
] as const;

/** One http hook entry of a Claude Code settings file, which names the token's variable. */
export interface HttpHookEntry {
  type: 'http';
  url: string;
  headers: { Authorization: string };
  allowedEnvVars: string[];
  timeout: number;
}

/** The entry for one event: http, posting to the hook receiver, 5 seconds at most. */
export function httpHookEntry(serverUrl: string): HttpHookEntry {
  return {
    type: 'http',
    url: `${base(serverUrl)}${HOOKS_PATH}`,
    headers: { Authorization: `Bearer $${TOKEN_VARIABLE}` },
    allowedEnvVars: [TOKEN_VARIABLE],
    timeout: 5,
  };
}

/** A string that looks like an agent token: what a configuration must never hold. */
export const tokenLike = /tk_[A-Za-z0-9_-]{20,}/;
