/**
 * Verifies the shared Zod v4 `_zod.def` C++ IR walker (`zod-cpp-ir.ts`),
 * the Qt-free portable C++20 + `constexpr` reflection emitter
 * (`zod-cpp-portable-emitter.ts`), and drift parity of checked-in
 * `native/game/generated/{NativeGameTypes.{h,cpp},NativeGameReflection.h,NativeGameComponents.h}`.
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
import {
  nativeGame2dEntity,
  nativeGame3dDocument,
  nativeGameEntity
} from "../src/native-game.js";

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
    expect(files.header).toContain("static constexpr std::size_t kOmitted_id = 0;");
    expect(files.header).toContain("static constexpr std::size_t kOmitted_health = 1;");
    expect(files.header).toContain("static constexpr std::size_t kOmitted_active = 6;");
    expect(files.source).toContain("SampleActor::kOmitted_health");
    expect(files.reflectionHeader).toContain('{"health", "health", FieldKind::Int');
    expect(files.reflectionHeader).toContain("std::int16_t omittedBitIndex;");
    expect(files.reflectionHeader).toContain("findStructMeta");
    expect(files.reflectionHeader).toContain("findVariantMeta");
    expect(files.reflectionHeader).toContain("kEnum_SampleActorMode");
  });

  it("emits named kOmitted_* constants, FieldMeta::omittedBitIndex, and multi-value VariantMeta", () => {
    const collider = z.union([
      z.strictObject({
        shape: z.enum(["box", "sphere", "capsule"]),
        radius: z.number().default(0.5),
        tag: z.string().optional()
      }),
      z.strictObject({
        shape: z.literal("mesh"),
        vertices: z.array(z.number())
      })
    ]);
    const visual = z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("primitive"), size: z.number().default(1) }),
      z.strictObject({ kind: z.literal("model"), assetId: z.string() })
    ]);
    const root = z.strictObject({
      id: z.string(),
      collider: collider.optional(),
      visual: visual.optional()
    });

    const walk = walkZodSchema([{ name: "Widget", schema: root }]);
    expect(walk.findings).toEqual([]);
    const files = emitPortableCpp(walk, {
      headerFileName: "Widget.h",
      reflectionFileName: "WidgetReflection.h",
      namespaceName: "test::widget",
      sourceLabel: "test",
      regenerateCommand: "test"
    });

    // Named omitted-field constants and omittedBitIndex (-1 for optional fields)
    expect(files.header).toContain("static constexpr std::size_t kOmitted_id = 0;");
    expect(files.header).not.toContain("kOmitted_collider");
    expect(files.reflectionHeader).toContain(
      '{"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},'
    );
    expect(files.reflectionHeader).toContain(
      '{"collider", "collider", FieldKind::Variant, "WidgetCollider", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},'
    );

    // Multi-value enum+literal VariantMeta and discriminated VariantMeta without OpaqueJson
    expect(files.reflectionHeader).toContain("struct VariantOptionMeta {");
    expect(files.reflectionHeader).toContain("struct VariantMeta {");
    expect(files.reflectionHeader).toContain(
      'inline constexpr std::array<std::string_view, 3> kVariantDisc_WidgetCollider_0 = {std::string_view("box"), std::string_view("sphere"), std::string_view("capsule")};'
    );
    expect(files.reflectionHeader).toContain(
      'inline constexpr std::array<std::string_view, 1> kVariantDisc_WidgetCollider_1 = {std::string_view("mesh")};'
    );
    expect(files.reflectionHeader).toContain(
      '{"WidgetCollider", "shape", kVariantOptions_WidgetCollider},'
    );
    expect(files.reflectionHeader).toContain(
      '{"WidgetVisual", "kind", kVariantOptions_WidgetVisual},'
    );
    expect(files.reflectionHeader).not.toContain('"OpaqueJson"');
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

  it("emits checked toInt64 conversion and strict container enum decoding without silent fallback", () => {
    const roleEnum = z.enum(["hero", "enemy", "npc"]);
    const sample = z.strictObject({
      count: z.number().int(),
      roles: z.array(roleEnum),
      roleByTag: z.record(z.string(), roleEnum),
      pair: z.tuple([roleEnum, z.number().int()])
    });

    const walk = walkZodSchema([{ name: "ContainerSample", schema: sample }], {
      typedRecords: true
    });
    expect(walk.findings).toEqual([]);

    const files = emitPortableCpp(walk, {
      headerFileName: "ContainerSample.h",
      reflectionFileName: "ContainerSampleReflection.h",
      namespaceName: "test::containers",
      sourceLabel: "test",
      regenerateCommand: "test"
    });

    // R7: safe checked toInt64 (unsigned range check before integer, finite/trunc/±2^53 float bounds)
    expect(files.source).toContain("#include <limits>");
    expect(files.source).toContain("#include <stdexcept>");
    const unsignedIdx = files.source.indexOf("if (v.is_number_unsigned())");
    const integerIdx = files.source.indexOf("if (v.is_number_integer())");
    expect(unsignedIdx).toBeGreaterThan(-1);
    expect(integerIdx).toBeGreaterThan(unsignedIdx);
    expect(files.source).toContain(
      "if (u > static_cast<uint64_t>(std::numeric_limits<int64_t>::max()))"
    );
    expect(files.source).toContain(
      "if (!std::isfinite(d) || std::trunc(d) != d ||"
    );
    expect(files.source).toContain(
      "d < -9007199254740992.0 || d > 9007199254740992.0"
    );
    expect(files.source).toContain('throw std::invalid_argument("JSON unsigned integer out of int64_t range")');
    expect(files.source).toContain('throw std::invalid_argument("JSON float is not a safe exact int64_t")');

    // R10: container enums (array, map, tuple) throw via detail::requireEnum instead of .value_or(...)
    expect(files.source).toContain("inline EnumT requireEnum(");
    expect(files.source).toContain("detail::requireEnum<");
    expect(files.source).not.toContain(".value_or(");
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
    expect(files.header).not.toContain("#include <nlohmann/json.hpp>");
    expect(files.componentsHeader).not.toContain("#include <nlohmann/json.hpp>");
    expect(files.componentsHeader).not.toContain("#include <Q");
    expect(files.header).toContain("static constexpr std::size_t kOmitted_transform = 3;");
    expect(files.reflectionHeader).toContain('"NativeGameEntity"');
    expect(files.reflectionHeader).toContain('"NativeGame2dEntity"');
    expect(files.reflectionHeader).toContain(
      'inline constexpr std::array<std::string_view, 3> kVariantDisc_NativeGameCollider_0 = {std::string_view("box"), std::string_view("sphere"), std::string_view("capsule")};'
    );
    expect(files.reflectionHeader).toContain(
      'inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameCollider_1 = {std::string_view("mesh")};'
    );
    expect(files.reflectionHeader).toContain(
      '{"NativeGameCollider", "shape", kVariantOptions_NativeGameCollider},'
    );
    expect(files.reflectionHeader).toContain(
      '{"NativeGameVisual", "kind", kVariantOptions_NativeGameVisual},'
    );
    expect(files.reflectionHeader).toContain(
      '{"NativeGameLight3D", "kind", kVariantOptions_NativeGameLight3D},'
    );
    expect(files.componentsHeader).toContain("namespace nodetool::game::schema::components {");
    expect(files.componentsHeader).toContain("enum class AuthoredComponentId : std::uint16_t {");
    expect(files.componentsHeader).toContain("enum class ComponentFlags : std::uint32_t {");
    expect(files.componentsHeader).toContain("findAuthoredComponentByKey");
    expect(files.componentsHeader).toContain("findAuthoredComponentById");
    expect(files.componentsHeader).toContain("using AuthoredComponent3DTypes = TypeList<");
    expect(files.componentsHeader).toContain("using AuthoredComponent2DTypes = TypeList<");
    expect(files.componentsHeader).toContain("using AuthoredComponentList = TypeList<");
    expect(() => syncNativeGameCppArtifacts(files, getDefaultNativeGameCppOutputDir(), true)).not.toThrow();
  });

  it("fails codegen immediately when an unmapped entity component field is added in Zod", () => {
    const mutated3d = nativeGameEntity.extend({
      unmappedTestComponent: z.strictObject({ strength: z.number() }).optional()
    });
    expect(() =>
      generateNativeGameCpp([{ name: "NativeGameEntity", schema: mutated3d }], {
        namedSchemas: buildNativeGameNameMap(),
        typedRecords: true
      })
    ).toThrow(/Unmapped entity component field\(s\) on NativeGameEntity: unmappedTestComponent/);

    const mutated2d = nativeGame2dEntity.extend({
      unmapped2dComponent: z.strictObject({ power: z.number() }).optional()
    });
    expect(() =>
      generateNativeGameCpp([{ name: "NativeGame2dEntity", schema: mutated2d }], {
        namedSchemas: buildNativeGameNameMap(),
        typedRecords: true
      })
    ).toThrow(/Unmapped entity component field\(s\) on NativeGame2dEntity: unmapped2dComponent/);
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
