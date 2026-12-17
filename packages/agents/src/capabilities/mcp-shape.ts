/**
 * The MCP shape of a capability: its JSON Schema as the Zod raw shape the MCP
 * SDK's `server.tool` takes, and its result as a tool response.
 *
 * The server's MCP mount (`packages/websocket/src/mcp-agent-tools.ts`) and the
 * provider sidecar's (`packages/sidecar/src/mcp.ts`) both register tools with
 * these, so one tool lists and answers the same on either.
 */

import type { JsonSchema } from "@nodetool-ai/runtime";
import { missingPackDetailsOf } from "@nodetool-ai/protocol";
import { z } from "zod";
import { isRecord, isString } from "../utils/type-guards.js";

// The agent tools declare plain JSON-Schema. These converters cover the
// property kinds the tools actually use (string/number/boolean/array/object,
// enums, defaults).

function jsonSchemaPropToZod(prop: Record<string, unknown>): z.ZodTypeAny {
  const type = prop["type"];
  switch (type) {
    case "string": {
      const values = prop["enum"];
      if (
        Array.isArray(values) &&
        values.every((v) => isString(v)) &&
        values.length > 0
      ) {
        return z.enum(values as [string, ...string[]]);
      }
      return z.string();
    }
    case "number":
    case "integer":
      return z.number();
    case "boolean":
      return z.boolean();
    case "array": {
      const items = prop["items"] as Record<string, unknown> | undefined;
      return z.array(items ? jsonSchemaPropToZod(items) : z.unknown());
    }
    case "object":
      return z.record(z.string(), z.unknown());
    default:
      return z.unknown();
  }
}

/**
 * Built shapes by schema text. Zod schemas are immutable, so every MCP session
 * can share them. Building them per session cost about 2 MB of heap and 5 ms
 * for the 27 direct tools.
 */
const shapeCache = new Map<string, z.ZodRawShape>();
const SHAPE_CACHE_LIMIT = 1024;

/**
 * The Zod raw shape of an object schema, for `McpServer.tool`. The returned
 * record is the caller's own; the Zod types in it are shared.
 */
export function jsonSchemaToZodShape(
  schema: JsonSchema | undefined
): z.ZodRawShape {
  const key = JSON.stringify(schema ?? null);
  let shape = shapeCache.get(key);
  if (!shape) {
    shape = buildZodShape(schema);
    if (shapeCache.size >= SHAPE_CACHE_LIMIT) shapeCache.clear();
    shapeCache.set(key, shape);
  }
  return { ...shape };
}

const objectCache = new Map<string, z.ZodObject<z.ZodRawShape>>();

/**
 * The object schema of a JSON Schema, shared across calls. The MCP SDK wraps
 * a raw shape in a new object schema at every registration, so a server that
 * registers per session passes this instead.
 */
export function jsonSchemaToZodObject(
  schema: JsonSchema | undefined
): z.ZodObject<z.ZodRawShape> {
  const key = JSON.stringify(schema ?? null);
  let object = objectCache.get(key);
  if (!object) {
    object = z.object(jsonSchemaToZodShape(schema));
    if (objectCache.size >= SHAPE_CACHE_LIMIT) objectCache.clear();
    objectCache.set(key, object);
  }
  return object;
}

function buildZodShape(schema: JsonSchema | undefined): z.ZodRawShape {
  const shape: Record<string, z.ZodTypeAny> = {};
  const s = schema;
  if (!s || s["type"] !== "object") return shape;
  const properties = s["properties"] as
    | Record<string, Record<string, unknown>>
    | undefined;
  if (!properties) return shape;
  const required = new Set(
    Array.isArray(s["required"]) ? (s["required"] as string[]) : []
  );
  for (const [key, prop] of Object.entries(properties)) {
    let zt = jsonSchemaPropToZod(prop);
    if (isString(prop["description"])) {
      zt = zt.describe(prop["description"]);
    }
    if ("default" in prop) {
      zt = zt.default(prop["default"]);
    } else if (!required.has(key)) {
      zt = zt.optional();
    }
    shape[key] = zt;
  }
  return shape;
}

/** Whether a capability result reports a failure. */
export function isErrorResult(result: unknown): boolean {
  if (!isRecord(result)) return false;
  return Boolean(result["error"]) || result["success"] === false;
}

/**
 * A capability result as an MCP tool response: the JSON text, `isError` for
 * a failure, and `structuredContent` for an object that succeeded. A missing
 * runtime pack answers its install details, which need a restart.
 */
export function toToolResponse(result: unknown) {
  const missing =
    missingPackDetailsOf(result) ??
    (isRecord(result) ? missingPackDetailsOf(result["result"]) : null);
  if (missing) {
    const payload = { ...missing, restartRequired: true };
    return {
      content: [{ type: "text" as const, text: JSON.stringify(payload) }],
      isError: true as const,
      structuredContent: payload
    };
  }
  const isObject = isRecord(result);
  const isError = isErrorResult(result);
  const base = {
    content: [{ type: "text" as const, text: JSON.stringify(result ?? null) }]
  };
  const withError = isError ? { ...base, isError: true as const } : base;
  return isObject && !isError
    ? { ...withError, structuredContent: result as Record<string, unknown> }
    : withError;
}

/** A tool that threw, as an MCP tool error with the message as JSON. */
export function toToolErrorResponse(err: unknown) {
  const missing = missingPackDetailsOf(err);
  if (missing) {
    return toToolResponse(missing);
  }
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: err instanceof Error ? err.message : String(err)
        })
      }
    ],
    isError: true as const
  };
}
