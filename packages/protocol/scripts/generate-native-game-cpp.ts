/**
 * Generates Qt-free portable C++20 structs (`NativeGameTypes.{h,cpp}`),
 * `constexpr` reflection metadata (`NativeGameReflection.h`), and authored
 * component descriptors (`NativeGameComponents.h`) directly from Zod v4
 * schemas in `packages/protocol/src/native-game*.ts` via the shared
 * `zod-cpp-ir.ts` walker.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as nativeGameModule from "../src/native-game.js";
import * as nativeGameMultiplayerModule from "../src/native-game-multiplayer.js";
import * as nativeGamePresentationModule from "../src/native-game-presentation.js";
import * as nativeGameSavesModule from "../src/native-game-saves.js";
import {
  buildNameMapFromModules,
  cppStringLiteral,
  walkZodSchema,
  type StructDecl,
  type WalkOptions,
  type WalkResult
} from "./zod-cpp-ir.js";
import {
  emitPortableCpp,
  extractVariantReflectionEntries,
  type GeneratedPortableCppFiles
} from "./zod-cpp-portable-emitter.js";

export type ComponentFlagName =
  | "Serialized"
  | "Inspectable"
  | "CustomWidget"
  | "Removable"
  | "Required"
  | "ScriptReadable"
  | "ScriptWritable"
  | "Dim3D"
  | "Dim2D"
  | "PhysicsOwned"
  | "RequiresEnvironment"
  | "RequiresEditorInput";

export interface ComponentManifestEntry {
  id: string;
  key: string;
  entityFields?: readonly string[];
  displayName: string;
  dimension: "3d" | "2d" | "shared";
  reflectionKind: "None" | "Struct" | "Variant";
  reflectionName: string;
  defaultVariant: string;
  flags: readonly ComponentFlagName[];
}

export interface GeneratedNativeGameCppFiles extends GeneratedPortableCppFiles {
  componentsHeader: string;
}

// Entity identity and immutable multiplayer metadata fields (not ECS/editor component cards).
const ENTITY_IDENTITY_FIELDS = new Set(["id", "name", "parentId", "playerSpawn", "replication"]);

export const NATIVE_GAME_COMPONENT_MANIFEST: readonly ComponentManifestEntry[] = [
  // 3D Authored Components
  {
    id: "Transform3D",
    key: "transform",
    displayName: "Transform 3D",
    dimension: "3d",
    reflectionKind: "Struct",
    reflectionName: "NativeGameTransform",
    defaultVariant: "",
    flags: ["Serialized", "Inspectable", "Required", "ScriptReadable", "ScriptWritable", "Dim3D"]
  },
  {
    id: "Body3D",
    key: "body",
    displayName: "Body 3D",
    dimension: "3d",
    reflectionKind: "Struct",
    reflectionName: "NativeGameBody",
    defaultVariant: "",
    flags: [
      "Serialized",
      "Inspectable",
      "Removable",
      "PhysicsOwned",
      "ScriptReadable",
      "ScriptWritable",
      "Dim3D"
    ]
  },
  {
    id: "Collider3D",
    key: "collider",
    displayName: "Collider 3D",
    dimension: "3d",
    reflectionKind: "Variant",
    reflectionName: "NativeGameCollider",
    defaultVariant: "box",
    flags: ["Serialized", "Inspectable", "Removable", "PhysicsOwned", "ScriptReadable", "Dim3D"]
  },
  {
    id: "Character3D",
    key: "character",
    displayName: "Character 3D",
    dimension: "3d",
    reflectionKind: "Struct",
    reflectionName: "NativeGameCharacter",
    defaultVariant: "",
    flags: [
      "Serialized",
      "Inspectable",
      "Removable",
      "PhysicsOwned",
      "ScriptReadable",
      "ScriptWritable",
      "Dim3D"
    ]
  },
  {
    id: "Visual3D",
    key: "visual",
    displayName: "Visual 3D",
    dimension: "3d",
    reflectionKind: "Variant",
    reflectionName: "NativeGameVisual",
    defaultVariant: "primitive",
    flags: ["Serialized", "Inspectable", "Removable", "ScriptReadable", "Dim3D"]
  },
  {
    id: "Camera3D",
    key: "camera3d",
    displayName: "Camera 3D",
    dimension: "3d",
    reflectionKind: "Struct",
    reflectionName: "NativeGameCamera3D",
    defaultVariant: "",
    flags: ["Serialized", "Inspectable", "Removable", "ScriptReadable", "Dim3D"]
  },
  {
    id: "Animator3D",
    key: "animator3d",
    displayName: "Animator 3D",
    dimension: "3d",
    reflectionKind: "Struct",
    reflectionName: "NativeGameAnimator3D",
    defaultVariant: "",
    flags: [
      "Serialized",
      "Inspectable",
      "Removable",
      "RequiresEnvironment",
      "RequiresEditorInput",
      "ScriptReadable",
      "Dim3D"
    ]
  },
  {
    id: "Light3D",
    key: "light3d",
    displayName: "Light 3D",
    dimension: "3d",
    reflectionKind: "Variant",
    reflectionName: "NativeGameLight3D",
    defaultVariant: "point",
    flags: ["Serialized", "Inspectable", "Removable", "RequiresEnvironment", "Dim3D"]
  },
  {
    id: "Decal3D",
    key: "decal3d",
    displayName: "Decal 3D",
    dimension: "3d",
    reflectionKind: "Struct",
    reflectionName: "NativeGameDecal3D",
    defaultVariant: "",
    flags: [
      "Serialized",
      "Inspectable",
      "Removable",
      "RequiresEnvironment",
      "RequiresEditorInput",
      "Dim3D"
    ]
  },
  {
    id: "Particles3D",
    key: "particles",
    displayName: "Particles 3D",
    dimension: "3d",
    reflectionKind: "Struct",
    reflectionName: "NativeGameParticles",
    defaultVariant: "",
    flags: ["Serialized", "CustomWidget", "Removable", "RequiresEnvironment", "Dim3D"]
  },

  // 2D Authored Components
  {
    id: "Transform2D",
    key: "transform",
    displayName: "Transform 2D",
    dimension: "2d",
    reflectionKind: "Struct",
    reflectionName: "NativeGame2dTransform",
    defaultVariant: "",
    flags: ["Serialized", "Inspectable", "Required", "ScriptReadable", "ScriptWritable", "Dim2D"]
  },
  {
    id: "Body2D",
    key: "body2d",
    displayName: "Body 2D",
    dimension: "2d",
    reflectionKind: "Struct",
    reflectionName: "NativeGame2dEntityBody2d",
    defaultVariant: "",
    flags: [
      "Serialized",
      "Inspectable",
      "Removable",
      "PhysicsOwned",
      "ScriptReadable",
      "ScriptWritable",
      "Dim2D"
    ]
  },
  {
    id: "Collider2D",
    key: "collider2d",
    displayName: "Collider 2D",
    dimension: "2d",
    reflectionKind: "Struct",
    reflectionName: "NativeGame2dEntityCollider2d",
    defaultVariant: "",
    flags: ["Serialized", "Inspectable", "Removable", "PhysicsOwned", "ScriptReadable", "Dim2D"]
  },
  {
    id: "Sprite2D",
    key: "sprite",
    displayName: "Sprite 2D",
    dimension: "2d",
    reflectionKind: "Struct",
    reflectionName: "NativeGame2dEntitySprite",
    defaultVariant: "",
    flags: [
      "Serialized",
      "Inspectable",
      "Removable",
      "RequiresEditorInput",
      "ScriptReadable",
      "Dim2D"
    ]
  },
  {
    id: "Animator2D",
    key: "animator",
    displayName: "Animator 2D",
    dimension: "2d",
    reflectionKind: "Struct",
    reflectionName: "NativeGame2dEntityAnimator",
    defaultVariant: "",
    flags: ["Serialized", "CustomWidget", "Removable", "ScriptReadable", "Dim2D"]
  },
  {
    id: "Tilemap2D",
    key: "tilemap",
    displayName: "Tilemap 2D",
    dimension: "2d",
    reflectionKind: "Struct",
    reflectionName: "NativeGame2dEntityTilemap",
    defaultVariant: "",
    flags: [
      "Serialized",
      "CustomWidget",
      "Removable",
      "PhysicsOwned",
      "RequiresEditorInput",
      "Dim2D"
    ]
  },
  {
    id: "Camera2D",
    key: "camera2d",
    displayName: "Camera 2D",
    dimension: "2d",
    reflectionKind: "Struct",
    reflectionName: "NativeGame2dEntityCamera2d",
    defaultVariant: "",
    flags: ["Serialized", "Inspectable", "Removable", "ScriptReadable", "Dim2D"]
  },
  {
    id: "Light2D",
    key: "light2d",
    displayName: "Light 2D",
    dimension: "2d",
    reflectionKind: "Struct",
    reflectionName: "NativeGame2dEntityLight2d",
    defaultVariant: "",
    flags: ["Serialized", "Inspectable", "Removable", "Dim2D"]
  },

  // Shared Authored Components (2D and 3D)
  {
    id: "Gameplay",
    key: "gameplay",
    displayName: "Gameplay",
    dimension: "shared",
    reflectionKind: "Struct",
    reflectionName: "NativeGameGameplay",
    defaultVariant: "",
    flags: ["Serialized", "Inspectable", "Removable", "ScriptReadable", "ScriptWritable"]
  },
  {
    id: "Props",
    key: "props",
    displayName: "Props",
    dimension: "shared",
    reflectionKind: "None",
    reflectionName: "",
    defaultVariant: "",
    flags: ["Serialized", "CustomWidget", "ScriptReadable"]
  },
  {
    id: "AssetRefs",
    key: "assetIds",
    displayName: "Asset Refs",
    dimension: "shared",
    reflectionKind: "None",
    reflectionName: "",
    defaultVariant: "",
    flags: ["Serialized", "CustomWidget"]
  },
  {
    id: "Behaviors",
    key: "behaviors",
    displayName: "Behaviors",
    dimension: "shared",
    reflectionKind: "None",
    reflectionName: "",
    defaultVariant: "",
    flags: ["Serialized", "CustomWidget"]
  },
  {
    id: "PrefabInstance",
    key: "prefabId",
    entityFields: ["prefabId", "prefabOverrides"],
    displayName: "Prefab Instance",
    dimension: "shared",
    reflectionKind: "None",
    reflectionName: "",
    defaultVariant: "",
    flags: ["Serialized", "CustomWidget"]
  }
];

function validateComponentManifest(walk: WalkResult, requireBothEntities: boolean): void {
  const structMap = new Map<string, StructDecl>(walk.structs.map((s) => [s.name, s]));
  const variantMap = new Map(
    extractVariantReflectionEntries(walk).map((entry) => [entry.name, entry])
  );

  const entity3d = structMap.get("NativeGameEntity");
  const entity2d = structMap.get("NativeGame2dEntity");
  if (requireBothEntities && (!entity3d || !entity2d)) {
    throw new Error(
      `Component manifest validation requires both NativeGameEntity and NativeGame2dEntity (found 3D=${Boolean(entity3d)}, 2D=${Boolean(entity2d)}).`
    );
  }

  const validateEntity = (entity: StructDecl, dimension: "3d" | "2d"): void => {
    const fieldMap = new Map(entity.fields.map((f) => [f.jsonKey, f]));
    const applicable = NATIVE_GAME_COMPONENT_MANIFEST.filter(
      (entry) => entry.dimension === dimension || entry.dimension === "shared"
    );
    const coveredFields = new Map<string, string>();

    for (const entry of applicable) {
      const fields = entry.entityFields ?? [entry.key];
      for (const fieldKey of fields) {
        const existingOwner = coveredFields.get(fieldKey);
        if (existingOwner) {
          throw new Error(
            `Component manifest conflict on ${entity.name}.${fieldKey}: claimed by both ${existingOwner} and ${entry.id}.`
          );
        }
        if (!fieldMap.has(fieldKey)) {
          throw new Error(
            `Component manifest entry ${entry.id} references missing field "${entity.name}.${fieldKey}".`
          );
        }
        coveredFields.set(fieldKey, entry.id);
      }

      const primaryField = fieldMap.get(entry.key);
      if (!primaryField) {
        throw new Error(
          `Component manifest entry ${entry.id} primary key "${entity.name}.${entry.key}" not found.`
        );
      }

      if (entry.reflectionKind === "Struct") {
        if (
          primaryField.typeNode.kind !== "struct" ||
          primaryField.typeNode.name !== entry.reflectionName
        ) {
          throw new Error(
            `Component manifest entry ${entry.id} expects Struct "${entry.reflectionName}" on ${entity.name}.${entry.key}, got ${primaryField.typeNode.kind}${primaryField.typeNode.kind === "struct" ? `("${primaryField.typeNode.name}")` : ""}.`
          );
        }
        if (entry.defaultVariant !== "") {
          throw new Error(
            `Component manifest entry ${entry.id} is a Struct and must not specify defaultVariant "${entry.defaultVariant}".`
          );
        }
      } else if (entry.reflectionKind === "Variant") {
        if (
          primaryField.typeNode.kind !== "variant" ||
          primaryField.typeNode.name !== entry.reflectionName
        ) {
          throw new Error(
            `Component manifest entry ${entry.id} expects Variant "${entry.reflectionName}" on ${entity.name}.${entry.key}, got ${primaryField.typeNode.kind}${primaryField.typeNode.kind === "variant" ? `("${primaryField.typeNode.name}")` : ""}.`
          );
        }
        const variantEntry = variantMap.get(entry.reflectionName);
        if (!variantEntry) {
          throw new Error(
            `Component manifest entry ${entry.id} Variant "${entry.reflectionName}" missing from VariantMeta.`
          );
        }
        const allDiscValues = variantEntry.options.flatMap((opt) => opt.discriminatorValues);
        if (!entry.defaultVariant || !allDiscValues.includes(entry.defaultVariant)) {
          throw new Error(
            `Component manifest entry ${entry.id} defaultVariant "${entry.defaultVariant}" is not a valid discriminator value for ${entry.reflectionName} (${allDiscValues.join(", ")}).`
          );
        }
      } else if (entry.reflectionName !== "" || entry.defaultVariant !== "") {
        throw new Error(
          `Component manifest entry ${entry.id} has ReflectionTarget::None and must leave reflectionName and defaultVariant empty.`
        );
      }
    }

    const unmapped = entity.fields
      .map((f) => f.jsonKey)
      .filter((key) => !ENTITY_IDENTITY_FIELDS.has(key) && !coveredFields.has(key));
    if (unmapped.length > 0) {
      throw new Error(
        `Unmapped entity component field(s) on ${entity.name}: ${unmapped.join(", ")}. Update NATIVE_GAME_COMPONENT_MANIFEST in packages/protocol/scripts/generate-native-game-cpp.ts.`
      );
    }
  };

  if (entity3d) {
    validateEntity(entity3d, "3d");
  }
  if (entity2d) {
    validateEntity(entity2d, "2d");
  }
}

function formatFlagsExpr(flags: readonly ComponentFlagName[]): string {
  if (flags.length === 0) {
    return "toFlagBits(ComponentFlags::None)";
  }
  return `toFlagBits(${flags.map((flag) => `ComponentFlags::${flag}`).join(" | ")})`;
}

function emitNativeGameComponentsHeader(
  namespaceName: string,
  sourceLabel: string,
  regenerateCommand: string
): string {
  const types3d = NATIVE_GAME_COMPONENT_MANIFEST.filter(
    (entry) =>
      (entry.dimension === "3d" || entry.dimension === "shared") &&
      entry.reflectionKind !== "None"
  ).map((entry) => entry.reflectionName);

  const types2d = NATIVE_GAME_COMPONENT_MANIFEST.filter(
    (entry) =>
      (entry.dimension === "2d" || entry.dimension === "shared") &&
      entry.reflectionKind !== "None"
  ).map((entry) => entry.reflectionName);

  const allUniqueTypes: string[] = [];
  const seenTypes = new Set<string>();
  for (const entry of NATIVE_GAME_COMPONENT_MANIFEST) {
    if (entry.reflectionKind !== "None" && !seenTypes.has(entry.reflectionName)) {
      seenTypes.add(entry.reflectionName);
      allUniqueTypes.push(entry.reflectionName);
    }
  }

  const out: string[] = [
    "// GENERATED FILE — DO NOT EDIT.",
    `// Source of truth: ${sourceLabel}`,
    `// Regenerate with: ${regenerateCommand}`,
    "",
    "#pragma once",
    "",
    '#include "NativeGameTypes.h"',
    "#include <array>",
    "#include <cstddef>",
    "#include <cstdint>",
    "#include <span>",
    "#include <string_view>",
    "",
    `namespace ${namespaceName}::components {`,
    "",
    "enum class AuthoredComponentId : std::uint16_t {"
  ];

  NATIVE_GAME_COMPONENT_MANIFEST.forEach((entry, idx) => {
    out.push(idx === 0 ? `    ${entry.id} = 0,` : `    ${entry.id},`);
  });
  out.push(
    "    Count",
    "};",
    "",
    "enum class ComponentFlags : std::uint32_t {",
    "    None                = 0,",
    "    Serialized          = 1u << 0,",
    "    Inspectable         = 1u << 1,",
    "    CustomWidget        = 1u << 2,",
    "    Removable           = 1u << 3,",
    "    Required            = 1u << 4,",
    "    ScriptReadable      = 1u << 5,",
    "    ScriptWritable      = 1u << 6,",
    "    Dim3D               = 1u << 7,",
    "    Dim2D               = 1u << 8,",
    "    PhysicsOwned        = 1u << 9,",
    "    RequiresEnvironment = 1u << 10,",
    "    RequiresEditorInput = 1u << 11,",
    "};",
    "",
    "inline constexpr ComponentFlags operator|(ComponentFlags lhs, ComponentFlags rhs) noexcept {",
    "    return static_cast<ComponentFlags>(",
    "        static_cast<std::uint32_t>(lhs) | static_cast<std::uint32_t>(rhs));",
    "}",
    "",
    "inline constexpr ComponentFlags operator&(ComponentFlags lhs, ComponentFlags rhs) noexcept {",
    "    return static_cast<ComponentFlags>(",
    "        static_cast<std::uint32_t>(lhs) & static_cast<std::uint32_t>(rhs));",
    "}",
    "",
    "inline constexpr std::uint32_t toFlagBits(ComponentFlags flags) noexcept {",
    "    return static_cast<std::uint32_t>(flags);",
    "}",
    "",
    "inline constexpr bool hasFlag(std::uint32_t flags, ComponentFlags flag) noexcept {",
    "    const auto bit = static_cast<std::uint32_t>(flag);",
    "    return bit != 0u && (flags & bit) == bit;",
    "}",
    "",
    "inline constexpr bool hasFlag(ComponentFlags flags, ComponentFlags flag) noexcept {",
    "    return hasFlag(static_cast<std::uint32_t>(flags), flag);",
    "}",
    "",
    "enum class ReflectionTarget : std::uint8_t { None, Struct, Variant };",
    "",
    "struct ComponentDescriptor {",
    "    AuthoredComponentId id;",
    "    std::string_view key;",
    "    std::string_view displayName;",
    "    ReflectionTarget reflectionKind;",
    "    std::string_view reflectionName;",
    "    std::string_view defaultVariant;",
    "    std::uint32_t flags;",
    "};",
    "",
    "namespace detail {",
    `inline constexpr std::array<ComponentDescriptor, ${NATIVE_GAME_COMPONENT_MANIFEST.length}> kAllAuthoredComponents = {{`
  );

  for (const entry of NATIVE_GAME_COMPONENT_MANIFEST) {
    out.push(
      `    {AuthoredComponentId::${entry.id}, ${cppStringLiteral(entry.key)}, ${cppStringLiteral(entry.displayName)}, ReflectionTarget::${entry.reflectionKind}, ${cppStringLiteral(entry.reflectionName)}, ${cppStringLiteral(entry.defaultVariant)}, ${formatFlagsExpr(entry.flags)}},`
    );
  }

  out.push(
    "}};",
    "}  // namespace detail",
    "",
    "inline constexpr std::size_t kAuthoredComponentCount =",
    "    static_cast<std::size_t>(AuthoredComponentId::Count);",
    "static_assert(detail::kAllAuthoredComponents.size() == kAuthoredComponentCount);",
    "",
    "inline constexpr std::span<const ComponentDescriptor> allAuthoredComponents() noexcept {",
    "    return detail::kAllAuthoredComponents;",
    "}",
    "",
    "inline constexpr const ComponentDescriptor* findAuthoredComponentByKey(std::string_view key) noexcept {",
    "    for (const auto& entry : detail::kAllAuthoredComponents) {",
    "        if (entry.key == key) return &entry;",
    "    }",
    "    return nullptr;",
    "}",
    "",
    "inline constexpr const ComponentDescriptor* findAuthoredComponentByKey(",
    "    std::string_view key,",
    "    ComponentFlags dimensionFlag",
    ") noexcept {",
    "    const bool want3d = hasFlag(dimensionFlag, ComponentFlags::Dim3D);",
    "    const bool want2d = hasFlag(dimensionFlag, ComponentFlags::Dim2D);",
    "    for (const auto& entry : detail::kAllAuthoredComponents) {",
    "        if (entry.key != key) continue;",
    "        if (want3d && !want2d && hasFlag(entry.flags, ComponentFlags::Dim2D)) continue;",
    "        if (want2d && !want3d && hasFlag(entry.flags, ComponentFlags::Dim3D)) continue;",
    "        return &entry;",
    "    }",
    "    return nullptr;",
    "}",
    "",
    "inline constexpr const ComponentDescriptor* findAuthoredComponentById(AuthoredComponentId id) noexcept {",
    "    const auto idx = static_cast<std::size_t>(id);",
    "    if (idx < detail::kAllAuthoredComponents.size() && detail::kAllAuthoredComponents[idx].id == id) {",
    "        return &detail::kAllAuthoredComponents[idx];",
    "    }",
    "    for (const auto& entry : detail::kAllAuthoredComponents) {",
    "        if (entry.id == id) return &entry;",
    "    }",
    "    return nullptr;",
    "}",
    "",
    "template <typename...>",
    "struct TypeList {};",
    "",
    "using AuthoredComponent3DTypes = TypeList<",
    ...types3d.map((t, i) => `    ${t}${i + 1 < types3d.length ? "," : ""}`),
    ">;",
    "",
    "using AuthoredComponent2DTypes = TypeList<",
    ...types2d.map((t, i) => `    ${t}${i + 1 < types2d.length ? "," : ""}`),
    ">;",
    "",
    "using AuthoredComponentList = TypeList<",
    ...allUniqueTypes.map((t, i) => `    ${t}${i + 1 < allUniqueTypes.length ? "," : ""}`),
    ">;",
    "",
    `}  // namespace ${namespaceName}::components`,
    ""
  );

  return out.join("\n");
}

export function buildNativeGameNameMap(): Map<unknown, string> {
  return buildNameMapFromModules([
    nativeGameModule,
    nativeGameMultiplayerModule,
    nativeGamePresentationModule,
    nativeGameSavesModule
  ]);
}

export function getNativeGameRootSchemas(): Array<{ name: string; schema: unknown }> {
  return [
    { name: "NativeGameDocument", schema: nativeGameModule.nativeGameDocument },
    { name: "NativeGameScriptCommand", schema: nativeGameModule.nativeGameScriptCommand },
    { name: "NativeGame2dScriptCommand", schema: nativeGameModule.nativeGame2dScriptCommand },
    { name: "NativeGameTransaction", schema: nativeGameModule.nativeGameTransaction },
    { name: "NativeGame2dTransaction", schema: nativeGameModule.nativeGame2dTransaction },
    { name: "NativeFrame", schema: nativeGameModule.nativeFrame },
    { name: "NativeSaveRequest", schema: nativeGameSavesModule.nativeSaveRequest }
  ];
}

export function auditNativeGameSchemas(): WalkResult {
  return walkZodSchema(getNativeGameRootSchemas(), {
    namedSchemas: buildNativeGameNameMap(),
    typedRecords: true
  });
}

export function generateNativeGameCpp(
  roots: Array<{ name: string; schema: unknown }> = getNativeGameRootSchemas(),
  options: WalkOptions = {
    namedSchemas: buildNativeGameNameMap(),
    typedRecords: true
  }
): GeneratedNativeGameCppFiles {
  const walk = walkZodSchema(roots, options);
  if (walk.findings.length > 0) {
    const lines = walk.findings.map(
      (f, i) => `  ${i + 1}. [${f.kind}] ${f.path} (${f.schemaName}, def=${f.defType}): ${f.detail}`
    );
    throw new Error(
      `Cannot generate native game C++: found ${walk.findings.length} unannotated node(s) requiring .meta({ cpp: { ... } }):\n${lines.join("\n")}`
    );
  }
  const requireBothEntities = walk.variants.some((v) => v.name === "NativeGameDocument");
  validateComponentManifest(walk, requireBothEntities);

  const namespaceName = "nodetool::game::schema";
  const sourceLabel = "packages/protocol/src/native-game.ts";
  const regenerateCommand = "npx tsx packages/protocol/scripts/generate-native-game-cpp.ts";
  const files = emitPortableCpp(walk, {
    headerFileName: "NativeGameTypes.h",
    codecHeaderFileName: "NativeGameJsonCodec.h",
    reflectionFileName: "NativeGameReflection.h",
    namespaceName,
    sourceLabel,
    regenerateCommand,
    validationPolicy: "validation-only; Schema.cpp enforces strict ingress validation"
  });
  const componentsHeader = emitNativeGameComponentsHeader(
    namespaceName,
    sourceLabel,
    regenerateCommand
  );
  if (
    !files.header.trim() ||
    !files.codecHeader.trim() ||
    !files.source.trim() ||
    !files.reflectionHeader.trim() ||
    !componentsHeader.trim() ||
    !files.skippedRefinementsJson.trim()
  ) {
    throw new Error("Generator produced empty output.");
  }
  return {
    ...files,
    componentsHeader
  };
}

export function syncNativeGameCppArtifacts(
  files: GeneratedNativeGameCppFiles,
  outDir: string,
  check: boolean
): void {
  const artifacts: Array<[string, string]> = [
    ["NativeGameTypes.h", files.header],
    ["NativeGameJsonCodec.h", files.codecHeader],
    ["NativeGameTypes.cpp", files.source],
    ["NativeGameReflection.h", files.reflectionHeader],
    ["NativeGameComponents.h", files.componentsHeader],
    ["skipped-refinements.json", files.skippedRefinementsJson]
  ];

  for (const [fileName, expected] of artifacts) {
    if (!expected.trim()) {
      throw new Error(`Refusing empty generated output for ${fileName}`);
    }
    const targetPath = resolve(outDir, fileName);
    if (check) {
      let actual: string;
      try {
        actual = readFileSync(targetPath, "utf8");
      } catch {
        throw new Error(`Generated file missing: ${targetPath}`);
      }
      if (actual !== expected) {
        throw new Error(
          `Generated native game C++ file is out of date: ${targetPath}. Run \`npx tsx packages/protocol/scripts/generate-native-game-cpp.ts\`.`
        );
      }
    } else {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(targetPath, expected, "utf8");
    }
  }
}

export function getDefaultNativeGameCppOutputDir(): string {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  return resolve(scriptDir, "../../../native/game/generated");
}

function runCli(): void {
  const check = process.argv.includes("--check");
  const auditOnly = process.argv.includes("--audit");

  if (auditOnly) {
    const result = auditNativeGameSchemas();
    console.log(
      `Walked ${result.structs.length} structs, ${result.enums.length} enums, ${result.variants.length} variants; ` +
      `findings=${result.findings.length}, skippedRefinements=${result.skippedRefinements.length}`
    );
    for (const [i, f] of result.findings.entries()) {
      console.log(`  ${i + 1}. [${f.kind}] ${f.path} (${f.schemaName}, def=${f.defType}): ${f.detail}`);
    }
    if (result.findings.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  const files = generateNativeGameCpp();
  syncNativeGameCppArtifacts(files, getDefaultNativeGameCppOutputDir(), check);
}

const entryPoint = process.argv[1];
if (entryPoint && pathToFileURL(resolve(entryPoint)).href === import.meta.url) {
  runCli();
}
