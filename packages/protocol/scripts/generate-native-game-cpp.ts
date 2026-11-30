/**
 * Generates Qt-free portable C++20 structs (`NativeGameTypes.{h,cpp}`) and
 * `constexpr` reflection metadata (`NativeGameReflection.h`) directly from
 * Zod v4 schemas in `packages/protocol/src/native-game*.ts` via the shared
 * `zod-cpp-ir.ts` walker.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as nativeGameModule from "../src/native-game.js";
import * as nativeGamePresentationModule from "../src/native-game-presentation.js";
import * as nativeGameSavesModule from "../src/native-game-saves.js";
import {
  buildNameMapFromModules,
  walkZodSchema,
  type WalkOptions,
  type WalkResult
} from "./zod-cpp-ir.js";
import {
  emitPortableCpp,
  type GeneratedPortableCppFiles
} from "./zod-cpp-portable-emitter.js";

export function buildNativeGameNameMap(): Map<unknown, string> {
  return buildNameMapFromModules([
    nativeGameModule,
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
): GeneratedPortableCppFiles {
  const walk = walkZodSchema(roots, options);
  if (walk.findings.length > 0) {
    const lines = walk.findings.map(
      (f, i) => `  ${i + 1}. [${f.kind}] ${f.path} (${f.schemaName}, def=${f.defType}): ${f.detail}`
    );
    throw new Error(
      `Cannot generate native game C++: found ${walk.findings.length} unannotated node(s) requiring .meta({ cpp: { ... } }):\n${lines.join("\n")}`
    );
  }
  const files = emitPortableCpp(walk, {
    headerFileName: "NativeGameTypes.h",
    codecHeaderFileName: "NativeGameJsonCodec.h",
    reflectionFileName: "NativeGameReflection.h",
    namespaceName: "nodetool::game::schema",
    sourceLabel: "packages/protocol/src/native-game.ts",
    regenerateCommand: "npx tsx packages/protocol/scripts/generate-native-game-cpp.ts",
    validationPolicy: "validation-only; Schema.cpp enforces strict ingress validation"
  });
  if (
    !files.header.trim() ||
    !files.codecHeader.trim() ||
    !files.source.trim() ||
    !files.reflectionHeader.trim() ||
    !files.skippedRefinementsJson.trim()
  ) {
    throw new Error("Generator produced empty output.");
  }
  return files;
}

export function syncNativeGameCppArtifacts(
  files: GeneratedPortableCppFiles,
  outDir: string,
  check: boolean
): void {
  const artifacts: Array<[string, string]> = [
    ["NativeGameTypes.h", files.header],
    ["NativeGameJsonCodec.h", files.codecHeader],
    ["NativeGameTypes.cpp", files.source],
    ["NativeGameReflection.h", files.reflectionHeader],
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
