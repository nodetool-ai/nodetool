/**
 * Guards the shared Zod v4 -> C++ generator (`zod-to-cpp.ts`) and the
 * `native/node-editor` generated schema artifacts (`generate-node-editor-cpp.ts`).
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  generateFromSchemas,
  syncGeneratedArtifacts,
  walkZodSchema
} from "../scripts/zod-to-cpp.js";
import {
  auditNodeEditorSchemas,
  buildNodeEditorNameMap,
  getDefaultOutputDir,
  getNodeEditorRootSchemas,
  NODE_EDITOR_CODEGEN_CONFIG,
  NODE_EDITOR_REFINEMENT_CLIENTS
} from "../scripts/generate-node-editor-cpp.js";

describe("shared zod-to-cpp generator", () => {
  it("emits typed Map<T>, recursive Indirect<T>, Rows<T>, and ColdPart<T>", () => {
    const typeMeta: z.ZodType = z.lazy(() =>
      z.object({
        type: z.string(),
        type_args: z.array(typeMeta).optional()
      })
    );
    const node = z.object({
      id: z.string(),
      type: z.string(),
      dynamic_outputs: z.record(z.string(), typeMeta).optional(),
      raw_map: z.record(z.string(), z.unknown()).optional()
    });
    const graph = z.object({
      nodes: z.array(node)
    });

    const named = new Map<unknown, string>([
      [typeMeta, "TypeMeta"],
      [node, "Node"],
      [graph, "Graph"]
    ]);

    const files = generateFromSchemas([{ name: "Graph", schema: graph }], {
      namedSchemas: named,
      config: {
        namespace: "test::schema",
        headerFileName: "TestSchema.h",
        rowsFields: { Graph: ["nodes"] },
        inlineFields: { Node: ["id", "type"] },
        typedRecords: true
      }
    });

    expect(files.header).toContain("namespace test::schema {");
    expect(files.header).toContain("Rows<Node> nodes{};");
    expect(files.header).toContain("std::optional<List<Indirect<TypeMeta>>> type_args{};");
    expect(files.header).toContain("std::optional<Map<TypeMeta>> dynamic_outputs{};");
    expect(files.header).toContain("std::optional<QJsonValue> raw_map{};");
    expect(files.header).toContain("struct NodeCold {");
    expect(files.header).toContain("ColdPart<NodeCold> cold_{};");
  });

  it("enforces the strict gate on unannotated transforms", () => {
    const bad = z.object({
      x: z.string().transform((s) => s.length)
    });
    const walk = walkZodSchema([{ name: "Bad", schema: bad }]);
    expect(walk.findings.length).toBe(1);
    expect(walk.findings[0].kind).toBe("transform");
    expect(() => generateFromSchemas([{ name: "Bad", schema: bad }])).toThrow(
      /unannotated node/
    );
  });
});

describe("node-editor C++ codegen", () => {
  it("audits all node-editor root schemas with zero blocking findings", () => {
    const result = auditNodeEditorSchemas();
    expect(result.findings).toEqual([]);
    for (const ref of result.skippedRefinements) {
      expect(ref.client).toBeTruthy();
    }
  });

  it("generated artifacts in native/node-editor/src/model/generated are up to date", () => {
    const files = generateFromSchemas(getNodeEditorRootSchemas(), {
      namedSchemas: buildNodeEditorNameMap(),
      refinementClients: NODE_EDITOR_REFINEMENT_CLIENTS,
      config: NODE_EDITOR_CODEGEN_CONFIG
    });

    // Verify sync check succeeds against checked-in generated files
    expect(() =>
      syncGeneratedArtifacts(files, getDefaultOutputDir(), true, NODE_EDITOR_CODEGEN_CONFIG)
    ).not.toThrow();

    // Verify write + check round-trip in a temporary directory
    const dir = mkdtempSync(join(tmpdir(), "nt-node-editor-codegen-"));
    try {
      syncGeneratedArtifacts(files, dir, false, NODE_EDITOR_CODEGEN_CONFIG);
      syncGeneratedArtifacts(files, dir, true, NODE_EDITOR_CODEGEN_CONFIG);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
