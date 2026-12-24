/**
 * Generic `rows.get` / `rows.list` / `rows.write` implementations for T6 row
 * operations in `packages/daemon-store`: settings, tool rules, threads,
 * projects, entities, and asset metadata/property updates.
 *
 * Keeps clean fallback to legacy RPCs when `store.generic.v1` is not
 * advertised or when an unsent request hits a `missing_capability` reconnect
 * downgrade (never falling back on `offline` / `outcome_unknown`).
 */
import { ENTITY_METADATA_KEY, getAssetFileName, isRecord, readEntityMarker } from "@nodetool-ai/protocol";
import type { Entity } from "@nodetool-ai/protocol";
import type {
  AssetRow,
  ProjectRow,
  SettingRow,
  ThreadRow
} from "@nodetool-ai/protocol/api-schemas/host.js";
import type { AssetSearchResult, ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";

import type { DaemonStoreFiles } from "./assets.js";
import { STORE_GENERIC_CAPABILITY } from "./document-writer.js";
import { safeRelativeKeyPath } from "./script-file.js";
import {
  codeOf,
  detailsOf,
  orNull,
  payloadRow,
  removed,
  text,
  textOrNull,
  trusted,
  type DaemonCall,
  type DaemonReply,
  type Row
} from "./wire.js";

const CHAT_TOOL_RULES_KEY = "CHAT_TOOL_RULES";
const TOOL_RULES_DESCRIPTION = "Tools that run in chat without asking";
const MAX_RULE_KEY_LENGTH = 256;
const MAX_IN_VALUES = 200;
const MAX_SETTING_CAS_ATTEMPTS = 3;
const PROJECTS_CREATE_CAPABILITY = "projects.create.v1";
const PROJECTS_WRITE_CAPABILITY = "projects.write.v1";
const SQL_CAPABILITY = "sql.v1";

const PROJECT_CASCADE_DOCUMENTS: ReadonlyArray<{
  table: string;
  type: string;
  children: ReadonlyArray<readonly [string, string]>;
}> = [
  { table: "storyboards", type: "storyboard", children: [["storyboard_versions", "storyboard_id"]] },
  { table: "scripts", type: "script", children: [["script_versions", "script_id"]] },
  { table: "timeline_sequences", type: "timeline", children: [["timeline_sequence_versions", "timeline_id"]] },
  { table: "image_documents", type: "sketch", children: [["image_document_versions", "image_document_id"]] },
  {
    table: "applications",
    type: "application",
    children: [
      ["app_instances", "application_id"],
      ["application_versions", "application_id"],
      ["application_invocations", "application_id"],
      ["application_budgets", "application_id"],
      ["application_deployments", "application_id"]
    ]
  },
  { table: "js_scripts", type: "jsscript", children: [["js_script_versions", "js_script_id"]] }
];

const PROJECT_CASCADE_TABLES: readonly string[] = [
  "storyboards",
  "scripts",
  "timeline_sequences",
  "image_documents",
  "applications",
  "js_scripts",
  "games",
  "nodetool_assets",
  "nodetool_workflows",
  "nodetool_threads",
  "nodetool_jobs",
  "nodetool_workspaces",
  "nodetool_predictions",
  "project_blobs",
  "project_workspace_hashes",
  "transfer_placements",
  "transferred_conversations",
  "revision_set_files",
  "revision_set_workspace_files",
  "revision_set_entries",
  "revision_sets",
  "cloud_receives",
  "cloud_sends",
  "cloud_link_files",
  "cloud_link_workspace_files",
  "cloud_link_documents",
  "cloud_links"
];

/**
 * Secret keys from `packages/config/src/setting-catalog.ts` (`isSecret: true`).
 * Generic reads of `nodetool_settings` mask these keys to `null` so secret
 * rows never leak through `getSetting` or `listSettings` (D6).
 */
export const DEFAULT_SECRET_SETTING_KEYS: ReadonlySet<string> = new Set([
  "COMFY_WORKER_TOKEN",
  "LMSTUDIO_API_KEY",
  "WAN2GP_MCP_TOKEN",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "REQUESTY_API_KEY",
  "OPPER_API_KEY",
  "CHEAPER_INFERENCE_API_KEY",
  "API_ROUTE_API_KEY",
  "RUNCRATE_API_KEY",
  "STANDARDCOMPUTE_API_KEY",
  "UBERLLM_API_KEY",
  "MORSE_API_KEY",
  "ATLARA_API_KEY",
  "BF16_API_KEY",
  "ANTHROPIC_API_KEY",
  "DASHSCOPE_API_KEY",
  "BYTEPLUS_ARK_API_KEY",
  "CEREBRAS_API_KEY",
  "GMI_API_KEY",
  "EVOLINK_API_KEY",
  "META_API_KEY",
  "TOGETHER_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_ENDPOINT",
  "AZURE_OPENAI_DEPLOYMENTS",
  "BEDROCK_ACCESS_KEY_ID",
  "BEDROCK_SECRET_ACCESS_KEY",
  "BEDROCK_SESSION_TOKEN",
  "BEDROCK_REGION",
  "GROQ_API_KEY",
  "ZAI_API_KEY",
  "MISTRAL_API_KEY",
  "KIMI_API_KEY",
  "SARVAM_API_KEY",
  "MINIMAX_API_KEY",
  "AKI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_VERTEX_CREDENTIALS",
  "GOOGLE_VERTEX_API_KEY",
  "GOOGLE_MAIL_USER",
  "GOOGLE_APP_PASSWORD",
  "HF_TOKEN",
  "COHERE_API_KEY",
  "JINA_API_KEY",
  "VOYAGE_API_KEY",
  "ASSETFEED_API_KEY",
  "LLAMA_API_KEY",
  "REPLICATE_API_TOKEN",
  "ELEVENLABS_API_KEY",
  "DEEPGRAM_API_KEY",
  "ASSEMBLYAI_API_KEY",
  "FAL_API_KEY",
  "SERPAPI_API_KEY",
  "APIFY_API_TOKEN",
  "APIFY_API_KEY",
  "BRAVE_API_KEY",
  "OPENVERSE_CLIENT_ID",
  "OPENVERSE_CLIENT_SECRET",
  "BROWSER_URL",
  "RUNPOD_API_KEY",
  "VAST_API_KEY",
  "VERDA_CLIENT_ID",
  "VERDA_CLIENT_SECRET",
  "NODE_SUPABASE_KEY",
  "DATA_FOR_SEO_LOGIN",
  "DATA_FOR_SEO_PASSWORD",
  "TRACELOOP_API_KEY",
  "KIE_API_KEY",
  "COMFY_API_KEY",
  "TOPAZ_API_KEY",
  "REVE_API_KEY",
  "ATLASCLOUD_API_KEY",
  "HIGGSFIELD_API_KEY_ID",
  "HIGGSFIELD_API_KEY_SECRET",
  "USEAPI_API_TOKEN",
  "VGENV_API_KEY",
  "KLING_API_KEY",
  "BFL_API_KEY",
  "GIKY_API_KEY",
  "TOAPIS_API_KEY",
  "STUDIOROUTER_API_KEY",
  "MESHY_API_KEY",
  "RODIN_API_KEY",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "SERVER_AUTH_TOKEN"
]);

const ENTITY_KINDS = new Set(["character", "location", "style", "prop"]);
const GENERIC_CAPABILITIES = [STORE_GENERIC_CAPABILITY] as const;
const MAX_ASSET_FILE_STEM = 100;
const MAX_ASSET_FILE_SUFFIX = 100_000;
const MAX_ASSET_RENAME_ATTEMPTS = 8;
const LEGACY_ASSET_PAGE_SIZE = 10_000;
const MAX_LEGACY_PAGES_PER_FOLDER = 1000;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
const utf8Encoder = new TextEncoder();

function assetFileExtension(contentType: string): string {
  const fileName = getAssetFileName("x", contentType);
  const dot = fileName.lastIndexOf(".");
  return dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : "bin";
}

function projectAssetFileStem(name: string, contentType: string): string {
  const extension = assetFileExtension(contentType);
  let cleaned = name
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex -- stripping control chars for portable filenames
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, " ")
    .trim();
  const dot = cleaned.lastIndexOf(".");
  if (dot > 0) {
    const carried = cleaned.slice(dot + 1).toLowerCase();
    if (carried === extension || (extension === "jpg" && carried === "jpeg")) {
      cleaned = cleaned.slice(0, dot);
    }
  }
  const stem = Array.from(cleaned.replace(/\s+/g, "-").replace(/^[.-]+/, ""))
    .slice(0, MAX_ASSET_FILE_STEM)
    .join("")
    .replace(/[.-]+$/, "");
  if (!stem) return "asset";
  const firstDot = stem.indexOf(".");
  const head = firstDot === -1 ? stem : stem.slice(0, firstDot);
  return WINDOWS_RESERVED.test(head) ? `${head}-file${stem.slice(head.length)}` : stem;
}

function splitAssetPath(path: string): { directory: string; stem: string; extension: string } {
  const slash = path.lastIndexOf("/");
  const directory = slash >= 0 ? path.slice(0, slash) : "";
  const fileName = path.slice(slash + 1);
  const dot = fileName.lastIndexOf(".");
  return dot > 0
    ? { directory, stem: fileName.slice(0, dot), extension: fileName.slice(dot + 1) }
    : { directory, stem: fileName, extension: "" };
}

function isAbsoluteFolderPath(rawPath: string): boolean {
  if (!rawPath) return false;
  if (rawPath.startsWith("/")) return true;
  if (/^[a-zA-Z]:[\\/]/.test(rawPath)) return true;
  if (rawPath.startsWith("\\\\")) return true;
  return false;
}

function joinFolderPath(folder: string, parts: readonly string[]): string {
  const sep = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  const trimmed = folder.replace(/[\\/]+$/, "");
  return parts.length > 0 ? `${trimmed}${sep}${parts.join(sep)}` : trimmed;
}

function projectFolderPathOf(proj: Row): string {
  if (isRecord(proj.folder)) {
    const rawPath = typeof proj.folder.path === "string" ? proj.folder.path : "";
    if (!rawPath || !isAbsoluteFolderPath(rawPath)) return "";
    if (proj.folder.is_accessible !== true) {
      throw Object.assign(new Error(`the folder of the project is not available: ${rawPath}`), {
        code: "not_found",
        details: { subject: "folder" }
      });
    }
    return rawPath;
  }
  if (text(proj, "workspace_id")) {
    throw Object.assign(new Error("the folder of the project is not available: workspace row missing"), {
      code: "not_found",
      details: { subject: "folder" }
    });
  }
  return "";
}

