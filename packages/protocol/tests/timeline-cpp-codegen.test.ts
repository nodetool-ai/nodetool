/**
 * Guards the Zod v4 `_zod.def` layout that `generate-timeline-cpp.ts` walks
 * directly, plus walker/emitter policy, strict gate, and check-diff behavior.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  auditTimelineSchemas,
  buildDefaultNameMap,
  generateFromSchemas,
  getDefaultOutputDir,
  getTimelineRootSchemas,
  INLINE_FIELDS,
  syncGeneratedArtifacts,
  TIMELINE_REFINEMENT_CLIENTS,
  walkZodSchema
} from "../scripts/generate-timeline-cpp.js";
import { timelineDocument } from "../src/api-schemas/timeline.js";

function defOf(schema: unknown): Record<string, unknown> {
  return (schema as { _zod: { def: Record<string, unknown> } })._zod.def;
}

describe("Zod v4 _zod.def layout contract", () => {
  it("pins primitive, object, array, tuple, record, enum, literal, unknown defs", () => {
    expect(defOf(z.string()).type).toBe("string");
    expect(defOf(z.number()).type).toBe("number");
    expect(defOf(z.boolean()).type).toBe("boolean");
    expect(defOf(z.unknown()).type).toBe("unknown");

    const lit = defOf(z.literal("abc"));
    expect(lit.type).toBe("literal");
    expect(lit.values).toEqual(["abc"]);

    const en = defOf(z.enum(["a", "b"]));
    expect(en.type).toBe("enum");
    expect(en.entries).toEqual({ a: "a", b: "b" });

    const arr = defOf(z.array(z.string()));
    expect(arr.type).toBe("array");
    expect(defOf(arr.element).type).toBe("string");

    const tup = defOf(z.tuple([z.number(), z.string()]));
    expect(tup.type).toBe("tuple");
    expect(Array.isArray(tup.items)).toBe(true);
    expect((tup.items as unknown[]).length).toBe(2);

    const rec = defOf(z.record(z.string(), z.number()));
    expect(rec.type).toBe("record");
    expect(defOf(rec.keyType).type).toBe("string");
    expect(defOf(rec.valueType).type).toBe("number");

    const obj = defOf(z.object({ a: z.string() }).passthrough());
    expect(obj.type).toBe("object");
    expect(Object.keys(obj.shape as Record<string, unknown>)).toEqual(["a"]);
    expect(defOf(obj.catchall).type).toBe("unknown");
  });

  it("pins optional, nullable, default, union, and discriminatedUnion defs", () => {
    const opt = defOf(z.string().optional());
    expect(opt.type).toBe("optional");
    expect(defOf(opt.innerType).type).toBe("string");

    const nul = defOf(z.string().nullable());
    expect(nul.type).toBe("nullable");
    expect(defOf(nul.innerType).type).toBe("string");

    const dflt = defOf(z.number().default(42));
    expect(dflt.type).toBe("default");
    expect(dflt.defaultValue).toBe(42);
    expect(defOf(dflt.innerType).type).toBe("number");

    const du = defOf(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("a"), x: z.number() }),
        z.object({ type: z.literal("b"), y: z.string() })
      ])
    );
    expect(du.type).toBe("union");
    expect(du.discriminator).toBe("type");
    expect((du.options as unknown[]).length).toBe(2);
  });

  it("pins check, pipe (transform/preprocess), lazy, and .meta() layouts", () => {
    const intChecks = defOf(z.number().int()).checks as Array<{
      _zod: { def: Record<string, unknown> };
    }>;
    expect(intChecks[0]._zod.def.check).toBe("number_format");
    expect(intChecks[0]._zod.def.format).toBe("safeint");

    const refineChecks = defOf(z.number().refine((v) => v > 0)).checks as Array<{
      _zod: { def: Record<string, unknown> };
    }>;
    expect(refineChecks[0]._zod.def.check).toBe("custom");

    const superRefineChecks = defOf(z.number().superRefine(() => {})).checks as Array<{
      _zod: { def: Record<string, unknown> };
    }>;
    expect(superRefineChecks[0]._zod.def.check).toBe("custom");

    const trimChecks = defOf(z.string().trim()).checks as Array<{
      _zod: { def: Record<string, unknown> };
    }>;
    expect(trimChecks[0]._zod.def.check).toBe("overwrite");
    expect(typeof trimChecks[0]._zod.def.tx).toBe("function");

    const tx = defOf(z.string().transform((s) => s.length));
    expect(tx.type).toBe("pipe");
    expect(defOf(tx.in).type).toBe("string");
    expect(defOf(tx.out).type).toBe("transform");

    const pre = defOf(z.preprocess((v) => v, z.string()));
    expect(pre.type).toBe("pipe");
    expect(defOf(pre.in).type).toBe("transform");
    expect(defOf(pre.out).type).toBe("string");

    const jsonDef = defOf(z.json());
    expect(jsonDef.type).toBe("lazy");
    expect(typeof jsonDef.getter).toBe("function");

    const annotated = z.number().refine((v) => v > 0).meta({ cpp: { fn: "validatePositive" } });
    expect(annotated.meta()).toEqual({ cpp: { fn: "validatePositive" } });
  });
});

describe("timeline C++ walker, policy, and strict gate", () => {
  it("emits structs, optionals, variants, QJsonValue, defaults, extras, trimmed strings, and immer containers (D15)", () => {
    const note = z.object({ id: z.string(), pitch: z.number().int() });
    const subObj = z.object({ x: z.number(), y: z.number() });
    const clip = z.object({
      id: z.string().trim(),
      notes: z.array(note).optional(),
      tags: z.array(z.string()).optional(),
      meta: z.record(z.string(), z.unknown()).optional(),
      payload: z.json().optional(),
      blob: z.string().max(65_536),
      transform: subObj.optional(),
      t: z.number().default(0)
    });
    const fx = z.discriminatedUnion("type", [
      z.object({ type: z.literal("gain"), db: z.number() }),
      z.object({ type: z.literal("mute"), enabled: z.boolean() })
    ]);
    const doc = z.object({
      tracks: z.array(z.object({ id: z.string(), fx: fx.optional() })),
      clips: z.array(clip),
      templateId: z.string().nullable().optional()
    });

    const files = generateFromSchemas([{ name: "Doc", schema: doc }]);
    expect(files.header).toContain("Rows<DocTracksItem> tracks{};");
    expect(files.header).toContain("Rows<DocClipsItem> clips{};");
    expect(files.header).toContain("std::optional<List<DocClipsItemNotesItem>> notes{};");
    expect(files.header).toContain("std::optional<std::vector<QString>> tags{};");
    expect(files.header).toContain("Box<QString> blob{};");
    expect(files.header).toContain("std::optional<Box<DocClipsItemTransform>> transform{};");
    expect(files.header).toContain("std::optional<Box<DocTracksItemFx>> fx{};");
    expect(files.header).toContain("withBlob(QString value) const");
    expect(files.header).toContain("bool operator==(const Doc&) const = default;");
    expect(files.header).toContain("std::optional<QJsonValue> meta");
    expect(files.header).toContain("std::optional<QJsonValue> payload");
    expect(files.header).toContain("double t = 0.0;");
    expect(files.header).toContain("std::optional<Nullable<QString>> templateId");
    expect(files.header).toContain("using DocTracksItemFx = std::variant<");
    expect(files.header).toContain("QJsonObject extras;");
    expect(files.header).toContain("inline QString normalizeTrimmed(const QString& value)");
    expect(files.header).toContain("QString id{};  // zod: .trim()");
    expect(files.source).not.toContain(".trimmed()");
    expect(files.source).toContain("out.id = val.toString();");
    expect(files.source).toContain("out.extras.insert(key, val);");
    expect(files.source).toContain("QJsonObject obj = extras;");
  });

  it("names each omittedFields_ bit and drops a superseded extras key in each setter", () => {
    const doc = z.object({ id: z.string(), startMs: z.number(), note: z.string().optional() });
    const files = generateFromSchemas([{ name: "Doc", schema: doc }]);
    expect(files.header).toContain("enum class Field : std::size_t { Id = 0, StartMs = 1 };");
    expect(files.header).toContain("bool has(Field field) const");
    expect(files.header).toContain(
      'Doc withStartMs(double value) const { Doc copy = *this; copy.startMs = std::move(value); copy.setOmitted(Field::StartMs, false); dropExtrasKey(copy.extras, QStringLiteral("startMs")); return copy; }'
    );
    expect(files.source).toContain("out.setOmitted(Field::StartMs, false);");
    expect(files.source).toContain("if (has(Field::StartMs)) {");
    expect(files.header).not.toMatch(/omittedFields_\.(test|set|reset)\(\d/);
    expect(files.source).not.toMatch(/omittedFields_\.(test|set|reset)\(\d/);
    expect(files.header).not.toContain("jsonValueOf");
    expect(files.header).not.toContain("QJsonValue json(");
    expect(files.getterCheck).toContain("inline QString checkTree(const Doc& node, const QJsonObject& src) {");
  });

  it("keeps the INLINE_FIELDS inline and moves every other field to a shared cold part (D26)", () => {
    const note = z.object({
      id: z.string(),
      pitch: z.number().int(),
      velocity: z.number().int(),
      startTick: z.number().int(),
      durationTick: z.number().int(),
      muted: z.boolean().optional(),
      label: z.string()
    });
    expect(INLINE_FIELDS.MidiNote).toEqual(["id", "pitch", "velocity", "startTick", "durationTick"]);
    const files = generateFromSchemas([{ name: "MidiNote", schema: note }]);
    expect(files.header).toContain("class ColdPart {");
    expect(files.header).toMatch(/struct MidiNoteCold \{\n {4}std::optional<bool> muted\{\};\n {4}QString label\{\};\n/);
    expect(files.header).toMatch(/ {4}int64_t durationTick\{\};\n {4}ColdPart<MidiNoteCold> cold_\{\};\n {4}QJsonObject extras;/);
    expect(files.header).toContain("const std::optional<bool>& muted() const { return cold_.get().muted; }");
    expect(files.header).toContain("void editCold(Fn&& fn) { cold_.edit(std::forward<Fn>(fn)); }");
    expect(files.header).not.toContain("refcount.load");
    // A required cold field keeps its bit and its setter.
    expect(files.header).toContain(
      'MidiNote withLabel(QString value) const { MidiNote copy = *this; copy.cold_.edit([&](auto& cold) { cold.label = std::move(value); }); copy.setOmitted(Field::Label, false);'
    );
    expect(files.header).toContain("bool mutedOr(bool fallback_ = false) const { return cold_.get().muted.has_value() ?");
    expect(files.source).toContain("static const MidiNoteCold value{};");
    expect(files.source).toContain("cold.muted = val.toBool();");
    expect(files.source).toContain("if (coldTouched) { out.cold_.assign(std::move(cold)); }");
    expect(files.source).toContain("if (cold_.get().muted.has_value()) {");
    expect(files.source).toContain("out.pitch = static_cast<int64_t>(val.toInteger());");

    const misnamed = z.object({ id: z.string(), pitch: z.number().int() });
    expect(() => generateFromSchemas([{ name: "MidiNote", schema: misnamed }])).toThrow(
      /INLINE_FIELDS\.MidiNote names fields that the schema does not have: velocity, startTick, durationTick/
    );
  });

  it("preserves exact wire values in fromJson for .trim() strings and arrays while marking them for edit-time normalization", () => {
    const schema = z.object({
      descriptor: z.string().trim(),
      tags: z.array(z.string().trim()).optional(),
      plain: z.string()
    });

    const files = generateFromSchemas([{ name: "TrimSample", schema }]);
    expect(files.source).not.toContain(".trimmed()");
    expect(files.source).toContain("out.descriptor = val.toString();");
    expect(files.source).toContain("v.push_back(el.toString());");
    expect(files.header).toContain("QString descriptor{};  // zod: .trim()");
    expect(files.header).toContain("std::optional<std::vector<QString>> tags{};  // zod: .trim()");
    expect(files.header).toContain("QString plain{};\n");
    expect(files.header).toContain("inline QString normalizeTrimmed(const QString& value)");
  });

  it("supports recursive z.lazy() types (both array children and direct optional child)", () => {
    interface TreeNode {
      label: string;
      children: TreeNode[];
      next?: TreeNode;
    }
    const treeNode: z.ZodType<TreeNode> = z.lazy(() =>
      z.object({
        label: z.string(),
        children: z.array(treeNode),
        next: treeNode.optional()
      })
    );

    const files = generateFromSchemas([{ name: "TreeNode", schema: treeNode }]);
    expect(files.header).toContain("struct TreeNode;");
    expect(files.header).toContain("List<TreeNode> children{};");
    expect(files.header).toContain("std::optional<std::shared_ptr<const TreeNode>> next{};");
    expect(files.source).toContain("std::make_shared<const TreeNode>(TreeNode::fromJson(");
  });

  it("records .refine and .superRefine in header comment and JSON manifest and requires client field (D16)", () => {
    const schema = z
      .object({
        min: z.number(),
        max: z.number().refine((v) => v >= 0)
      })
      .superRefine(() => {});

    const walked = walkZodSchema([{ name: "Range", schema }]);
    expect(walked.findings).toEqual([]);
    expect(walked.skippedRefinements).toHaveLength(2);
    expect(walked.skippedRefinements.map((r) => r.path)).toEqual(["Range", "Range.max"]);

    // Missing client field must fail generation (D16).
    expect(() => generateFromSchemas([{ name: "Range", schema }])).toThrow(/missing a client field/);

    const files = generateFromSchemas([{ name: "Range", schema }], {
      refinementClients: {
        "Range#1": "validateRange",
        "Range.max#1": "server-only: server checks max"
      }
    });
    expect(files.header).toContain(
      "// Skipped refinements (validation-only; server remains validator): 2"
    );
    expect(files.header).toContain("Range.max");

    const manifest = JSON.parse(files.skippedRefinementsJson) as {
      count: number;
      refinements: Array<{ path: string; client?: string }>;
    };
    expect(manifest.count).toBe(2);
    expect(manifest.refinements.map((r) => r.path)).toEqual(["Range", "Range.max"]);
    expect(manifest.refinements.map((r) => r.client)).toEqual([
      "validateRange",
      "server-only: server checks max"
    ]);
  });

  it("fails on unannotated transform, preprocess, non-trim overwrite, and unknown def, and allows .meta({cpp})", () => {
    const badSchemas = [
      {
        label: "transform",
        schema: z.object({ x: z.string().transform((s) => s.length) }),
        kind: "transform"
      },
      {
        label: "preprocess",
        schema: z.object({ x: z.preprocess((v) => v, z.string()) }),
        kind: "preprocess"
      },
      {
        label: "toLowerCase",
        schema: z.object({ x: z.string().toLowerCase() }),
        kind: "overwrite"
      },
      {
        label: "bigint",
        schema: z.object({ x: z.bigint() }),
        kind: "unknown_def"
      }
    ];

    for (const tc of badSchemas) {
      const walked = walkZodSchema([{ name: tc.label, schema: tc.schema }]);
      expect(walked.findings.some((f) => f.kind === tc.kind)).toBe(true);
      expect(() => generateFromSchemas([{ name: tc.label, schema: tc.schema }])).toThrow(
        /unannotated node/
      );
    }

    const ok = z.object({
      x: z
        .string()
        .transform((s) => s.length)
        .meta({ cpp: { fromJson: "nt::schema::custom::parseLen", type: "int64_t" } })
    });
    expect(walkZodSchema([{ name: "Ok", schema: ok }]).findings).toEqual([]);
    expect(() => generateFromSchemas([{ name: "Ok", schema: ok }])).not.toThrow();
  });

  it("generates cleanly from timelineDocument with zero blocking findings and matches checked-in generated files", () => {
    const audit = auditTimelineSchemas();
    expect(audit.findings).toEqual([]);
    expect(audit.skippedRefinements.length).toBeGreaterThanOrEqual(10);

    const files = generateFromSchemas(getTimelineRootSchemas(), {
      namedSchemas: buildDefaultNameMap(),
      refinementClients: TIMELINE_REFINEMENT_CLIENTS
    });
    expect(() => syncGeneratedArtifacts(files, getDefaultOutputDir(), true)).not.toThrow();

    // Forward union dispatch order (D16): known effect/transition variants before forward structs.
    const effectFnStart = files.source.indexOf("fromJson_ClipEffect(");
    const effectFnEnd = files.source.indexOf("QJsonValue toJson_ClipEffect(", effectFnStart);
    const effectBody = files.source.slice(effectFnStart, effectFnEnd);
    expect(effectBody.indexOf("fromJson_ClipEffectOption0")).toBeGreaterThan(-1);
    expect(effectBody.indexOf("ClipEffectOption1::fromJson")).toBeGreaterThan(
      effectBody.indexOf("fromJson_ClipEffectOption0")
    );
    const transFnStart = files.source.indexOf("fromJson_ClipTransition(");
    const transFnEnd = files.source.indexOf("QJsonValue toJson_ClipTransition(", transFnStart);
    const transBody = files.source.slice(transFnStart, transFnEnd);
    expect(transBody.indexOf("fromJson_ClipTransitionOption0")).toBeGreaterThan(-1);
    expect(transBody.indexOf("ClipTransitionOption1::fromJson")).toBeGreaterThan(
      transBody.indexOf("fromJson_ClipTransitionOption0")
    );

    // patchClip writes arbitrary clip keys through applyPatch: the fromJson rules per key,
    // a cold field through editCold, JSON null as a removal, an unknown key in extras.
    expect(files.header).toContain("void applyPatch(TimelineClip& out, const QJsonObject& patch);");
    const patchStart = files.source.indexOf("void applyPatch(TimelineClip& out");
    const patchBody = files.source.slice(patchStart, files.source.indexOf("\n}\n", patchStart));
    expect(patchBody).toContain("out.extras.remove(key);");
    expect(patchBody).toMatch(/key == QStringLiteral\("linkId"\)\) \{\n {12}out\.editCold\(\[&\]\(TimelineClipCold& cold\) \{/);
    expect(patchBody).toContain("out.startMs = defaults_.startMs; out.setOmitted(Field::StartMs);");
    expect(patchBody).toMatch(/else if \(!val\.isNull\(\)\) \{\n {12}out\.extras\.insert\(key, val\);/);
    expect(files.source.match(/^void applyPatch\(/gm)).toHaveLength(1);
  });

  it("fails the check on a deliberate schema change (added field or added refinement)", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "nt-timeline-codegen-check-"));
    try {
      const baseFiles = generateFromSchemas([{ name: "TimelineDocument", schema: timelineDocument }], {
        namedSchemas: buildDefaultNameMap(),
        refinementClients: TIMELINE_REFINEMENT_CLIENTS
      });
      syncGeneratedArtifacts(baseFiles, tmpDir, false);
      expect(() => syncGeneratedArtifacts(baseFiles, tmpDir, true)).not.toThrow();

      // Deliberate schema change 1: add a field to the root document
      const mutatedField = timelineDocument.extend({ deliberateExtraField: z.string().optional() });
      const fieldFiles = generateFromSchemas([{ name: "TimelineDocument", schema: mutatedField }], {
        namedSchemas: buildDefaultNameMap(),
        refinementClients: TIMELINE_REFINEMENT_CLIENTS
      });
      expect(() => syncGeneratedArtifacts(fieldFiles, tmpDir, true)).toThrow(/out of date/);

      // Deliberate schema change 2: add a new refinement (must fail missing client field unless mapped, then drift)
      const mutatedRefine = timelineDocument.refine(() => true);
      expect(() =>
        generateFromSchemas([{ name: "TimelineDocument", schema: mutatedRefine }], {
          namedSchemas: buildDefaultNameMap(),
          refinementClients: TIMELINE_REFINEMENT_CLIENTS
        })
      ).toThrow(/missing a client field/);
      const refineFiles = generateFromSchemas(
        [{ name: "TimelineDocument", schema: mutatedRefine }],
        {
          namedSchemas: buildDefaultNameMap(),
          refinementClients: { ...TIMELINE_REFINEMENT_CLIENTS, "TimelineDocument#1": "validateRoot" }
        }
      );
      expect(() => syncGeneratedArtifacts(refineFiles, tmpDir, true)).toThrow(/out of date/);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
