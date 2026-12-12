import { Server, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { HUMAN_TEXT_NOTICE, MCP_SERVER_NAME, type PlanningFeature } from '@turnkeel/protocol';
import { toolVisible, tools, visibleInput, type ToolDefinition, type ToolName } from './tools.js';

/*
 * The MCP server: Streamable HTTP, stateless. A server and a transport are made
 * for each request, there is no session id, and the answer is JSON. `tools/list` shows
 * only the tools the token's scopes allow; a call to another goes to the server, which
 * refuses it with its rule. The services behind each tool are passed in
 * by `apps/server` (`ToolServices`), so this MIT package holds no service code.
 */

/** What one tool call came to: a value, or a refusal that names its rule. */
export type ToolOutcome =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly error: { readonly code: string; readonly message: string; readonly rule?: string };
    };

/** What the MCP server needs of the server: the token's scopes, and a way to run a tool. */
export interface ToolServices {
  readonly scopes: readonly string[];
  /** The workspace's planning switches: an input of a feature that is off is not shown. */
  readonly planning?: Readonly<Record<PlanningFeature, boolean>>;
  call(tool: ToolName, input: Record<string, unknown>): Promise<ToolOutcome>;
}

/**
 * The result of a call as MCP carries it. The value is the structured content; the first
 * text block is the same JSON and nothing else, so it reads as JSON as it is. The closing
 * line about human text is a text block of its own, always the last.
 */
export function toolResult(outcome: ToolOutcome) {
  const closing = { type: 'text' as const, text: HUMAN_TEXT_NOTICE };
  if (outcome.ok) {
    const structured =
      typeof outcome.value === 'object' && outcome.value !== null && !Array.isArray(outcome.value)
        ? (outcome.value as Record<string, unknown>)
        : { value: outcome.value };
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(structured, null, 2) }, closing],
      structuredContent: structured,
    };
  }
  // A refusal names its rule first: "R12: This token has no scope that allows card.move."
  const { error } = outcome;
  const text = error.rule === undefined ? error.message : `${error.rule}: ${error.message}`;
  return {
    content: [{ type: 'text' as const, text }, closing],
    structuredContent: { error },
    isError: true,
  };
}

/** The answer to a call whose arguments do not match the tool's schema: the field, then the closing line. */
function invalidInput(tool: string, error: z.ZodError) {
  const issue = error.issues[0];
  const where = issue?.path.map(String).join('.') ?? '';
  const message = `The arguments of ${tool} do not fit its schema${where ? ` at ${where}` : ''}: ${issue?.message ?? 'invalid'}.`;
  return toolResult({ ok: false, error: { code: 'bad_request', message } });
}

/**
 * Builds the MCP server for one request. Every tool is registered, so a call to a tool
 * this token's scopes do not allow reaches the server's permission check, which refuses
 * it naming its rule and records the refusal. `tools/list` shows only
 * the tools the scopes allow. Every answer to `tools/call`, refusals and
 * arguments that do not fit included, ends with the closing line about human text.
 */
export function createMcpServer(services: ToolServices, version: string): Server {
  const server = new Server(
    { name: MCP_SERVER_NAME, version },
    {
      // No `notifications/tools/list_changed`: the transport is
      // stateless, with no session and no stream to send it on. Each request builds its
      // `tools/list` from the token's scopes as they are now, so a client that lists the
      // tools again, or reconnects, sees a change of scopes at once.
      capabilities: { tools: { listChanged: false } },
      instructions: `Turnkeel: whose turn is it? ${HUMAN_TEXT_NOTICE}`,
    },
  );
  const byName = new Map<string, ToolDefinition>(tools.map((tool) => [tool.name, tool]));
  server.setRequestHandler('tools/list', () => ({
    tools: tools
      .filter((tool) => toolVisible(tool, services.scopes))
      .map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: z.toJSONSchema(visibleInput(tool, services.planning, services.scopes), {
          io: 'input',
        }) as {
          type: 'object';
          [key: string]: unknown;
        },
      })),
  }));
  server.setRequestHandler('tools/call', async (request) => {
    const tool = byName.get(request.params.name);
    if (tool === undefined) {
      return toolResult({
        ok: false,
        error: {
          code: 'not_found',
          message: `There is no tool named ${JSON.stringify(request.params.name.slice(0, 80))}.`,
        },
      });
    }
    const parsed = tool.input.safeParse(request.params.arguments ?? {});
    if (!parsed.success) return invalidInput(tool.name, parsed.error);
    return toolResult(await services.call(tool.name, parsed.data));
  });
  return server;
}

/**
 * Answers one MCP request. Only POST is served; the caller answers GET and
 * DELETE with 405 before it gets here.
 */
export async function handleMcpRequest(
  request: Request,
  services: ToolServices,
  version = '0.0.0',
): Promise<Response> {
  const server = createMcpServer(services, version);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
