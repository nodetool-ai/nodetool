import { describe, expect, it } from "vitest";
import { z } from "zod";
import { jsScriptDocument } from "../src/api-schemas/js-scripts.js";
import { storyboardDocument } from "../src/api-schemas/storyboards.js";
import { strictSchema, unknownFieldPaths } from "../src/api-schemas/strict-schema.js";
import { timelineDocument } from "../src/api-schemas/timeline.js";
import { graph } from "../src/api-schemas/workflows.js";
import { readExamples } from "./schema-checks/corpus.js";

function unknownIn(schema: z.ZodType, values: unknown[]): string[] {
  const strict = strictSchema(schema);
  return values.flatMap((value) => {
    const result = strict.safeParse(value);
    return result.success ? [] : (unknownFieldPaths(result.error.issues) ?? [JSON.stringify(result.error.issues[0])]);
  });
}

describe("strictSchema", () => {
  it("refuses an unknown key at any depth and keeps a passthrough object open", () => {
    const schema = strictSchema(
      z.object({
        items: z.array(z.object({ id: z.string(), at: z.object({ x: z.number() }).optional() })),
        open: z.object({ a: z.number() }).passthrough()
      })
    );
    const result = schema.safeParse({ items: [{ id: "a", at: { x: 1, y: 2 }, extra: 1 }], open: { a: 1, b: 2 } });
    expect(result.success).toBe(false);
    expect(unknownFieldPaths(result.error!.issues)).toEqual(["items[0].at.y", "items[0].extra"]);
    expect(schema.safeParse({ items: [{ id: "a" }], open: { a: 1, b: 2 } }).data).toEqual({ items: [{ id: "a" }], open: { a: 1, b: 2 } });
  });

  it("answers null for an issue that is not an unknown key", () => {
    const result = strictSchema(z.object({ a: z.number() })).safeParse({ a: "x", b: 1 });
    expect(unknownFieldPaths(result.error!.issues)).toBeNull();
  });

  it("keeps every shipped example document whole", () => {
    const apps = readExamples("apps", (json) => json["scripts"]) as { document: unknown }[][];
    expect(unknownIn(timelineDocument, readExamples("timelines", (json) => json["document"]))).toEqual([]);
    expect(unknownIn(storyboardDocument, readExamples("storyboards", (json) => json["document"]))).toEqual([]);
    expect(unknownIn(graph, readExamples("nodetool-base", (json) => json["graph"]))).toEqual([]);
    expect(unknownIn(jsScriptDocument, apps.flat().map((script) => script.document))).toEqual([]);
  });
});

describe("strictSchema with a factory default", () => {
  it("runs the factory on each parse", () => {
    const schema = strictSchema(z.object({ list: z.array(z.string()).default(() => []) }));
    expect(schema.parse({}).list).not.toBe(schema.parse({}).list);
  });
});
