/**
 * Generates Qt-free C++20 decode/encode structs + strict Zod-compatible
 * validators into `native/protocol/` from the canonical Zod v4 schemas in
 * `packages/protocol/src/api-schemas/`.
 *
 *   npx tsx packages/protocol/scripts/generate-protocol-cpp.ts
 *   npx tsx packages/protocol/scripts/generate-protocol-cpp.ts --check
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as applications from "../src/api-schemas/applications.js";
import * as assets from "../src/api-schemas/assets.js";
import * as jobs from "../src/api-schemas/jobs.js";
import * as jsScripts from "../src/api-schemas/js-scripts.js";
import * as messages from "../src/api-schemas/messages.js";
import * as projects from "../src/api-schemas/projects.js";
import * as scripts from "../src/api-schemas/scripts.js";
import * as sketch from "../src/api-schemas/sketch.js";
import * as storyboards from "../src/api-schemas/storyboards.js";
import * as threads from "../src/api-schemas/threads.js";
import * as timeline from "../src/api-schemas/timeline.js";
import * as workflows from "../src/api-schemas/workflows.js";
import * as productionAuthoring from "../src/production-authoring.js";
import { buildNameMapFromModules, walkZodSchema, type WalkResult } from "./zod-cpp-ir.js";
import { emitPortableCpp } from "./zod-cpp-portable-emitter.js";
import { emitCppValidators } from "./zod-cpp-validator-emitter.js";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "../../..");
const INCLUDE_DIR = join(REPO_ROOT, "native/protocol/include/nodetool/protocol/generated");
const SRC_DIR = join(REPO_ROOT, "native/protocol/src/generated");
const REGEN_CMD = "npx tsx packages/protocol/scripts/generate-protocol-cpp.ts";

interface ProtocolDomainSpec {
  readonly id: string;
  readonly module: Record<string, unknown>;
  readonly extraNameModules?: ReadonlyArray<Record<string, unknown>>;
  readonly codecRoots: readonly string[];
  readonly validatorRoots: readonly string[];
}

export const PROTOCOL_CPP_DOMAINS: readonly ProtocolDomainSpec[] = [
  {
    id: "assets",
    module: assets as unknown as Record<string, unknown>,
    codecRoots: ["assetResponse", "listOutput"],
    validatorRoots: ["assetResponse", "listOutput"]
  },
  {
    id: "jobs",
    module: jobs as unknown as Record<string, unknown>,
    codecRoots: ["jobResponse", "listOutput"],
    validatorRoots: ["jobResponse", "listOutput"]
  },
  {
    id: "threads",
    module: threads as unknown as Record<string, unknown>,
    codecRoots: ["threadResponse", "listOutput"],
    validatorRoots: ["threadResponse", "listOutput"]
  },
  {
    id: "messages",
    module: messages as unknown as Record<string, unknown>,
    codecRoots: ["messageResponse", "listOutput"],
    validatorRoots: ["messageResponse", "listOutput"]
  },
  {
    id: "projects",
    module: projects as unknown as Record<string, unknown>,
    codecRoots: ["projectResponse", "projectListOutput"],
    validatorRoots: ["projectResponse", "projectListOutput"]
  },
  {
    id: "timeline",
    module: timeline as unknown as Record<string, unknown>,
    extraNameModules: [productionAuthoring as unknown as Record<string, unknown>],
    codecRoots: [
      "timelineDocument",
      "timelineSequenceResponse",
      "timelineSequenceListItem",
      "timelineListOutput",
      "patchTimelineInput",
      "timelineUpdateInput",
      "timelineUpdateOutput"
    ],
    validatorRoots: [
      "timelineDocument",
      "timelineSequenceResponse",
      "timelineSequenceListItem",
      "timelineListOutput",
      "patchTimelineInput",
      "timelineUpdateInput",
      "timelineUpdateOutput"
    ]
  },
  {
    id: "workflows",
    module: workflows as unknown as Record<string, unknown>,
    codecRoots: [
      "graph",
      "workflowResponse",
      "updateInput",
      "updateOutput",
      "autosaveInput",
      "autosaveOutput",
      "listOutput"
    ],
    validatorRoots: [
      "graph",
      "workflowResponse",
      "updateInput",
      "updateOutput",
      "autosaveInput",
      "autosaveOutput",
      "listOutput"
    ]
  },
  {
    id: "scripts",
    module: scripts as unknown as Record<string, unknown>,
    extraNameModules: [productionAuthoring as unknown as Record<string, unknown>],
    codecRoots: [
      "scriptDocument",
      "scriptResponse",
      "scriptListItem",
      "scriptListOutput",
      "patchScriptInput",
      "scriptUpdateInput",
      "scriptUpdateOutput"
    ],
    validatorRoots: [
      "scriptDocument",
      "scriptResponse",
      "scriptListItem",
      "scriptListOutput",
      "patchScriptInput",
      "scriptUpdateInput",
      "scriptUpdateOutput"
    ]
  },
  {
    id: "storyboards",
    module: storyboards as unknown as Record<string, unknown>,
    extraNameModules: [productionAuthoring as unknown as Record<string, unknown>],
    codecRoots: [
      "storyboardDocument",
      "storyboardResponse",
      "storyboardListItem",
      "storyboardListOutput",
      "patchStoryboardInput",
      "storyboardUpdateInput",
      "storyboardUpdateOutput"
    ],
    validatorRoots: [
      "storyboardDocument",
      "storyboardResponse",
      "storyboardListItem",
      "storyboardListOutput",
      "patchStoryboardInput",
      "storyboardUpdateInput",
      "storyboardUpdateOutput"
    ]
  },
  {
    id: "sketch",
    module: sketch as unknown as Record<string, unknown>,
    codecRoots: [
      "imageDocumentData",
      "imageDocumentResponse",
      "imageDocumentListItem",
      "imageDocumentListOutput",
      "patchImageDocumentInput",
      "imageDocumentUpdateInput",
      "imageDocumentUpdateOutput"
    ],
    validatorRoots: [
      "imageDocumentData",
      "imageDocumentResponse",
      "imageDocumentListItem",
      "imageDocumentListOutput",
      "patchImageDocumentInput",
      "imageDocumentUpdateInput",
      "imageDocumentUpdateOutput"
    ]
  },
  {
    id: "jsscript",
    module: jsScripts as unknown as Record<string, unknown>,
    codecRoots: [
      "jsScriptDocument",
      "jsScriptResponse",
      "jsScriptListItem",
      "jsScriptListOutput",
      "patchJsScriptInput",
      "jsScriptUpdateInput",
      "jsScriptUpdateOutput"
    ],
    validatorRoots: [
      "jsScriptDocument",
      "jsScriptResponse",
      "jsScriptListItem",
      "jsScriptListOutput",
      "patchJsScriptInput",
      "jsScriptUpdateInput",
      "jsScriptUpdateOutput"
    ]
  },
  {
    id: "application",
    module: applications as unknown as Record<string, unknown>,
    codecRoots: [
      "applicationDocument",
      "applicationResponse",
      "applicationListItem",
      "applicationListOutput",
      "patchApplicationInput",
      "applicationUpdateInput",
      "applicationUpdateOutput"
    ],
    validatorRoots: [
      "applicationDocument",
      "applicationResponse",
      "applicationListItem",
      "applicationListOutput",
      "patchApplicationInput",
      "applicationUpdateInput",
      "applicationUpdateOutput"
    ]
  }
];

function syncFile(filePath: string, expected: string, check: boolean, drift: string[]): void {
  let current: string | undefined;
  try {
    current = readFileSync(filePath, "utf8");
  } catch {
    current = undefined;
  }
  if (check) {
    if (current !== expected) drift.push(filePath);
    return;
  }
  if (current !== expected) {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, expected, "utf8");
    console.log(`wrote ${filePath}`);
  }
}

// The editor also accepts sparse legacy documents. Generate the checks for
// present fields without applying defaults or discarding extension keys.
function storyboardFields(walk: WalkResult): string {
  const nested = ["StoryboardShotCamera", "StoryboardDocumentDirectorModel", "ClipEditModel"];
  const tables = [...nested, "StoryboardDocument", "StoryboardShot"].map((name) => {
    const struct = walk.structs.find((entry) => entry.name === name);
    if (!struct) {
      throw new Error(`Missing ${name} in storyboard IR`);
    }
    const choiceArrays: string[] = [];
    const rows = struct.fields.map((field) => {
      const type = field.typeNode;
      let kind: string;
      let values: string[] = [];
      switch (type.kind) {
        case "string":
          kind = "String";
          if (type.literal !== undefined) {
            values = [type.literal];
          }
          break;
        case "enum": {
          kind = "String";
          const choices = walk.enums.find((entry) => entry.name === type.name);
          if (!choices) {
            throw new Error(`Missing enum ${type.name}`);
          }
          values = choices.entries.map((entry) => entry.jsonValue);
          break;
        }
        case "number": kind = "Number"; break;
        case "boolean": kind = "Boolean"; break;
        case "struct": kind = "Object"; break;
        case "array":
          if (type.element.kind === "string") {
            kind = "Strings";
          } else if (type.element.kind === "struct") {
            kind = "Objects";
          } else {
            throw new Error(`Unsupported array ${name}.${field.jsonKey}`);
          }
          break;
        default: throw new Error(`Unsupported field ${name}.${field.jsonKey}`);
      }
      for (const constraint of Object.keys(field.constraints)) {
        if (constraint !== "maxLength" || type.kind !== "array") {
          throw new Error(`Unsupported ${constraint} on ${name}.${field.jsonKey}`);
        }
      }
      let choicesExpr = "{}";
      if (values.length > 0) {
        const arrayName = `${name}_${field.jsonKey}_choices`;
        const choices = values.map((value) => JSON.stringify(value)).join(", ");
        choiceArrays.push(`inline constexpr std::string_view ${arrayName}[] = {${choices}};`);
        choicesExpr = arrayName;
      }
      const members = type.kind === "struct" && nested.includes(type.name) ? `, ${type.name}` : "";
      return `    {${JSON.stringify(field.jsonKey)}, Kind::${kind}, ${!field.optional && !field.hasDefault}, ${field.nullable}, ${field.constraints.maxLength ?? -1}, ${choicesExpr}${members}},`;
    });
    return `${choiceArrays.length > 0 ? `${choiceArrays.join("\n")}\n` : ""}inline constexpr Field ${name}[] = {\n${rows.join("\n")}\n};`;
  });
  return `// Generated by packages/protocol/scripts/generate-protocol-cpp.ts. Do not edit.
#pragma once
#include <span>
#include <string_view>

namespace nodetool::document_cores::storyboard::schema {
enum class Kind { String, Number, Boolean, Object, Strings, Objects };
struct Field {
    std::string_view name;
    Kind kind;
    bool required;
    bool nullable;
    int maxLength;
    std::span<const std::string_view> choices{};
    std::span<const Field> members{};
};

${tables.join("\n\n")}
} // namespace nodetool::document_cores::storyboard::schema
`;
}

function main(): void {
  const check = process.argv.includes("--check");
  const drift: string[] = [];

  for (const domain of PROTOCOL_CPP_DOMAINS) {
    const ns = `nodetool::protocol::${domain.id}`;
    const sourceLabel = `packages/protocol/scripts/generate-protocol-cpp.ts (${domain.id})`;

    // 1. Typed C++20 structs + nlohmann::json codecs via shared zod-cpp-ir + portable emitter.
    const roots = domain.codecRoots.map((name) => {
      const schema = domain.module[name];
      if (!schema) throw new Error(`Missing schema ${domain.id}.${name}`);
      return { name, schema };
    });
    const nameMap = buildNameMapFromModules([domain.module, ...(domain.extraNameModules ?? [])]);
    const walk = walkZodSchema(roots, { namedSchemas: nameMap, unwrapPreprocess: true });
    if (walk.findings.length > 0) {
      throw new Error(
        `Unsupported Zod constructs in ${domain.id}:\n` +
          walk.findings.map((f) => `  - ${f.path}: ${f.kind} (${f.detail})`).join("\n")
      );
    }

    if (domain.id === "storyboards") {
      syncFile(join(REPO_ROOT, "native/document-cores/storyboard/generated_fields.h"), storyboardFields(walk), check, drift);
    }

    const typesHeaderName = `${domain.id}_types.h`;
    const codecsHeaderName = `${domain.id}_codecs.h`;
    const reflectionHeaderName = `${domain.id}_reflection.h`;

    const portable = emitPortableCpp(walk, {
      headerFileName: typesHeaderName,
      codecHeaderFileName: codecsHeaderName,
      reflectionFileName: reflectionHeaderName,
      namespaceName: ns,
      sourceLabel,
      regenerateCommand: REGEN_CMD,
      validationPolicy: `Use ${domain.id}_validators.h for strict Zod-compatible validation before decoding.`
    });

    // Rewrite local includes in generated .cpp/.h so headers live under <nodetool/protocol/generated/...>.
    const fixedCodecHeader = portable.codecHeader.replace(
      `#include "${typesHeaderName}"`,
      `#include <nodetool/protocol/generated/${typesHeaderName}>`
    );
    const fixedCodecSource = portable.source.replace(
      `#include "${codecsHeaderName}"`,
      `#include <nodetool/protocol/generated/${codecsHeaderName}>`
    );

    syncFile(join(INCLUDE_DIR, typesHeaderName), portable.header, check, drift);
    syncFile(join(INCLUDE_DIR, codecsHeaderName), fixedCodecHeader, check, drift);
    syncFile(join(SRC_DIR, `${domain.id}_codecs.cpp`), fixedCodecSource, check, drift);

    // 2. Strict C++20 Zod-compatible validators.
    const validatorsHeaderName = `${domain.id}_validators.h`;
    const validators = emitCppValidators(domain.module, domain.validatorRoots, {
      headerFileName: validatorsHeaderName,
      namespaceName: ns,
      sourceLabel,
      regenerateCommand: REGEN_CMD
    });

    syncFile(join(INCLUDE_DIR, validatorsHeaderName), validators.header, check, drift);
    syncFile(join(SRC_DIR, `${domain.id}_validators.cpp`), validators.source, check, drift);
  }

  if (drift.length > 0) {
    console.error(
      `Generated native/protocol C++ files are out of date. Run \`${REGEN_CMD}\`:\n` +
        drift.join("\n")
    );
    process.exit(1);
  }
  if (check) {
    console.log("native/protocol generated C++ files are up to date.");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
