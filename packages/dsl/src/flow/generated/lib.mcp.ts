// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";

// Call MCP Tool — lib.mcp.CallMcpTool
export type CallMcpToolInputs = {
  /** Id of an external MCP server from Settings, for example n8n. */
  server: string;
  /** Name of the tool on that server, as the server lists it. */
  tool: string;
  /** JSON Schema of the tool's arguments. The editor fills it when you pick a tool. Each property becomes an input. */
  input_schema?: Record<string, unknown>;
};

export interface CallMcpToolOutputs {
  text: string;
  result: any;
  resource_links: Record<string, any>[];
}

/**
 * Call a tool on an external MCP server you configured in Settings.
 * mcp, tool, n8n, home assistant, obsidian, integration, server
 *
 * Use cases:
 * - Trigger an n8n or Home Assistant action from a workflow
 * - Read or write notes through an Obsidian MCP server
 * - Run a local script that speaks MCP
 *
 * The node runs exactly the server and tool named here, also in a background run. Image content in a tool result is not passed on.
 */
export function callMcpTool(inputs: CallMcpToolInputs): Promise<CallMcpToolOutputs> {
  return callNode<CallMcpToolOutputs>("lib.mcp.CallMcpTool", inputs);
}