function answeredProject(ownerId: string, projectId: string): string {
  if (!projectId || projectId === "default") return `personal:${ownerId}`;
  return projectId;
}

function nextIsoAfter(previous: string, now: () => Date): string {
  const nowMs = now().getTime();
  const prevMs = Date.parse(previous);
  let nextMs = Number.isFinite(prevMs) && prevMs >= nowMs ? prevMs + 1 : nowMs;
  let iso = new Date(nextMs).toISOString();
  if (previous && iso <= previous) {
    nextMs = Math.floor(prevMs / 1000) * 1000 + 1000;
    iso = new Date(nextMs).toISOString();
  }
  return iso;
}

function validationError(message: string): Error {
  return Object.assign(new Error(message), { code: "validation" });
}

function notFoundError(message: string): Error {
  return Object.assign(new Error(message), { code: "not_found" });
}

function norm(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function assetIdOf(uri: unknown): string {
  const path = String(uri ?? "").replace(/^asset:\/\//, "").split(/[?#]/)[0] ?? "";
  return (path.split("/").pop() ?? "").replace(/\.[A-Za-z0-9]+$/, "");
}

function parseJsonObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return isRecord(value) ? value : null;
}

async function sha256Hex(textValue: string): Promise<string> {
  const bytes = utf8Encoder.encode(textValue);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseToolRuleKeys(raw: string | null): string[] {
  if (!raw || raw.startsWith("\uFEFF")) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const keys: string[] = [];
  for (const item of parsed) {
    if (typeof item !== "string") continue;
    if (item.length === 0 || item.length > MAX_RULE_KEY_LENGTH) continue;
    if (!keys.includes(item)) keys.push(item);
  }
  return keys;
}

function systemEntityRefusalMessage(asset: Row, fallbackId: string): string | null {
  const metadata = parseJsonObject(asset.metadata);
  const rawMarker = metadata ? metadata[ENTITY_METADATA_KEY] : null;
  if (!isRecord(rawMarker) || rawMarker.system !== true) return null;
  const label = text(asset, "name") || text(asset, "id") || fallbackId;
  return `"${label}" is a shipped style preset and cannot be changed. Use "Add your own style" to make an editable copy.`;
}

function alwaysAllowOf(reply: DaemonReply): string[] {
  const body = isRecord(reply.payload) ? reply.payload : isRecord(reply.result) ? reply.result : null;
  const list = body && Array.isArray(body.alwaysAllow) ? body.alwaysAllow : [];
  return list.filter((entry): entry is string => typeof entry === "string");
}

export interface GenericRowOpsContext {
  call: DaemonCall;
  ownerId: string;
  newId: () => string;
  now: () => Date;
  files?: DaemonStoreFiles;
  supports: (capability: string) => boolean;
  secretSettingKeys?: ReadonlySet<string>;
  row: (kind: string, id: string | null | undefined) => Promise<Row | null>;
  list: (kind: string, query: Record<string, unknown>, cursor?: string | null) => Promise<{ rows: Row[]; next: string | null }>;
  scoped: (kind: string, projectId: string | null | undefined, query?: Record<string, unknown>) => Record<string, unknown>;
  pageOf: (reply: DaemonReply) => { rows: Row[]; next: string | null };
  entityFromRow: (asset: unknown) => Entity | null;
}

export type GenericRowOpsMethods = Pick<
  ProcessingContextModelInterfaces,
  | "getSetting"
  | "listSettings"
  | "setSetting"
  | "listToolRules"
  | "setToolRule"
  | "createThread"
  | "updateThread"
  | "deleteThread"
  | "createProject"
  | "updateProject"
  | "deleteProject"
  | "upsertEntity"
  | "updateEntity"
  | "deleteEntity"
  | "updateAsset"
  | "createMessage"
  | "createHostMessage"
> & {
  searchAssets: NonNullable<ProcessingContextModelInterfaces["searchAssets"]>;
};

export function createGenericRowOps(ctx: GenericRowOpsContext): GenericRowOpsMethods {
  const { call, ownerId, newId, now, supports, row, list, scoped, pageOf, entityFromRow } = ctx;
  const secretKeys = ctx.secretSettingKeys
    ? new Set([...DEFAULT_SECRET_SETTING_KEYS, ...ctx.secretSettingKeys])
    : DEFAULT_SECRET_SETTING_KEYS;

  const canUseGeneric = (): boolean => supports(STORE_GENERIC_CAPABILITY);

  const genericList = async (
    kind: string,
    where: readonly Row[],
    limit = 1000,
    cursor?: string | null
  ): Promise<{ rows: Row[]; next: string | null }> => {
    const params: Row = { kind, where: [...where], limit };
    if (cursor) params.cursor = cursor;
    return pageOf(await call("rows.list", params, undefined, { requireCapabilities: GENERIC_CAPABILITIES }));
  };

  const genericWrite = async (
    ops: readonly Row[],
    events: readonly Row[],
    fileOps: readonly Row[] = []
  ): Promise<Row[]> => {
    const mutationId = newId();
    const body: Row = { mutationId, ops: [...ops] };
    if (events.length > 0) body.events = [...events];
    if (fileOps.length > 0) body.files = [...fileOps];
    const reply = await call("rows.write", { mutationId }, body, {
      requireCapabilities: GENERIC_CAPABILITIES
    });
    const payload = payloadRow(reply);
    const results = payload && Array.isArray(payload.results) ? payload.results : [];
    return results.filter(isRecord);
  };

  const resolveProjectFolderPath = async (targetProjectId: string): Promise<string> => {
    const effectiveId = answeredProject(ownerId, targetProjectId);
    let proj = await row("project", effectiveId);
    if (!proj && effectiveId === `personal:${ownerId}`) {
      const page = await list("project", {});
      proj = page.rows.find((entry) => text(entry, "kind") === "personal") ?? null;
    }
    return proj ? projectFolderPathOf(proj) : "";
  };

  const ensurePersonalProject = async (): Promise<void> => {
    const personalId = `personal:${ownerId}`;
    const existing = await row("project", personalId);
    if (existing) return;
    const page = await genericList("project", [{ column: "kind", op: "=", value: "personal" }], 1);
    if (page.rows.length > 0) return;
    const nowIso = now().toISOString();
    try {
      await genericWrite(
        [
          {
            put: "project",
            values: {
              id: personalId,
              user_id: ownerId,
              name: "Personal",
              kind: "personal",
              created_at: nowIso,
              updated_at: nowIso
            }
          }
        ],
        [
          {
            kind: "project",
            id: personalId,
            projectId: personalId,
            change: "created",
            revision: { updatedAt: nowIso }
          }
        ]
      );
    } catch (error) {
      if (codeOf(error) !== "conflict") throw error;
    }
  };

  const guardProjectActive = async (projectId: string): Promise<void> => {
    if (!projectId || projectId === "default") return;
    if (projectId === `personal:${ownerId}`) {
      await ensurePersonalProject();
      return;
    }
    const proj = await row("project", projectId);
    if (!proj) throw notFoundError("Project not found");
    if (textOrNull(proj, "deleted_at")) throw new Error("Project has been deleted");
  };

  // ── Settings & Tool Rules ─────────────────────────────────────────────────

  const legacySettingValues = async (keys: readonly string[]): Promise<Map<string, string | null>> => {
    const body = (await call("settings.get", {}, { keys })).payload;
    const values = isRecord(body) && isRecord(body.settings) ? body.settings : {};
    return new Map(keys.map((key) => [key, textOrNull(values, key) || null]));
  };

  const findSettingRow = async (key: string): Promise<Row | null> => {
    const page = await genericList("setting", [{ column: "key", op: "=", value: key }], 1);
    return page.rows[0] ?? null;
  };

  const upsertSettingGeneric = async (
    key: string,
    value: string,
    descriptionOverride?: string
  ): Promise<void> => {
    for (let attempt = 0; attempt < MAX_SETTING_CAS_ATTEMPTS; attempt += 1) {
      const existing = await findSettingRow(key);
      if (existing) {
        const storedUpdatedAt = text(existing, "updated_at");
        const nextIso = nextIsoAfter(storedUpdatedAt, now);
        try {
          await genericWrite(
            [
              {
                patch: "setting",
                id: text(existing, "id"),
                expect: { updated_at: storedUpdatedAt },
                set: {
                  value,
                  description: descriptionOverride ?? text(existing, "description"),
                  updated_at: nextIso
                }
              }
            ],
            [{ kind: "setting", id: key, change: "updated" }]
          );
          return;
        } catch (error) {
          if (codeOf(error) === "conflict" && attempt + 1 < MAX_SETTING_CAS_ATTEMPTS) continue;
          throw error;
        }
      } else {
        const nowIso = now().toISOString();
        try {
          await genericWrite(
            [
              {
                put: "setting",
                values: {
                  id: newId(),
                  user_id: ownerId,
                  key,
                  value,
                  description: descriptionOverride ?? "",
                  created_at: nowIso,
                  updated_at: nowIso
                }
              }
            ],
            [{ kind: "setting", id: key, change: "updated" }]
          );
          return;
        } catch (error) {
          if (codeOf(error) === "conflict" && attempt + 1 < MAX_SETTING_CAS_ATTEMPTS) continue;
          throw error;
        }
      }
    }
  };

  const getSetting: NonNullable<GenericRowOpsMethods["getSetting"]> = async ({ key }) => {
    if (!canUseGeneric()) {
      return (await legacySettingValues([key])).get(key) ?? null;
    }
    if (secretKeys.has(key)) return null;
    try {
      const found = await findSettingRow(key);
      return found ? textOrNull(found, "value") || null : null;
    } catch (error) {
      if (codeOf(error) === "missing_capability") {
        return (await legacySettingValues([key])).get(key) ?? null;
      }
      throw error;
    }
  };

  const listSettingsLegacy = async (keys?: string[]): Promise<SettingRow[]> => {
    if (keys) {
      const values = await legacySettingValues([...new Set(keys)]);
      return [...values]
        .filter((entry): entry is [string, string] => entry[1] !== null)
        .map(([key, value]): SettingRow => ({ key, value, description: "", updated_at: null }));
    }
    const body = (await call("settings.list", {})).payload;
    const settings = isRecord(body) && Array.isArray(body.settings) ? body.settings.filter(isRecord) : [];
    return settings.map((entry): SettingRow => ({
      key: text(entry, "env_var"),
      value: entry.is_secret ? null : textOrNull(entry, "value"),
      description: text(entry, "description"),
      updated_at: textOrNull(entry, "updated_at")
    }));
  };

  const listSettings: NonNullable<GenericRowOpsMethods["listSettings"]> = async ({ keys }) => {
    if (!canUseGeneric()) return listSettingsLegacy(keys);
    try {
      if (keys) {
        const distinct = [...new Set(keys)];
        const visible = distinct.filter((key) => !secretKeys.has(key));
        if (visible.length === 0) return [];
        const byKey = new Map<string, string>();
        for (let i = 0; i < visible.length; i += MAX_IN_VALUES) {
          const chunk = visible.slice(i, i + MAX_IN_VALUES);
          const page = await genericList("setting", [{ column: "key", op: "in", value: chunk }], 1000);
          for (const entry of page.rows) {
            const k = text(entry, "key");
            const v = textOrNull(entry, "value");
            if (k && v) byKey.set(k, v);
          }
        }
        const out: SettingRow[] = [];
        for (const key of visible) {
          const value = byKey.get(key);
          if (value !== undefined) {
            out.push({ key, value, description: "", updated_at: null });
          }
        }
        return out;
      }
      const rows: Row[] = [];
      let cursor: string | null = null;
      do {
        const page = await genericList("setting", [], 1000, cursor);
        rows.push(...page.rows);
        cursor = page.next;
      } while (cursor);
      return rows.map((entry): SettingRow => {
        const key = text(entry, "key");
        return {
          key,
          value: secretKeys.has(key) ? null : textOrNull(entry, "value"),
          description: text(entry, "description"),
          updated_at: textOrNull(entry, "updated_at")
        };
      });
    } catch (error) {
      if (codeOf(error) === "missing_capability") return listSettingsLegacy(keys);
      throw error;
    }
  };

  const setSetting: NonNullable<GenericRowOpsMethods["setSetting"]> = async ({ key, value }) => {
    if (!canUseGeneric()) {
      await call("settings.update", {}, { settings: { [key]: value } });
      return;
    }
    try {
      await upsertSettingGeneric(key, value);
    } catch (error) {
      if (codeOf(error) === "missing_capability") {
        await call("settings.update", {}, { settings: { [key]: value } });
        return;
      }
      throw error;
    }
  };

  const listToolRules: NonNullable<GenericRowOpsMethods["listToolRules"]> = async () => {
    if (!canUseGeneric()) {
      return alwaysAllowOf(await call("settings.toolRules", {}, {}));
    }
    try {
      const found = await findSettingRow(CHAT_TOOL_RULES_KEY);
      const keys = parseToolRuleKeys(found ? textOrNull(found, "value") : null);
      keys.sort();
      return keys;
    } catch (error) {
      if (codeOf(error) === "missing_capability") {
        return alwaysAllowOf(await call("settings.toolRules", {}, {}));
      }
      throw error;
    }
  };

  const setToolRule: NonNullable<GenericRowOpsMethods["setToolRule"]> = async ({ name, rule }) => {
    if (!canUseGeneric()) {
      return alwaysAllowOf(await call("settings.setToolRule", {}, { name, rule }));
    }
    if (
      typeof name !== "string" ||
      name.length < 1 ||
      name.length > MAX_RULE_KEY_LENGTH ||
      (rule !== "always_allow" && rule !== "ask")
    ) {
      throw validationError("The input of documents.settings.setToolRule is invalid");
    }
    try {
      for (let attempt = 0; attempt < MAX_SETTING_CAS_ATTEMPTS; attempt += 1) {
        const found = await findSettingRow(CHAT_TOOL_RULES_KEY);
        const keys = parseToolRuleKeys(found ? textOrNull(found, "value") : null);
        const index = keys.indexOf(name);
        const had = index !== -1;
        if (rule === "always_allow" && !had) keys.push(name);
        if (rule === "ask" && had) keys.splice(index, 1);
        keys.sort();
        if (had === (rule === "always_allow")) {
          return keys;
        }
        const serialized = JSON.stringify(keys);
        if (found) {
          const storedUpdatedAt = text(found, "updated_at");
          const nextIso = nextIsoAfter(storedUpdatedAt, now);
          try {
            await genericWrite(
              [
                {
                  patch: "setting",
                  id: text(found, "id"),
                  expect: { updated_at: storedUpdatedAt },
                  set: {
                    value: serialized,
                    description: TOOL_RULES_DESCRIPTION,
                    updated_at: nextIso
                  }
                }
              ],
              [{ kind: "setting", id: CHAT_TOOL_RULES_KEY, change: "updated" }]
            );
            return keys;
          } catch (error) {
            if (codeOf(error) === "conflict" && attempt + 1 < MAX_SETTING_CAS_ATTEMPTS) continue;
            throw error;
          }
        } else {
          const nowIso = now().toISOString();
          try {
            await genericWrite(
              [
                {
                  put: "setting",
                  values: {
                    id: newId(),
                    user_id: ownerId,
                    key: CHAT_TOOL_RULES_KEY,
                    value: serialized,
                    description: TOOL_RULES_DESCRIPTION,
                    created_at: nowIso,
                    updated_at: nowIso
                  }
                }
              ],
              [{ kind: "setting", id: CHAT_TOOL_RULES_KEY, change: "updated" }]
            );
            return keys;
          } catch (error) {
            if (codeOf(error) === "conflict" && attempt + 1 < MAX_SETTING_CAS_ATTEMPTS) continue;
            throw error;
          }
        }
      }
      throw Object.assign(new Error("Concurrent update conflict while setting tool rule"), { code: "conflict" });
    } catch (error) {
      if (codeOf(error) === "missing_capability") {
        return alwaysAllowOf(await call("settings.setToolRule", {}, { name, rule }));
      }
      throw error;
    }
  };

  // ── Threads ───────────────────────────────────────────────────────────────

  const threadRowResponse = async (stored: Row): Promise<ThreadRow> => {
    const columns = {
      id: text(stored, "id"),
      user_id: text(stored, "user_id") || ownerId,
      workflow_id: textOrNull(stored, "workflow_id"),
      project_id: text(stored, "project_id") || "default",
      title: text(stored, "title"),
      kind: textOrNull(stored, "kind") ?? "chat",
      created_at: text(stored, "created_at"),
      updated_at: text(stored, "updated_at")
    };
    const etag = (await sha256Hex(JSON.stringify(columns))).slice(0, 32);
    return trusted<ThreadRow>({ ...columns, etag });
  };

  const createThreadLegacy = async (
    projectId: string | null | undefined,
    input: { id?: string; workflow_id?: string | null; title?: string; kind?: string }
  ): Promise<ThreadRow> => {
    const body = {
      project_id: projectId ?? "default",
      workflow_id: input.workflow_id ?? null,
      title: input.title ?? "New Thread",
      kind: input.kind ?? "chat"
    };
    return trusted<ThreadRow>((await call("threads.create", {}, body)).payload);
  };

  const createThread: NonNullable<GenericRowOpsMethods["createThread"]> = async ({ projectId, input }) => {
    if (input.id) {
      const existing = await row("thread", input.id);
      if (existing) return trusted<ThreadRow>(existing);
    }
    if (!canUseGeneric()) return createThreadLegacy(projectId, input);
    const kind = input.kind ?? "chat";
    if (kind !== "chat" && kind !== "create") {
      throw validationError("The input of chat.threads.create is invalid");
    }
    const targetProject = projectId ?? "default";
    try {
      await guardProjectActive(targetProject);
      const nowIso = now().toISOString();
      const id = input.id ?? newId();
      const insertedRow: Row = {
        id,
        user_id: ownerId,
        project_id: targetProject,
        workflow_id: input.workflow_id ?? null,
        title: input.title ?? "New Thread",
        kind,
        created_at: nowIso,
        updated_at: nowIso
      };
      const results = await genericWrite(
        [{ put: "thread", values: insertedRow }],
        [
          {
            kind: "thread",
            id,
            projectId: answeredProject(ownerId, targetProject),
            change: "created",
            revision: { updatedAt: nowIso }
          }
        ]
      );
      return await threadRowResponse(results[0] ?? insertedRow);
    } catch (error) {
      if (codeOf(error) === "missing_capability") return createThreadLegacy(projectId, input);
      throw error;
    }
  };

  const updateThread: NonNullable<GenericRowOpsMethods["updateThread"]> = async ({ id, patch }) => {
    if (patch.title === undefined) return trusted<ThreadRow | null>(await row("thread", id));
    if (!canUseGeneric()) {
      return trusted<ThreadRow | null>(
        await orNull(call("threads.update", {}, { id, title: patch.title }).then((reply) => reply.payload))
      );
    }
    if (typeof patch.title !== "string" || patch.title.length === 0) {
      throw validationError("The input of chat.threads.update is invalid");
    }
    try {
      const stored = await row("thread", id);
      if (!stored) return null;
      const fullId = text(stored, "id") || id;
      const projectId = text(stored, "project_id") || "default";
      await guardProjectActive(projectId);
      const storedUpdatedAt = text(stored, "updated_at");
      const nextIso = nextIsoAfter(storedUpdatedAt, now);
      const results = await genericWrite(
        [
          {
            patch: "thread",
            id: fullId,
            expect: { updated_at: storedUpdatedAt },
            set: { title: patch.title, updated_at: nextIso }
          }
        ],
        [
          {
            kind: "thread",
            id: fullId,
            projectId: answeredProject(ownerId, projectId),
            change: "updated",
            revision: { updatedAt: nextIso }
          }
        ]
      );
      return await threadRowResponse(results[0] ?? { ...stored, title: patch.title, updated_at: nextIso });
    } catch (error) {
      if (codeOf(error) === "missing_capability") {
        return trusted<ThreadRow | null>(
          await orNull(call("threads.update", {}, { id, title: patch.title }).then((reply) => reply.payload))
        );
      }
      if (codeOf(error) === "not_found") return null;
      throw error;
    }
  };

  const deleteThread: NonNullable<GenericRowOpsMethods["deleteThread"]> = async ({ id }) => {
    if (!canUseGeneric()) return removed(call("threads.remove", {}, { id }));
    try {
      const stored = await row("thread", id);
      if (!stored) return false;
      const fullId = text(stored, "id") || id;
      const projectId = text(stored, "project_id") || "default";
      const storedUpdatedAt = text(stored, "updated_at");
      await genericWrite(
        [
          {
            delete: "thread",
            id: fullId,
            expect: { updated_at: storedUpdatedAt }
          }
        ],
        [
          {
            kind: "thread",
            id: fullId,
            projectId: answeredProject(ownerId, projectId),
            change: "deleted"
          }
        ]
      );
      return true;
    } catch (error) {
      if (codeOf(error) === "missing_capability") return removed(call("threads.remove", {}, { id }));
      if (codeOf(error) === "not_found") return false;
      throw error;
    }
  };

  // ── Projects ──────────────────────────────────────────────────────────────

  const createProject: NonNullable<GenericRowOpsMethods["createProject"]> = async ({ input }) => {
    const rawInput: Row = isRecord(input) ? input : {};
    const location = typeof rawInput.location === "string" ? rawInput.location.trim() : "";
    // Local project creation provisions a real folder on disk (.nodetool/project.json,
    // .nodetool/created.json, nodetool_workspaces) which cannot be created inside
    // rows.write's existing FolderRoots. Use projects.create whenever the daemon
    // advertises projects.write.v1 or when a caller specifies a folder location;
    // fall back to generic rows.write put for folderless generic-only daemons.
    if (
      location ||
      !canUseGeneric() ||
      supports(PROJECTS_CREATE_CAPABILITY) ||
      supports(PROJECTS_WRITE_CAPABILITY)
    ) {
      return trusted<ProjectRow>((await call("projects.create", { ...input })).payload);
    }
    const name = typeof input.name === "string" ? input.name : "";
    if (!name.trim()) throw validationError("projects.create needs a name");
    const requestedId = "id" in input && typeof input.id === "string" && input.id ? input.id : undefined;
    if (requestedId) {
      const existing = await row("project", requestedId);
      if (existing) return trusted<ProjectRow>(existing);
    }
    const id = requestedId ?? newId();
    const kind = typeof input.kind === "string" ? input.kind : "";
    const nowIso = now().toISOString();
    const insertedRow: Row = {
      id,
      user_id: ownerId,
      name,
      kind,
      created_at: nowIso,
      updated_at: nowIso
    };
    try {
      const results = await genericWrite(
        [{ put: "project", values: insertedRow }],
        [
          {
            kind: "project",
            id,
            projectId: id,
            change: "created",
            revision: { updatedAt: nowIso }
          }
        ]
      );
      return trusted<ProjectRow>(results[0] ?? insertedRow);
    } catch (error) {
      if (codeOf(error) === "missing_capability") {
        return trusted<ProjectRow>((await call("projects.create", { ...input })).payload);
      }
      throw error;
    }
  };

  const updateProject: NonNullable<GenericRowOpsMethods["updateProject"]> = async ({ id, patch }) => {
    if (!canUseGeneric()) {
      return trusted<ProjectRow | null>(
        await orNull(call("projects.update", { id, patch }).then((reply) => reply.payload))
      );
    }
    const hasName = patch.name !== undefined;
    const hasKind = patch.kind !== undefined;
    if (!hasName && !hasKind) {
      throw validationError("The input of projects.update is invalid");
    }
    if (hasName && (typeof patch.name !== "string" || patch.name.length < 1 || patch.name.length > 200)) {
      throw validationError("The input of projects.update is invalid");
    }
    if (hasKind && (typeof patch.kind !== "string" || patch.kind.length > 64)) {
      throw validationError("The input of projects.update is invalid");
    }
    try {
      const stored = await row("project", id);
      if (!stored || textOrNull(stored, "deleted_at")) return null;
      const fullId = text(stored, "id") || id;
      const storedKind = text(stored, "kind");
      const nextKind = hasKind ? String(patch.kind) : storedKind;
      // Personal is permanent: its kind never changes, and no other project takes it.
      if (hasKind && nextKind !== storedKind && (storedKind === "personal" || nextKind === "personal")) {
        return null;
      }
      const nextName = hasName ? String(patch.name) : text(stored, "name");
      const storedUpdatedAt = text(stored, "updated_at");
      const nextIso = nextIsoAfter(storedUpdatedAt, now);
      const results = await genericWrite(
        [
          {
            patch: "project",
            id: fullId,
            expect: { updated_at: storedUpdatedAt },
            set: { name: nextName, kind: nextKind, updated_at: nextIso }
          }
        ],
        [
          {
            kind: "project",
            id: fullId,
            projectId: fullId,
            change: "updated",
            revision: { updatedAt: nextIso }
          }
        ]
      );
      // Preserve enriched `folder` metadata when present on the original row.
      const updated = results[0] ?? { ...stored, name: nextName, kind: nextKind, updated_at: nextIso };
      const refreshed = await row("project", fullId);
      if (refreshed) return trusted<ProjectRow>(refreshed);
      if (isRecord(stored.folder) && !isRecord(updated.folder)) {
        return trusted<ProjectRow>({ ...updated, folder: stored.folder });
      }
      return trusted<ProjectRow>(updated);
    } catch (error) {
      if (codeOf(error) === "missing_capability") {
        return trusted<ProjectRow | null>(
          await orNull(call("projects.update", { id, patch }).then((reply) => reply.payload))
        );
      }
      if (codeOf(error) === "not_found") return null;
      throw error;
    }
  };

  const deleteProjectSqlAtomic = async (
    projectId: string,
    nowIso: string,
    options?: { keepWorkspaceRow?: boolean }
  ): Promise<void> => {
    const keepWorkspaceRow = options?.keepWorkspaceRow === true;
    const tableReply = await call(
      "sql.query",
      { sql: "SELECT name FROM sqlite_master WHERE type = 'table'", params: [] },
      undefined,
      { requireCapabilities: [SQL_CAPABILITY] }
    );
    const existingTables = new Set<string>();
    // `sql.query` returns raw row arrays directly in `payload` (or `{ rows }` in fakes).
    const payloadObj = payloadRow(tableReply);
    const tableRows = Array.isArray(tableReply.payload)
      ? tableReply.payload
      : payloadObj && Array.isArray(payloadObj.rows)
        ? payloadObj.rows
        : [];
    for (const entry of tableRows) {
      if (Array.isArray(entry) && typeof entry[0] === "string") {
        existingTables.add(entry[0]);
      }
    }
    const txReply = await call("sql.tx.begin", {}, undefined, {
      requireCapabilities: [SQL_CAPABILITY]
    });
    const txResult = isRecord(txReply.result) ? txReply.result : {};
    const txId = typeof txResult.txId === "string" ? txResult.txId : "";
    if (!txId) throw new Error("sql.tx.begin returned no txId");
    const exec = async (sql: string, params: unknown[]): Promise<void> => {
      await call("sql.exec", { txId, sql, params }, undefined, {
        requireCapabilities: [SQL_CAPABILITY]
      });
    };
    const rowsOf = (table: string): string =>
      `(SELECT id FROM ${table} WHERE user_id = ?1 AND project_id = ?2)`;
    try {
      // Atomic tombstone + access_epochs bump + cascade inside one SQL transaction (T13-4).
      if (existingTables.has("access_epochs")) {
        await exec(
          "INSERT INTO access_epochs (id, kind, object_id, epoch) VALUES (?, 'project', ?, 1) ON CONFLICT(id) DO UPDATE SET epoch = epoch + 1",
          [`project:${projectId}`, projectId]
        );
      }
      if (existingTables.has("projects")) {
        await exec(
          "UPDATE projects SET deleted_at = ?, archived_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?",
          [nowIso, nowIso, projectId, ownerId]
        );
      }
      if (existingTables.has("nodetool_jobs")) {
        await exec(
          "UPDATE nodetool_jobs SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE user_id = ? AND project_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')",
          [nowIso, nowIso, ownerId, projectId]
        );
      }
      if (existingTables.has("nodetool_threads")) {
        const threads = rowsOf("nodetool_threads");
        if (existingTables.has("nodetool_messages")) {
          await exec(`DELETE FROM nodetool_messages WHERE thread_id IN ${threads}`, [ownerId, projectId]);
        }
        if (existingTables.has("nodetool_memories")) {
          await exec(`DELETE FROM nodetool_memories WHERE user_id = ?1 AND thread_id IN ${threads}`, [ownerId, projectId]);
        }
      }
      const refTables = [
        "nodetool_document_refs",
        "nodetool_document_ref_sets",
        "nodetool_document_admitted_files"
      ];
      if (existingTables.has("nodetool_workflows")) {
        const workflows = rowsOf("nodetool_workflows");
        for (const table of [
          "trigger_registrations",
          "nodetool_workflow_versions",
          "nodetool_workflow_collaborators",
          "nodetool_workflow_shares"
        ]) {
          if (existingTables.has(table)) {
            await exec(`DELETE FROM ${table} WHERE workflow_id IN ${workflows}`, [ownerId, projectId]);
          }
        }
        if (existingTables.has("nodetool_share_role_limits")) {
          await exec(
            `DELETE FROM nodetool_share_role_limits WHERE document_type = ?3 AND document_id IN ${workflows}`,
            [ownerId, projectId, "workflow"]
          );
        }
        for (const table of refTables) {
          if (existingTables.has(table)) {
            await exec(
              `DELETE FROM ${table} WHERE document_type = ?3 AND document_id IN ${workflows}`,
              [ownerId, projectId, "workflow"]
            );
          }
        }
      }
      for (const doc of PROJECT_CASCADE_DOCUMENTS) {
        if (!existingTables.has(doc.table)) continue;
        const rows = rowsOf(doc.table);
        for (const [childTable, column] of doc.children) {
          if (existingTables.has(childTable)) {
            await exec(`DELETE FROM ${childTable} WHERE ${column} IN ${rows}`, [ownerId, projectId]);
          }
        }
        for (const shareTable of [
          "nodetool_document_collaborators",
          "nodetool_document_shares",
          "nodetool_share_role_limits"
        ]) {
          if (existingTables.has(shareTable)) {
            await exec(
              `DELETE FROM ${shareTable} WHERE document_type = ?3 AND document_id IN ${rows}`,
              [ownerId, projectId, doc.type]
            );
          }
        }
        for (const refTable of refTables) {
          if (existingTables.has(refTable)) {
            await exec(
              `DELETE FROM ${refTable} WHERE document_type = ?3 AND document_id IN ${rows}`,
              [ownerId, projectId, doc.type]
            );
          }
        }
      }
      if (existingTables.has("text_document_versions") && existingTables.has("nodetool_assets")) {
        await exec(
          `DELETE FROM text_document_versions WHERE asset_id IN ${rowsOf("nodetool_assets")}`,
          [ownerId, projectId]
        );
      }
      if (existingTables.has("nodetool_predictions")) {
        const predictions = rowsOf("nodetool_predictions");
        for (const genTable of [
          "nodetool_generation_attachments",
          "nodetool_generation_outputs",
          "nodetool_generation_attempts"
        ]) {
          if (existingTables.has(genTable)) {
            await exec(`DELETE FROM ${genTable} WHERE generation_id IN ${predictions}`, [ownerId, projectId]);
          }
        }
      }
      for (const table of PROJECT_CASCADE_TABLES) {
        if (keepWorkspaceRow && table === "nodetool_workspaces") continue;
        if (existingTables.has(table)) {
          await exec(`DELETE FROM ${table} WHERE user_id = ? AND project_id = ?`, [ownerId, projectId]);
        }
      }
      await call(
        "sql.tx.commit",
        {
          txId,
          events: [
            {
              kind: "project",
              id: projectId,
              projectId,
              change: "deleted"
            }
          ]
        },
        undefined,
        { requireCapabilities: [SQL_CAPABILITY] }
      );
    } catch (error) {
      await call("sql.tx.rollback", { txId }, undefined, {
        requireCapabilities: [SQL_CAPABILITY]
      }).catch(() => {});
      throw error;
    }
  };

  const deleteProject: NonNullable<GenericRowOpsMethods["deleteProject"]> = async ({ id }) => {
    // Legacy v1 daemons with `projects.write.v1` expose `projects.remove`.
    // On v2 (`store.generic.v1` without `projects.write.v1`), dispose any managed
    // folder via `projects.disposeFolder` (when `projects.create.v1` is present)
    // and commit tombstone + `access_epochs` + cascade atomically in one `sql.tx.*`
    // transaction (falling back to `rows.write` tombstone when `sql.v1` is absent).
    if (!canUseGeneric() || supports(PROJECTS_WRITE_CAPABILITY)) {
      return removed(call("projects.remove", { id }));
    }
    try {
      const stored = await row("project", id);
      if (!stored) return false;
      if (text(stored, "kind") === "personal") {
        throw validationError("Personal cannot be deleted");
      }
      const fullId = text(stored, "id") || id;
      const storedUpdatedAt = text(stored, "updated_at");
      const nextIso = nextIsoAfter(storedUpdatedAt, now);

      const willDisposeFolder = supports(PROJECTS_CREATE_CAPABILITY);
      let deletedWithSql = false;
      if (supports(SQL_CAPABILITY)) {
        try {
          await deleteProjectSqlAtomic(fullId, nextIso, { keepWorkspaceRow: willDisposeFolder });
          deletedWithSql = true;
        } catch (sqlError) {
          if (codeOf(sqlError) !== "missing_capability") throw sqlError;
        }
      }

      if (!deletedWithSql) {
        await genericWrite(
          [
            {
              patch: "project",
              id: fullId,
              expect: { updated_at: storedUpdatedAt },
              set: { deleted_at: nextIso, archived_at: null, updated_at: nextIso }
            }
          ],
          [
            {
              kind: "project",
              id: fullId,
              projectId: fullId,
              change: "deleted"
            }
          ]
        );
      }

      // T13P2-7: Dispose any managed/adopted folder AFTER the DB tombstone + cascade
      // has committed so a failed DB delete never leaves a live project with a disposed
      // folder. `projects.disposeFolder` reads `nodetool_workspaces`, disposes the
      // folder safely, and deletes the `nodetool_workspaces` row.
      if (willDisposeFolder) {
        try {
          await call("projects.disposeFolder", { id: fullId }, undefined, {
            requireCapabilities: [PROJECTS_CREATE_CAPABILITY]
          });
        } catch (disposeError) {
          const disposeCode = codeOf(disposeError);
          if (disposeCode !== "unsupported" && disposeCode !== "missing_capability") {
            throw disposeError;
          }
          if (deletedWithSql) {
            await call(
              "sql.exec",
              {
                sql: "DELETE FROM nodetool_workspaces WHERE user_id = ? AND project_id = ?",
                params: [ownerId, fullId]
              },
              undefined,
              { requireCapabilities: [SQL_CAPABILITY] }
            ).catch(() => {});
          }
        }
      }
      return true;
    } catch (error) {
      if (codeOf(error) === "missing_capability") return removed(call("projects.remove", { id }));
      if (codeOf(error) === "not_found") return false;
      throw error;
    }
  };

  // ── Entities & Asset Updates ──────────────────────────────────────────────

  const legacyPatchEntityExtras = async (
    id: string,
    lora: Entity["lora"] | null | undefined,
    palette: Entity["palette"] | null | undefined
  ): Promise<Entity | null> => {
    const asset = await row("asset", id);
    if (!asset) return null;
    const rawMetadata = parseJsonObject(asset.metadata);
    if (!rawMetadata || !readEntityMarker(rawMetadata)) return null;
    const rawMarker = rawMetadata[ENTITY_METADATA_KEY];
    if (!isRecord(rawMarker)) return null;
    const refusal = systemEntityRefusalMessage(asset, id);
    if (refusal) throw new Error(refusal);
    const nextMarker: Record<string, unknown> = { ...rawMarker };
    if (lora !== undefined) {
      if (lora === null) delete nextMarker.lora;
      else nextMarker.lora = lora;
    }
    if (palette !== undefined) {
      if (palette === null) delete nextMarker.palette;
      else nextMarker.palette = palette;
    }
    const resolvedId = text(asset, "id") || id;
    const nextMetadata: Record<string, unknown> = { ...rawMetadata, [ENTITY_METADATA_KEY]: nextMarker };
    await call("assets.updateMetadata", { id: resolvedId, expectedMetadata: rawMetadata, metadata: nextMetadata });
    return entityFromRow(await row("asset", resolvedId));
  };

  const assetExpect = (asset: Row): Row | undefined => {
    const updatedAt = text(asset, "updated_at");
    return updatedAt ? { updated_at: updatedAt } : undefined;
  };

  const writeEntityMarkerGeneric = async (
    target: Row,
    fields: {
      projectId?: string;
      kind: string;
      name: string;
      descriptor: string;
      imageAssetId: string;
      description?: string;
      tags?: string[];
      voiceId?: string | null;
      lora?: Entity["lora"] | null;
      palette?: Entity["palette"] | null;
      source?: { workflow_id?: string; key?: string };
    }
  ): Promise<Entity> => {
    const fullId = text(target, "id");
    const refusal = systemEntityRefusalMessage(target, fullId);
    if (refusal) throw new Error(refusal);

    const storedMetadata = parseJsonObject(target.metadata) ?? {};
    const rawMarker = storedMetadata[ENTITY_METADATA_KEY];
    const nextMarker: Record<string, unknown> = isRecord(rawMarker) ? { ...rawMarker } : {};
    nextMarker.kind = fields.kind;
    nextMarker.name = fields.name;
    nextMarker.descriptor = fields.descriptor;
    if (fields.description !== undefined) nextMarker.description = fields.description;
    if (fields.tags !== undefined) nextMarker.tags = fields.tags;
    if (fields.voiceId !== undefined) {
      if (fields.voiceId === null) delete nextMarker.voice_id;
      else nextMarker.voice_id = fields.voiceId;
    }
    if (fields.lora !== undefined) {
      if (fields.lora === null) delete nextMarker.lora;
      else nextMarker.lora = fields.lora;
    }
    if (fields.palette !== undefined) {
      if (fields.palette === null) delete nextMarker.palette;
      else nextMarker.palette = fields.palette;
    }
    if (fields.source !== undefined) {
      const kept: Record<string, unknown> = {};
      if (fields.source.workflow_id !== undefined) kept.workflow_id = fields.source.workflow_id;
      if (fields.source.key !== undefined) kept.key = fields.source.key;
      nextMarker.source = kept;
    }
    if (fields.imageAssetId && fields.imageAssetId !== fullId) {
      nextMarker.reference_asset_id = fields.imageAssetId;
    } else {
      delete nextMarker.reference_asset_id;
    }

    const currentProjectId = text(target, "project_id") || "default";
    let nextProjectId = currentProjectId;
    if (fields.projectId) {
      if (text(target, "workspace_path") && currentProjectId !== fields.projectId) {
        throw new Error(
          `Asset ${fullId} is a file in its project folder and cannot change project on this host: no asset file mover is installed`
        );
      }
      nextProjectId = fields.projectId;
    }
    await guardProjectActive(nextProjectId);

    const nextMetadata: Record<string, unknown> = {
      ...storedMetadata,
      [ENTITY_METADATA_KEY]: nextMarker
    };
    const nextIso = nextIsoAfter(text(target, "updated_at"), now);
    const previewRow: Row = {
      ...target,
      metadata: nextMetadata,
      project_id: nextProjectId,
      updated_at: nextIso
    };
    const previewEntity = entityFromRow(previewRow);
    if (!previewEntity) {
      throw new Error(`Entity marker on asset ${fullId} was not readable`);
    }

    const expect = assetExpect(target);
    const set: Row = { metadata: nextMetadata, project_id: nextProjectId, updated_at: nextIso };
    const patchOp: Row = { patch: "asset", id: fullId, set };
    if (expect) patchOp.expect = expect;

    const results = await genericWrite(
      [patchOp],
      [
        {
          kind: "asset",
          id: fullId,
          projectId: answeredProject(ownerId, nextProjectId),
          change: "updated"
        }
      ]
    );
    const writtenEntity = entityFromRow(results[0] ?? previewRow);
    if (!writtenEntity) {
      throw new Error(`Entity marker on asset ${fullId} was not readable`);
    }
    return writtenEntity;
  };

  const upsertEntityLegacy = async (
    args: Parameters<NonNullable<GenericRowOpsMethods["upsertEntity"]>>[0]
  ): Promise<{ entity: Entity; created: boolean }> => {
    const { userId: _owner, lora, palette, ...rest } = args;
    const res = trusted<{ entity: Entity; created: boolean }>(
      (await call("entities.upsert", {}, rest)).payload
    );
    if (lora === undefined && palette === undefined) return res;
    const patched = await legacyPatchEntityExtras(res.entity.id, lora, palette);
    return { entity: patched ?? res.entity, created: res.created };
  };

  const upsertEntity: NonNullable<GenericRowOpsMethods["upsertEntity"]> = async (args) => {
    if (!canUseGeneric()) return upsertEntityLegacy(args);
    if (!ENTITY_KINDS.has(args.kind) || !args.name || !args.imageAssetId) {
      throw validationError("The input of rowsWrite.entities.upsert is invalid");
    }
    try {
      const picture = await row("asset", assetIdOf(args.imageAssetId));
      if (!picture) throw notFoundError(`Asset ${args.imageAssetId} was not found`);
      const pictureType = text(picture, "content_type");
      if (!pictureType.startsWith("image/")) {
        throw new Error(
          `${text(picture, "name") || text(picture, "id")} is a ${pictureType} asset; entities are image assets`
        );
      }
      const pictureId = text(picture, "id");

      const sourceKey = args.source?.key?.trim() ?? "";
      const wanted = norm(args.name);
      let existing: Row | null = null;
      let nameFallback: Row | null = null;
      const seenCursors = new Set<string>();
      let cursor: string | null = null;

      for (;;) {
        const page = await list(
          "asset",
          scoped("asset", args.projectId, { content_type: "image", page_size: 1000 }),
          cursor
        );
        for (const asset of page.rows) {
          const meta = parseJsonObject(asset.metadata);
          const marker = meta ? readEntityMarker(meta) : null;
          if (!marker) continue;
          if (sourceKey) {
            if (marker.source?.key === sourceKey) {
              existing = asset;
              break;
            }
            if (
              !nameFallback &&
              marker.kind === args.kind &&
              norm(marker.name) === wanted &&
              !marker.source?.key?.trim()
            ) {
              nameFallback = asset;
            }
          } else if (marker.kind === args.kind && norm(marker.name) === wanted) {
            existing = asset;
            break;
          }
        }
        if (existing || !page.next || seenCursors.has(page.next)) {
          break;
        }
        seenCursors.add(page.next);
        cursor = page.next;
      }
      existing ??= nameFallback;

      const entity = await writeEntityMarkerGeneric(existing ?? picture, {
        projectId: args.projectId,
        kind: args.kind,
        name: args.name,
        descriptor: args.descriptor,
        imageAssetId: pictureId,
        description: args.description,
        tags: args.tags,
        voiceId: args.voiceId,
        lora: args.lora,
        palette: args.palette,
        source: args.source
      });
      return { entity, created: !existing };
    } catch (error) {
      if (codeOf(error) === "missing_capability") return upsertEntityLegacy(args);
      throw error;
    }
  };

  const updateEntityLegacy = async (
    args: Parameters<NonNullable<GenericRowOpsMethods["updateEntity"]>>[0]
  ): Promise<Entity | null> => {
    const { userId: _owner, lora, palette, ...rest } = args;
    const hasBaseUpdates = Object.keys(rest).some((key) => key !== "id");
    let updated: Entity | null = null;
    if (hasBaseUpdates) {
      updated = trusted<Entity | null>(
        await orNull(call("entities.update", {}, rest).then((reply) => reply.payload))
      );
      if (!updated) return null;
    }
    if (lora === undefined && palette === undefined) {
      return hasBaseUpdates ? updated : entityFromRow(await row("asset", rest.id));
    }
    return legacyPatchEntityExtras(updated?.id ?? rest.id, lora, palette);
  };

  const updateEntity: NonNullable<GenericRowOpsMethods["updateEntity"]> = async (args) => {
    if (!canUseGeneric()) return updateEntityLegacy(args);
    if (args.kind !== undefined && !ENTITY_KINDS.has(args.kind)) {
      throw validationError("The input of rowsWrite.entities.update is invalid");
    }
    try {
      const asset = await row("asset", assetIdOf(args.id));
      if (!asset) return null;
      const existing = entityFromRow(asset);
      if (!existing) return null;

      const hasChange =
        args.projectId !== undefined ||
        args.kind !== undefined ||
        args.name !== undefined ||
        args.descriptor !== undefined ||
        args.imageAssetId !== undefined ||
        args.description !== undefined ||
        args.tags !== undefined ||
        args.voiceId !== undefined ||
        args.lora !== undefined ||
        args.palette !== undefined ||
        args.source !== undefined;
      if (!hasChange) return existing;

      const existingMeta = parseJsonObject(asset.metadata);
      const existingMarker = existingMeta ? readEntityMarker(existingMeta) : null;
      let nextImageAssetId = existingMarker?.reference_asset_id ?? text(asset, "id");
      if (args.imageAssetId !== undefined) {
        const picture = await row("asset", assetIdOf(args.imageAssetId));
        if (!picture) throw notFoundError(`Asset ${args.imageAssetId} was not found`);
        const pictureType = text(picture, "content_type");
        if (!pictureType.startsWith("image/")) {
          throw new Error(
            `${text(picture, "name") || text(picture, "id")} is a ${pictureType} asset; entities are image assets`
          );
        }
        nextImageAssetId = text(picture, "id");
      }

      return await writeEntityMarkerGeneric(asset, {
        projectId: args.projectId,
        kind: args.kind ?? existing.kind,
        name: args.name ?? existing.name,
        descriptor: args.descriptor ?? existing.descriptor,
        imageAssetId: nextImageAssetId,
        description: args.description,
        tags: args.tags,
        voiceId: args.voiceId,
        lora: args.lora,
        palette: args.palette,
        source: args.source
      });
    } catch (error) {
      if (codeOf(error) === "missing_capability") return updateEntityLegacy(args);
      throw error;
    }
  };

  const deleteEntity: NonNullable<GenericRowOpsMethods["deleteEntity"]> = async ({ id }) => {
    if (!canUseGeneric()) return removed(call("entities.remove", {}, { id }));
    try {
      const asset = await row("asset", assetIdOf(id));
      if (!asset || !entityFromRow(asset)) return false;
      const fullId = text(asset, "id") || id;
      const refusal = systemEntityRefusalMessage(asset, fullId);
      if (refusal) throw new Error(refusal);

      const storedMetadata = parseJsonObject(asset.metadata) ?? {};
      const nextMetadata: Record<string, unknown> = { ...storedMetadata };
      delete nextMetadata[ENTITY_METADATA_KEY];
      const nextIso = nextIsoAfter(text(asset, "updated_at"), now);
      const expect = assetExpect(asset);
      const patchOp: Row = {
        patch: "asset",
        id: fullId,
        set: { metadata: nextMetadata, updated_at: nextIso }
      };
      if (expect) patchOp.expect = expect;

      await genericWrite(
        [patchOp],
        [
          {
            kind: "asset",
            id: fullId,
            projectId: answeredProject(ownerId, text(asset, "project_id") || "default"),
            change: "updated"
          }
        ]
      );
      return true;
    } catch (error) {
      if (codeOf(error) === "missing_capability") return removed(call("entities.remove", {}, { id }));
      if (codeOf(error) === "not_found") return false;
      throw error;
    }
  };

  const updateAssetLegacy = async (
    args: Parameters<NonNullable<GenericRowOpsMethods["updateAsset"]>>[0]
  ): Promise<AssetRow | null> => {
    const asset = await row("asset", assetIdOf(args.id));
    if (!asset) return null;
    const fullId = text(asset, "id") || args.id;
    const refusal = systemEntityRefusalMessage(asset, fullId);
    if (refusal) throw new Error(refusal);
    if (args.metadata !== undefined && args.name === undefined && args.parentId === undefined && args.projectId === undefined) {
      const expectedMetadata = parseJsonObject(asset.metadata);
      await call("assets.updateMetadata", {
        id: fullId,
        expectedMetadata,
        metadata: args.metadata
      });
      return trusted<AssetRow | null>(await row("asset", fullId));
    }
    throw Object.assign(new Error("updateAsset requires daemon capability store.generic.v1"), {
      code: "missing_capability"
    });
  };

  const updateAsset: NonNullable<GenericRowOpsMethods["updateAsset"]> = async (args) => {
    if (!canUseGeneric()) return updateAssetLegacy(args);
    try {
      const asset = await row("asset", assetIdOf(args.id));
      if (!asset) return null;
      const fullId = text(asset, "id") || args.id;
      const refusal = systemEntityRefusalMessage(asset, fullId);
      if (refusal) throw new Error(refusal);

      const set: Row = {};
      if (args.name !== undefined) {
        if (!args.name.trim()) throw validationError("Asset name must be a non-empty string");
        set.name = args.name;
      }
      if (args.metadata !== undefined) {
        set.metadata = args.metadata;
      }
      if (args.parentId !== undefined) {
        set.parent_id = args.parentId;
      }
      const currentProjectId = text(asset, "project_id") || "default";
      let nextProjectId = currentProjectId;
      if (args.projectId !== undefined && args.projectId !== null) {
        if (text(asset, "workspace_path") && currentProjectId !== args.projectId) {
          throw new Error(
            `Asset ${fullId} is a file in its project folder and cannot change project on this host: no asset file mover is installed`
          );
        }
        await guardProjectActive(args.projectId);
        set.project_id = args.projectId;
        nextProjectId = args.projectId;
      }

      // W3-14 / W3P2-5: When renaming a folder-backed asset, move its file on disk
      // with `expectDestHash: null` and update `workspace_path` atomically in the same
      // `rows.write` transaction (Drizzle parity). On a concurrent destination collision
      // (`file_changed` or `conflict` on destination), retry with the next free suffix (-2, -3, ...).
      const currentWorkspacePath = text(asset, "workspace_path");
      let renameContext: {
        folderPath: string;
        fromAbs: string;
        directory: string;
        nextStem: string;
        extension: string;
        takenNamesLower: Set<string>;
        recordedPathsLower: Set<string>;
      } | null = null;

      if (args.name !== undefined && currentWorkspacePath) {
        const fromParts = safeRelativeKeyPath(currentWorkspacePath);
        if (fromParts) {
          const { directory, stem, extension } = splitAssetPath(currentWorkspacePath);
          let nextStem = projectAssetFileStem(args.name, text(asset, "content_type"));
          if (extension && nextStem.toLowerCase().endsWith(`.${extension.toLowerCase()}`)) {
            nextStem = nextStem.slice(0, -(extension.length + 1)) || nextStem;
          }
          if (nextStem !== stem) {
            const folderPath = await resolveProjectFolderPath(nextProjectId);
            if (folderPath) {
              const takenNamesLower = new Set<string>();
              if (ctx.files?.listDir) {
                const dirParts = directory ? safeRelativeKeyPath(directory) : [];
                if (dirParts) {
                  const entries = await ctx.files.listDir(joinFolderPath(folderPath, dirParts));
                  for (const entry of entries) takenNamesLower.add(entry.toLowerCase());
                }
              }
              const recordedPathsLower = new Set<string>();
              let cursor: string | null = null;
              do {
                const page = await genericList(
                  "asset",
                  [{ column: "project_id", op: "=", value: currentProjectId }],
                  1000,
                  cursor
                );
                for (const entry of page.rows) {
                  if (text(entry, "id") === fullId) continue;
                  const wp = text(entry, "workspace_path");
                  if (wp) recordedPathsLower.add(wp.toLowerCase());
                }
                cursor = page.next;
              } while (cursor);

              renameContext = {
                folderPath,
                fromAbs: joinFolderPath(folderPath, fromParts),
                directory,
                nextStem,
                extension,
                takenNamesLower,
                recordedPathsLower
              };
            }
          }
        }
      }

      if (Object.keys(set).length === 0 && !renameContext) {
        return trusted<AssetRow>(asset);
      }

      const nextIso = nextIsoAfter(text(asset, "updated_at"), now);
      const expect = assetExpect(asset);
      const triedPathsLower = new Set<string>();
      const maxAttempts = renameContext ? MAX_ASSET_RENAME_ATTEMPTS : 1;

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const attemptSet: Row = { ...set, updated_at: nextIso };
        const fileOps: Row[] = [];
        let destAbs = "";
        let candidateWorkspacePath = "";

        if (renameContext) {
          let toParts: string[] | null = null;
          for (let n = 1; n <= MAX_ASSET_FILE_SUFFIX; n += 1) {
            const candidateStem = n === 1 ? renameContext.nextStem : `${renameContext.nextStem}-${n}`;
            const fileName = renameContext.extension
              ? `${candidateStem}.${renameContext.extension}`
              : candidateStem;
            const candidateRel = renameContext.directory
              ? `${renameContext.directory}/${fileName}`
              : fileName;
            const candidateParts = safeRelativeKeyPath(candidateRel);
            if (!candidateParts) continue;
            if (renameContext.takenNamesLower.has(fileName.toLowerCase())) continue;
            if (renameContext.recordedPathsLower.has(candidateRel.toLowerCase())) continue;
            if (triedPathsLower.has(candidateRel.toLowerCase())) continue;
            candidateWorkspacePath = candidateRel;
            toParts = candidateParts;
            break;
          }
          if (!candidateWorkspacePath || !toParts) {
            throw Object.assign(new Error(`No free file name for "${renameContext.nextStem}"`), {
              code: "conflict"
            });
          }
          destAbs = joinFolderPath(renameContext.folderPath, toParts);
          attemptSet.workspace_path = candidateWorkspacePath;
          fileOps.push({
            move: renameContext.fromAbs,
            to: destAbs,
            expectDestHash: null
          });
        }

        const patchOp: Row = { patch: "asset", id: fullId, set: attemptSet };
        if (expect) patchOp.expect = expect;

        try {
          const results = await genericWrite(
            [patchOp],
            [
              {
                kind: "asset",
                id: fullId,
                projectId: answeredProject(ownerId, nextProjectId),
                change: "updated"
              }
            ],
            fileOps
          );
          return trusted<AssetRow>(results[0] ?? { ...asset, ...attemptSet });
        } catch (writeError) {
          const errCode = codeOf(writeError);
          const errDetails = detailsOf(writeError);
          const errOperand = errDetails && typeof errDetails.operand === "string" ? errDetails.operand : undefined;
          const errPath = errDetails && typeof errDetails.path === "string" ? errDetails.path : undefined;
          const isDestFileChanged =
            errCode === "file_changed" &&
            (errOperand !== undefined
              ? errOperand === "destination"
              : !errPath || errPath === destAbs);
          const isDestCollision =
            Boolean(renameContext && destAbs) &&
            (isDestFileChanged ||
              (errCode === "conflict" && (errOperand === "destination" || errPath === destAbs)));
          if (isDestCollision && attempt + 1 < maxAttempts) {
            triedPathsLower.add(candidateWorkspacePath.toLowerCase());
            continue;
          }
          const message = writeError instanceof Error ? writeError.message : String(writeError);
          if (errCode === "not_found" && !message.includes("move source does not exist")) {
            return null;
          }
          throw writeError;
        }
      }
      throw Object.assign(new Error("Destination file collided repeatedly during asset rename"), {
        code: "conflict"
      });
    } catch (error) {
      if (codeOf(error) === "missing_capability") return updateAssetLegacy(args);
      throw error;
    }
  };

  // ── 7. Asset search (flat project-wide scan across all folders) ────────────

  const matchAssetField = (
    asset: AssetRow,
    needle: string
  ): { field: string; rank: number } | null => {
    if (typeof asset.name === "string" && asset.name.toLowerCase().includes(needle)) {
      return { field: "name", rank: 0 };
    }
    const meta = parseJsonObject(asset.metadata) ?? {};
    const entityMeta = isRecord(meta[ENTITY_METADATA_KEY]) ? meta[ENTITY_METADATA_KEY] : null;
    if (
      (typeof meta.description === "string" && meta.description.toLowerCase().includes(needle)) ||
      (entityMeta &&
        typeof entityMeta.description === "string" &&
        entityMeta.description.toLowerCase().includes(needle)) ||
      (entityMeta &&
        typeof entityMeta.descriptor === "string" &&
        entityMeta.descriptor.toLowerCase().includes(needle))
    ) {
      return { field: "description", rank: 1 };
    }
    if (
      (typeof meta.prompt === "string" && meta.prompt.toLowerCase().includes(needle)) ||
      (typeof meta.generation_prompt === "string" &&
        meta.generation_prompt.toLowerCase().includes(needle))
    ) {
      return { field: "prompt", rank: 2 };
    }
    const tags: string[] = [];
    if (Array.isArray(meta.tags)) {
      for (const tag of meta.tags) {
        if (typeof tag === "string") tags.push(tag);
      }
    }
    if (entityMeta && Array.isArray(entityMeta.tags)) {
      for (const tag of entityMeta.tags) {
        if (typeof tag === "string") tags.push(tag);
      }
    }
    if (tags.some((tag) => tag.toLowerCase().includes(needle))) {
      return { field: "tags", rank: 3 };
    }
    if (typeof asset.content_type === "string" && asset.content_type.toLowerCase().includes(needle)) {
      return { field: "content_type", rank: 4 };
    }
    for (const [key, value] of Object.entries(meta)) {
      if (
        key === "description" ||
        key === "prompt" ||
        key === "generation_prompt" ||
        key === "tags" ||
        key === ENTITY_METADATA_KEY
      ) {
        continue;
      }
      if (typeof value === "string" && value.toLowerCase().includes(needle)) {
        return { field: key, rank: 5 };
      }
    }
    return null;
  };

  const normalizeAssetRow = (raw: Row): AssetRow => {
    const metadata = parseJsonObject(raw.metadata);
    return trusted<AssetRow>({
      ...raw,
      metadata
    });
  };

  const matchesProjectScope = (row: Row, targetProjectId: string | undefined): boolean => {
    if (!targetProjectId) return true;
    const rowProjectId = text(row, "project_id") || "default";
    const personalId = `personal:${ownerId}`;
    if (targetProjectId === "default" || targetProjectId === personalId) {
      return rowProjectId === "default" || rowProjectId === personalId;
    }
    return rowProjectId === targetProjectId;
  };

  const incompleteError = (
    message: string,
    details?: Record<string, unknown>,
    cause?: unknown
  ): Error => {
    const props: { code: string; details?: Record<string, unknown> } = { code: "incomplete" };
    if (details) {
      props.details = details;
    }
    return Object.assign(
      new Error(message, cause !== undefined ? { cause } : undefined),
      props
    );
  };

  const listAllProjectAssetsLegacy = async (
    projectId: string | undefined,
    contentType: string | undefined
  ): Promise<AssetRow[]> => {
    const seenIds = new Set<string>();
    const seenFolders = new Set<string>();
    const folderQueue: Array<string | null> = [null];
    const results: AssetRow[] = [];
    const normalizedType = typeof contentType === "string" && contentType.trim() ? contentType.trim() : undefined;
    const forwardContentType =
      normalizedType && !normalizedType.toLowerCase().startsWith("folder")
        ? normalizedType
        : undefined;

    const listsByDirectory = Boolean(projectId && projectId !== "default");

    for (let index = 0; index < folderQueue.length; index += 1) {
      const parentId = folderQueue[index] ?? null;
      const seenCursors = new Set<string>();
      let cursor: string | null = null;
      let pagesRead = 0;
      const isPaginatableCrossFolderQuery = Boolean(forwardContentType && parentId === null);
      // Matches `read_store.cpp:678`: only non-default project listings without a cross-folder
      // filter enter `listProjectDirectoryAssets` (which caps at `page_size` with `next: null`).
      const usesDirectoryListing = listsByDirectory && !isPaginatableCrossFolderQuery;
      while (true) {
        const baseQuery: Record<string, unknown> = { page_size: LEGACY_ASSET_PAGE_SIZE };
        if (parentId !== null) baseQuery.parent_id = parentId;
        if (isPaginatableCrossFolderQuery) baseQuery.content_type = forwardContentType;
        let page: { rows: Row[]; next: string | null };
        try {
          page = await list("asset", scoped("asset", projectId, baseQuery), cursor);
        } catch (error) {
          if (index > 0 || pagesRead > 0) {
            const detail = error instanceof Error ? error.message : String(error);
            throw incompleteError(
              `Legacy asset traversal failed${parentId ? ` in folder ${parentId}` : ""}${cursor ? ` at cursor "${cursor}"` : ""}: ${detail}`,
              { parentId, cursor, originalCode: codeOf(error) ?? null },
              error
            );
          }
          throw error;
        }
        pagesRead += 1;
        let nonFolderInPage = 0;
        for (const entry of page.rows) {
          const isFolder = text(entry, "content_type") === "folder";
          if (!isFolder) nonFolderInPage += 1;
          const id = text(entry, "id");
          if (!id || seenIds.has(id)) continue;
          seenIds.add(id);
          if (!matchesProjectScope(entry, projectId)) continue;
          if (isFolder) {
            if (!seenFolders.has(id)) {
              seenFolders.add(id);
              folderQueue.push(id);
            }
          }
          results.push(normalizeAssetRow(entry));
        }
        if (!page.next) {
          if (usesDirectoryListing && nonFolderInPage >= LEGACY_ASSET_PAGE_SIZE) {
            throw incompleteError(
              `Legacy asset directory listing reached non-paginatable cap of ${LEGACY_ASSET_PAGE_SIZE} entries${parentId ? ` in folder ${parentId}` : ""}`,
              { parentId, limit: LEGACY_ASSET_PAGE_SIZE }
            );
          }
          break;
        }
        if (seenCursors.has(page.next)) {
          throw incompleteError(
            `Legacy asset listing repeated pagination cursor "${page.next}"${parentId ? ` in folder ${parentId}` : ""}`,
            { parentId, cursor: page.next }
          );
        }
        if (pagesRead >= MAX_LEGACY_PAGES_PER_FOLDER) {
          throw incompleteError(
            `Legacy asset listing exceeded ${MAX_LEGACY_PAGES_PER_FOLDER} pages${parentId ? ` in folder ${parentId}` : ""}`,
            { parentId, pages: pagesRead }
          );
        }
        seenCursors.add(page.next);
        cursor = page.next;
      }
    }
    return results;
  };

  const listAllProjectAssetsGeneric = async (projectId: string | undefined): Promise<AssetRow[]> => {
    const where: Row[] = [];
    if (projectId) {
      const personalId = `personal:${ownerId}`;
      if (projectId === "default" || projectId === personalId) {
        where.push({ column: "project_id", op: "in", value: ["default", personalId] });
      } else {
        where.push({ column: "project_id", op: "=", value: projectId });
      }
    }
    const seenIds = new Set<string>();
    const seenCursors = new Set<string>();
    const results: AssetRow[] = [];
    let cursor: string | null = null;
    while (true) {
      const params: Row = {
        kind: "asset",
        where,
        order: [{ column: "created_at", direction: "desc" }],
        limit: 1000
      };
      if (cursor) params.cursor = cursor;
      const page = pageOf(
        await call("rows.list", params, undefined, {
          requireCapabilities: GENERIC_CAPABILITIES
        })
      );
      for (const entry of page.rows) {
        const id = text(entry, "id");
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        results.push(normalizeAssetRow(entry));
      }
      if (!page.next) break;
      if (seenCursors.has(page.next)) {
        throw incompleteError(`Generic asset listing repeated pagination cursor "${page.next}"`, {
          cursor: page.next
        });
      }
      seenCursors.add(page.next);
      cursor = page.next;
    }
    return results;
  };

  const searchAssets: NonNullable<ProcessingContextModelInterfaces["searchAssets"]> = async ({
    query,
    projectId,
    contentType,
    limit,
    cursor
  }): Promise<AssetSearchResult> => {
    const normalizedProjectId = typeof projectId === "string" && projectId.trim() ? projectId.trim() : undefined;
    let rows: AssetRow[];
    if (canUseGeneric()) {
      try {
        rows = await listAllProjectAssetsGeneric(normalizedProjectId);
      } catch (error) {
        if (codeOf(error) === "missing_capability") {
          rows = await listAllProjectAssetsLegacy(normalizedProjectId, contentType);
        } else {
          throw error;
        }
      }
    } else {
      rows = await listAllProjectAssetsLegacy(normalizedProjectId, contentType);
    }

    const contentTypePrefix =
      typeof contentType === "string" ? contentType.trim().toLowerCase() : "";
    const includeFolders = contentTypePrefix.startsWith("folder");
    const filtered = rows.filter((asset) => {
      const ct = typeof asset.content_type === "string" ? asset.content_type.toLowerCase() : "";
      if (!includeFolders && ct === "folder") return false;
      if (contentTypePrefix && !ct.startsWith(contentTypePrefix)) return false;
      return true;
    });

    const resolvedLimit =
      typeof limit === "number" && Number.isFinite(limit) && limit >= 0
        ? Math.floor(limit)
        : 50;
    const parsedOffset =
      typeof cursor === "string" && /^\d+$/.test(cursor.trim())
        ? Number.parseInt(cursor.trim(), 10)
        : 0;
    const offset = Number.isSafeInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
    const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
    const matchedFields: Record<string, string> = {};

    if (!needle) {
      filtered.sort(
        (a, b) =>
          (b.created_at ?? "").localeCompare(a.created_at ?? "") ||
          a.id.localeCompare(b.id)
      );
      const page = filtered.slice(offset, offset + resolvedLimit);
      const nextCursor =
        offset + page.length < filtered.length ? String(offset + page.length) : null;
      return {
        assets: page,
        total: filtered.length,
        matchedFields,
        nextCursor
      };
    }

    const scored: Array<{ asset: AssetRow; rank: number; field: string }> = [];
    for (const asset of filtered) {
      const hit = matchAssetField(asset, needle);
      if (hit) {
        scored.push({ asset, rank: hit.rank, field: hit.field });
      }
    }
    scored.sort(
      (a, b) =>
        a.rank - b.rank ||
        (b.asset.created_at ?? "").localeCompare(a.asset.created_at ?? "") ||
        a.asset.id.localeCompare(b.asset.id)
    );
    const page = scored.slice(offset, offset + resolvedLimit);
    for (const entry of page) {
      matchedFields[entry.asset.id] = entry.field;
    }
    const nextCursor =
      offset + page.length < scored.length ? String(offset + page.length) : null;
    return {
      assets: page.map((entry) => entry.asset),
      total: scored.length,
      matchedFields,
      nextCursor
    };
  };

  // ── 8. Messages create (createMessage & createHostMessage over rows.write) ─

  const createMessageGeneric = async (
    body: Row,
    ensureThread: boolean
  ): Promise<Row> => {
    if (!canUseGeneric()) {
      const legacyBody = ensureThread && body.thread_id ? { ...body, ensure_thread: true } : body;
      const reply = (await call("messages.create", {}, legacyBody)).payload;
      return isRecord(reply) ? reply : {};
    }
    const role = typeof body.role === "string" && body.role.length > 0 ? body.role : "";
    if (!role) throw validationError("chat.messages.create requires a role");
    const workflowId = typeof body.workflow_id === "string" && body.workflow_id ? body.workflow_id : null;
    const rawThreadId = typeof body.thread_id === "string" ? body.thread_id : "";

    let threadId = rawThreadId;
    let threadProjectId = "default";
    let createThreadOp: Row | null = null;
    const nowIso = now().toISOString();

    if (threadId) {
      const existingThread = await row("thread", threadId);
      if (existingThread) {
        threadId = text(existingThread, "id") || threadId;
        threadProjectId = text(existingThread, "project_id") || "default";
      } else if (ensureThread) {
        createThreadOp = {
          put: "thread",
          values: {
            id: threadId,
            user_id: ownerId,
            project_id: "default",
            workflow_id: workflowId,
            title: "New Thread",
            kind: "chat",
            created_at: nowIso,
            updated_at: nowIso
          }
        };
      } else {
        throw notFoundError(`Thread not found: ${threadId}`);
      }
    } else {
      threadId = newId();
      createThreadOp = {
        put: "thread",
        values: {
          id: threadId,
          user_id: ownerId,
          project_id: "default",
          workflow_id: workflowId,
          title: "New Thread",
          kind: "chat",
          created_at: nowIso,
          updated_at: nowIso
        }
      };
    }

    let createdAt = nowIso;
    if (!createThreadOp) {
      try {
        const latestPage = pageOf(
          await call(
            "rows.list",
            {
              kind: "message",
              where: [{ column: "thread_id", op: "=", value: threadId }],
              order: [{ column: "created_at", direction: "desc" }],
              columns: ["created_at"],
              limit: 1
            },
            undefined,
            { requireCapabilities: GENERIC_CAPABILITIES }
          )
        );
        const lastCreatedAt = latestPage.rows[0] ? text(latestPage.rows[0], "created_at") : "";
        if (lastCreatedAt) {
          createdAt = nextIsoAfter(lastCreatedAt, now);
        }
      } catch (listError) {
        if (codeOf(listError) === "missing_capability") {
          const legacyBody = ensureThread && body.thread_id ? { ...body, ensure_thread: true } : body;
          const reply = (await call("messages.create", {}, legacyBody)).payload;
          return isRecord(reply) ? reply : {};
        }
        throw listError;
      }
    }

    const requestedId =
      typeof body.id === "string" && /^[0-9a-f]{32}$/.test(body.id) ? body.id : undefined;

    const buildMessageValues = (id: string): Row => {
      const values: Row = {
        id,
        user_id: ownerId,
        thread_id: threadId,
        role,
        content: body.content ?? null,
        created_at: createdAt
      };
      for (const field of [
        "name",
        "tool_calls",
        "tool_call_id",
        "input_files",
        "output_files",
        "provider",
        "model",
        "cost",
        "workflow_id",
        "graph",
        "tools",
        "collections",
        "agent_mode",
        "help_mode",
        "agent_execution_id",
        "execution_event_type",
        "workflow_target",
        "media_generation",
        "provider_session",
        "turn_context"
      ] as const) {
        if (body[field] !== undefined) values[field] = body[field];
      }
      return values;
    };

    const runPut = async (id: string): Promise<Row> => {
      const values = buildMessageValues(id);
      const ops: Row[] = createThreadOp ? [createThreadOp, { put: "message", values }] : [{ put: "message", values }];
      const events: Row[] = createThreadOp
        ? [
            { kind: "thread", id: threadId, projectId: answeredProject(ownerId, threadProjectId), change: "created" },
            { kind: "message", id, projectId: answeredProject(ownerId, threadProjectId), change: "created" }
          ]
        : [{ kind: "message", id, projectId: answeredProject(ownerId, threadProjectId), change: "created" }];
      const results = await genericWrite(ops, events);
      const written = results[ops.length - 1] ?? values;
      return {
        type: "message",
        ...written,
        updated_at: text(written, "created_at") || createdAt,
        project_id: answeredProject(ownerId, threadProjectId)
      };
    };

    const initialId = requestedId ?? newId();
    try {
      return await runPut(initialId);
    } catch (error) {
      if (codeOf(error) === "missing_capability") {
        const legacyBody = ensureThread && body.thread_id ? { ...body, ensure_thread: true } : body;
        const reply = (await call("messages.create", {}, legacyBody)).payload;
        return isRecord(reply) ? reply : {};
      }
      if (codeOf(error) === "conflict" && requestedId !== undefined) {
        return await runPut(newId());
      }
      throw error;
    }
  };

  const createMessage: NonNullable<GenericRowOpsMethods["createMessage"]> = async ({ req }) => {
    const body: Row = isRecord(req) ? { ...req } : {};
    return trusted(await createMessageGeneric(body, Boolean(body.thread_id)));
  };

  const createHostMessage: NonNullable<GenericRowOpsMethods["createHostMessage"]> = async ({ input }) => {
    const body: Row = isRecord(input) ? { ...input } : {};
    return trusted(await createMessageGeneric(body, false));
  };

  return {
    getSetting,
    listSettings,
    setSetting,
    listToolRules,
    setToolRule,
    createThread,
    updateThread,
    deleteThread,
    createProject,
    updateProject,
    deleteProject,
    upsertEntity,
    updateEntity,
    deleteEntity,
    updateAsset,
    createMessage,
    createHostMessage,
    searchAssets
  };
}
