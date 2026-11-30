// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";

// Call MCP Tool — lib.mcp.CallMcpTool
export type CallMcpToolInputs = {
  /** Id of an external MCP server from Settings, for example n8n. */
  server: Connectable<string>;
  /** Name of the tool on that server, as the server lists it. */
  tool: Connectable<string>;
  /** JSON Schema of the tool's arguments. The editor fills it when you pick a tool. Each property becomes an input. */
  input_schema?: Connectable<Record<string, unknown>>;
  [name: string]: unknown;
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
export function callMcpTool(inputs: CallMcpToolInputs, options?: NodeOptions): NodeWithOutputs<CallMcpToolOutputs> {
  return createNode("lib.mcp.CallMcpTool", inputs, { id: options?.id, outputNames: ["text", "result", "resource_links"], outputTypes: {"text":"str","result":"any","resource_links":"list[dict[str, any]]"} });
}
