/**
 * Generates typed C++20/Qt6 structs (`fromJson`/`toJson` + `QJsonObject extras`
 * + `immer` persistent containers) directly from Zod v4 schemas for
 * `native/node-editor`.
 *
 * Uses the shared Zod-to-C++ engine in `./zod-to-cpp.ts`.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import * as workflowsModule from "../src/api-schemas/workflows.js";
import * as nodesModule from "../src/api-schemas/nodes.js";
import * as messagesModule from "../src/messages.js";
import * as runTraceModule from "../src/run-trace.js";
import * as exampleNeedsModule from "../src/example-needs.js";
import * as missingPackModule from "../src/missing-pack.js";
import * as missingRuntimeModule from "../src/missing-runtime-package.js";
import {
  buildNameMapFromModules,
  generateFromSchemas,
  syncGeneratedArtifacts,
  walkZodSchema,
  type CodegenConfig,
  type WalkResult
} from "./zod-to-cpp.js";

export const NODE_EDITOR_INLINE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  GraphNode: ["id", "type", "parent_id", "ui_properties", "data"],
  WorkflowResponse: ["id", "name", "graph", "etag", "schema_version"]
};

export const NODE_EDITOR_CODEGEN_CONFIG: CodegenConfig = {
  namespace: "nodetool::node_editor::schema",
  headerFileName: "NodeEditorSchema.h",
  sourceFileName: "NodeEditorSchema.cpp",
  getterCheckFileName: "NodeEditorGetterCheck.h",
  sourceOfTruth:
    "packages/protocol/src/api-schemas/{workflows,nodes}.ts, packages/protocol/src/{messages,run-trace}.ts",
  regenerateCommand: "generate:node-editor-cpp",
  inlineFields: NODE_EDITOR_INLINE_FIELDS,
  rowsFields: {
    Graph: ["nodes", "edges"]
  },
  typedRecords: true,
  rootDocumentAlias: {
    structName: "WorkflowResponse",
    documentAlias: "Document",
    rootAlias: "Root"
  }
};

/** Client validation coverage for each skipped Zod `.refine`/`.superRefine` (D16). */
export const NODE_EDITOR_REFINEMENT_CLIENTS: Readonly<Record<string, string>> = {
  "TraceRecord.trace_id#1": "server-only: server mints and validates nonzero OTel trace ids",
  "TraceRecord.span_id#1": "server-only: server mints and validates nonzero OTel span ids",
  "TraceRecord.parent_span_id#1": "server-only: server mints and validates nonzero OTel span ids",
  "RunTraceRegistration.trace_id#1": "server-only: server mints and validates nonzero OTel trace ids",
  "RunTraceRegistration.root_span_id#1": "server-only: server mints and validates nonzero OTel span ids"
};

export function buildNodeEditorNameMap(): Map<unknown, string> {
  const map = buildNameMapFromModules(
    [
      workflowsModule as Record<string, unknown>,
      nodesModule as Record<string, unknown>,
      messagesModule as Record<string, unknown>,
      runTraceModule as Record<string, unknown>,
      exampleNeedsModule as Record<string, unknown>,
      missingPackModule as Record<string, unknown>,
      missingRuntimeModule as Record<string, unknown>
    ],
    true
  );
  // Explicit canonical C++ names for aliased or disambiguated root schemas.
  map.set(workflowsModule.dynamicOutputTypeMetadata, "PropertyTypeMetadata");
  map.set(nodesModule.fullNodeMetadataSchema, "NodeMetadata");
  map.set(workflowsModule.versionResponse, "WorkflowVersionResponse");
  return map;
}

export function getNodeEditorRootSchemas(): Array<{ name: string; schema: unknown }> {
  return [
    // Workflow document & graph
    { name: "WorkflowResponse", schema: workflowsModule.workflowResponse },
    { name: "Graph", schema: workflowsModule.graph },
    { name: "WorkflowInterfaceV1", schema: workflowsModule.workflowInterfaceV1 },
    { name: "WorkflowVersionResponse", schema: workflowsModule.versionResponse },
    // Node catalog metadata
    { name: "NodeMetadata", schema: nodesModule.fullNodeMetadataSchema },
    // Execution & streaming messages
    { name: "JobUpdate", schema: messagesModule.jobUpdateSchema },
    { name: "NodeUpdate", schema: messagesModule.nodeUpdateSchema },
    { name: "EdgeUpdate", schema: messagesModule.edgeUpdateSchema },
    { name: "NodeProgress", schema: messagesModule.nodeProgressSchema },
    { name: "OutputUpdate", schema: messagesModule.outputUpdateSchema },
    { name: "SaveUpdate", schema: messagesModule.saveUpdateSchema },
    { name: "GenerationComplete", schema: messagesModule.generationCompleteSchema },
    { name: "LogUpdate", schema: messagesModule.logUpdateSchema },
    { name: "Notification", schema: messagesModule.notificationSchema },
    { name: "ErrorMessage", schema: messagesModule.errorMessageSchema },
    { name: "WireChunk", schema: messagesModule.wireChunkSchema },
    { name: "Prediction", schema: messagesModule.predictionSchema },
    { name: "ProviderCallFailed", schema: messagesModule.providerCallFailedSchema },
    // Run trace records
    { name: "TraceRecord", schema: runTraceModule.traceRecordSchema },
    { name: "RunTraceRegistration", schema: runTraceModule.runTraceRegistrationSchema },
    { name: "StoredRunTraceUpdate", schema: runTraceModule.storedRunTraceUpdateSchema }
  ];
}

export function auditNodeEditorSchemas(): WalkResult {
  return walkZodSchema(getNodeEditorRootSchemas(), {
    namedSchemas: buildNodeEditorNameMap(),
    refinementClients: NODE_EDITOR_REFINEMENT_CLIENTS,
    config: NODE_EDITOR_CODEGEN_CONFIG
  });
}

export function getDefaultOutputDir(): string {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  return resolve(scriptDir, "../../../native/node-editor/src/model/generated");
}

function runCli(): void {
  const check = process.argv.includes("--check");
  const auditOnly = process.argv.includes("--audit");

  if (auditOnly) {
    const result = auditNodeEditorSchemas();
    console.log(
      `Found ${result.findings.length} unannotated blocking node(s) and ${result.skippedRefinements.length} skipped refinement(s):`
    );
    for (const [i, f] of result.findings.entries()) {
      console.log(`  ${i + 1}. [${f.kind}] ${f.path} (${f.schemaName}, def=${f.defType}): ${f.detail}`);
    }
    if (result.findings.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  const files = generateFromSchemas(getNodeEditorRootSchemas(), {
    namedSchemas: buildNodeEditorNameMap(),
    refinementClients: NODE_EDITOR_REFINEMENT_CLIENTS,
    config: NODE_EDITOR_CODEGEN_CONFIG
  });

  syncGeneratedArtifacts(files, getDefaultOutputDir(), check, NODE_EDITOR_CODEGEN_CONFIG);
}

const entryPoint = process.argv[1];
if (entryPoint && pathToFileURL(resolve(entryPoint)).href === import.meta.url) {
  runCli();
}

export const ZOD_RUNTIME_MARKER = typeof z.object;
