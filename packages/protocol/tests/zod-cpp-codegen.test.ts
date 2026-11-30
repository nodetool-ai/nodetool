/**
 * Verifies the shared Zod v4 `_zod.def` C++ IR walker (`zod-cpp-ir.ts`),
 * the Qt-free portable C++20 + `constexpr` reflection emitter
 * (`zod-cpp-portable-emitter.ts`), and drift parity of checked-in
 * `native/game/generated/{NativeGameTypes.{h,cpp},NativeGameReflection.h}`.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  auditNativeGameSchemas,
  buildNativeGameNameMap,
  generateNativeGameCpp,
  getDefaultNativeGameCppOutputDir,
  syncNativeGameCppArtifacts
} from "../scripts/generate-native-game-cpp.js";
import { walkZodSchema } from "../scripts/zod-cpp-ir.js";
import { emitPortableCpp } from "../scripts/zod-cpp-portable-emitter.js";
import { nativeGame3dDocument } from "../src/native-game.js";

describe("shared Zod v4 C++ IR walker (zod-cpp-ir)", () => {
  it("maps strictObject, typed record, tuple, enum, and field constraints without Qt coupling", () => {
    const sample = z.strictObject({
      id: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/),
      health: z.number().int().min(0).max(100).default(100),
      speed: z.number().finite().min(0).max(50).default(5.5),
      mode: z.enum(["dynamic", "static", "kinematic"]).default("dynamic"),
      position: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).default([0, 0, 0]),
      clips: z.record(z.string(), z.string()),
      active: z.boolean().default(true)
    });

    const walk = walkZodSchema([{ name: "SampleActor", schema: sample }], { typedRecords: true });
    expect(walk.findings).toEqual([]);
    expect(walk.structs).toHaveLength(1);
    const s = walk.structs[0];
    expect(s.isStrict).toBe(true);
    expect(s.isPassthrough).toBe(false);

    const byKey = new Map(s.fields.map((f) => [f.jsonKey, f]));
    expect(byKey.get("id")?.constraints).toMatchObject({
      minLength: 1,
      maxLength: 64,
      pattern: "^[a-z0-9_-]+$"
    });
    expect(byKey.get("health")?.constraints).toMatchObject({
      isInt: true,
      min: 0,
      max: 100
    });
    expect(byKey.get("clips")?.typeNode).toEqual({ kind: "map", value: { kind: "string" } });

    const files = emitPortableCpp(walk, {
      headerFileName: "Sample.h",
      reflectionFileName: "SampleReflection.h",
      namespaceName: "test::schema",
      sourceLabel: "test",
      regenerateCommand: "test"
    });

    expect(files.header).not.toContain("#include <Q");
    expect(files.header).not.toContain("#include <nlohmann/json.hpp>");
    expect(files.codecHeader).toContain("#include <nlohmann/json.hpp>");
    expect(files.header).toContain("std::map<std::string, std::string> clips{};");
    expect(files.header).toContain("std::array<double, 3> position = std::array<double, 3>{0.0, 0.0, 0.0};");
    expect(files.header).toContain("int64_t health = 100;");
    expect(files.header).toContain("SampleActorMode mode = SampleActorMode::Dynamic;");
    expect(files.reflectionHeader).toContain('{"health", "health", FieldKind::Int');
    expect(files.reflectionHeader).toContain("findStructMeta");
    expect(files.reflectionHeader).toContain("kEnum_SampleActorMode");
  });

  it("supports recursive z.lazy() schemas", () => {
    interface Node {
      label: string;
      children: Node[];
      next?: Node;
    }
    const nodeSchema: z.ZodType<Node> = z.lazy(() =>
      z.strictObject({
        label: z.string(),
        children: z.array(nodeSchema),
        next: nodeSchema.optional()
      })
    );

    const walk = walkZodSchema([{ name: "TreeNode", schema: nodeSchema }]);
    expect(walk.findings).toEqual([]);
    const files = emitPortableCpp(walk, {
      headerFileName: "Tree.h",
      reflectionFileName: "TreeReflection.h",
      namespaceName: "test::tree",
      sourceLabel: "test",
      regenerateCommand: "test"
    });
    expect(files.header).toContain("struct TreeNode;");
    expect(files.header).toContain("std::vector<TreeNode> children{};");
    expect(files.header).toContain("std::optional<std::shared_ptr<const TreeNode>> next{};");
  });

  it("blocks unannotated transform, preprocess, non-trim overwrite, and unknown defs unless .meta({cpp}) is set", () => {
    const blocked = [
      { kind: "transform", schema: z.object({ x: z.string().transform((s) => s.length) }) },
      { kind: "preprocess", schema: z.object({ x: z.preprocess((v) => v, z.string()) }) },
      { kind: "overwrite", schema: z.object({ x: z.string().toLowerCase() }) },
      { kind: "unknown_def", schema: z.object({ x: z.bigint() }) }
    ];
    for (const tc of blocked) {
      const walk = walkZodSchema([{ name: "Bad", schema: tc.schema }]);
      expect(walk.findings.some((f) => f.kind === tc.kind)).toBe(true);
    }

    const ok = z.object({
      x: z
        .string()
        .transform((s) => s.length)
        .meta({ cpp: { fromJson: "custom::parseLen", type: "int64_t" } })
    });
    expect(walkZodSchema([{ name: "Ok", schema: ok }]).findings).toEqual([]);
  });
});

describe("native/game C++ codegen parity", () => {
  it("walks all native/game root schemas with zero blocking findings and matches checked-in files", () => {
    const audit = auditNativeGameSchemas();
    expect(audit.findings).toEqual([]);
    expect(audit.structs.length).toBeGreaterThan(100);
    expect(audit.enums.length).toBeGreaterThan(10);

    const files = generateNativeGameCpp();
    expect(files.header).not.toContain("#include <Q");
    expect(files.reflectionHeader).toContain('"NativeGameEntity"');
    expect(files.reflectionHeader).toContain('"NativeGame2dEntity"');
    expect(() => syncNativeGameCppArtifacts(files, getDefaultNativeGameCppOutputDir(), true)).not.toThrow();
  });

  it("fails drift check on a deliberate schema mutation", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "nt-game-cpp-codegen-"));
    try {
      const baseFiles = generateNativeGameCpp([{ name: "NativeGame3dDocument", schema: nativeGame3dDocument }], {
        namedSchemas: buildNativeGameNameMap(),
        typedRecords: true
      });
      syncNativeGameCppArtifacts(baseFiles, tmpDir, false);
      expect(() => syncNativeGameCppArtifacts(baseFiles, tmpDir, true)).not.toThrow();

      const mutated = nativeGame3dDocument.extend({ deliberateDriftField: z.number().optional() });
      const driftedFiles = generateNativeGameCpp([{ name: "NativeGame3dDocument", schema: mutated }], {
        namedSchemas: buildNativeGameNameMap(),
        typedRecords: true
      });
      expect(() => syncNativeGameCppArtifacts(driftedFiles, tmpDir, true)).toThrow(/out of date/);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
