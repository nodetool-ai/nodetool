import { printTable } from "@nodetool-ai/pack-manager/commands/output";
import { refusePackInstallsInProcess } from "@nodetool-ai/pack-manager/packs/install-process";
import { configureCliPackHost, registerPackCommands, loadInstalledCommandFeature, loadCliPackSnapshot, CliFeatureNotInstalledError } from "@nodetool-ai/pack-manager";
import { z } from "zod";
import { Command, InvalidArgumentError } from "commander";
import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, extname, basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getDefaultDbPath } from "@nodetool-ai/config";
import { classifySqliteTarget } from "@nodetool-ai/config/writer-lock";
import {
  ClientErrorCode,
  DaemonCapability,
  DaemonClient,
  DaemonError,
  SHIPPED_DAEMON_VERSION,
  WIRE_VERSION
} from "@nodetool-ai/daemon-client";
import {
  isPostgresConnectionUrl,
  type ConfiguredUsersStatus
} from "@nodetool-ai/native-services/backend-selection";
import {
  readConfiguredUserIdsReadOnly,
  resolveHostAnchorMetadata,
  resolveHostPackageVersion
} from "@nodetool-ai/native-services/locator";
import {
  collectNativeDiagnostics,
  compareCanonicalPathsReadOnly,
  formatNativeDiagnosticsSummary,
  type CollectNativeDiagnosticsOptions,
  type LiveDaemonProbeResult,
  type NativeDiagnosticsFamilyAnchor
} from "@nodetool-ai/native-services/diagnostics";
import { createMinimalServer, OPTIONAL_FEATURE_CATALOG, resolveMinimalServerBackend, type MinimalServerOptions } from "@nodetool-ai/server-minimal";
import { createCoreExecutionHost, type SavedGraph } from "@nodetool-ai/nodes-core";
import { OpenAITextProvider, isSafePublicHttpsUrl, type TextUsage } from "@nodetool-ai/runtime-core";
import { createSqliteRepository } from "@nodetool-ai/database-sqlite";
import { decrypt, encrypt } from "@nodetool-ai/security-core";
import { COMMAND_FEATURES } from "./commandFeatures.js";
import { featureRecovery } from "@nodetool-ai/server-features";
import { cliFailureSchema, jsonDocumentSchema, type JsonDocument } from "./errors.js";
import { providerStates, type ProviderState } from "./providerStatus.js";
import { localSecretStorePath, usesDaemonLocalSecretStore, withLocalSecretStore, type SecretMigration } from "./localSecrets.js";
import { missingCredentialMessage, type SecretStoreState } from "./envCatalogue.js";
import { registerEnvCommands, type EnvCommandDeps } from "./envCommands.js";
import { describeEnvLoad, extractEnvFileFlag, loadCliEnvironment, type EnvLoadResult } from "./envFiles.js";

const WORKFLOW_SUBCOMMANDS = new Set(["examples", "export-script", "export-dsl", "export-example", "export-bundle", "import-bundle"]);

export interface CliOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly argv?: readonly string[];
  readonly stdout?: (value: string) => void;
  /** Diagnostics that must stay off stdout, such as warnings about ignored parameters. Defaults to process.stderr. */
  readonly stderr?: (value: string) => void;
  readonly fetch?: typeof fetch;
  /** Env files applied at startup, so `nodetool env check` can name each variable's source. */
  readonly envLoad?: EnvLoadResult;
  readonly cwd?: string;
  /** Optional read-only diagnostics overrides for deterministic cross-platform tests. */
  readonly nativeDiagnostics?: Partial<CollectNativeDiagnosticsOptions>;
}
/** Default model for `nodetool text` when neither --model nor NODETOOL_TEXT_MODEL is set. */
export const DEFAULT_TEXT_MODEL = "gpt-4.1-mini";
/** Local single-user ID shared with the desktop app and the installed command features. */
export const DEFAULT_LOCAL_USER_ID = "1";
const QUICK_START = `
Quick start (no server, no packs). Set the key of any provider you use:
  nodetool info                                 show each provider's credential state
  nodetool providers list                       providers enabled by credentials, packs or local runtimes
  nodetool providers list --all                 include providers that still need setup
  nodetool text "Write a haiku about rivers"    one-shot completion on an OpenAI-compatible endpoint (default model ${DEFAULT_TEXT_MODEL})
  echo "Summarize this" | nodetool text -m gpt-4.1 --system "Be brief"
  nodetool nodes --example > flow.json          workflow using only built-in nodes
  nodetool run flow.json --params '{"topic":"rivers"}'
  nodetool packs list                           optional features (chat, agents, media nodes)

Pick a provider: \`nodetool agent run -p <provider> --objective "..."\` (cli-chat feature) works with
chat-capable providers in \`nodetool providers list\`, for example anthropic, claude_agent_sdk or openrouter.
\`nodetool generate <provider> <model> <prompt> --kind image|speech|video\` (cli-workflow feature) makes media.

Environment: the CLI loads ./.env.local, ./.env, ~/.nodetool/.env and ~/.env at startup (real
environment variables win; --env-file or NODETOOL_ENV_FILE adds a file first).
  nodetool env check --json                     every variable, its status and its source (never values)
  nodetool env list                             every variable the CLI reads, and which commands read it
Common variables: OPENAI_API_KEY, OPENAI_BASE_URL (an OpenAI-compatible endpoint on a public HTTPS host),
NODETOOL_TEXT_MODEL, NODETOOL_USER_ID (default "${DEFAULT_LOCAL_USER_ID}"), SECRETS_MASTER_KEY
(only for the encrypted secret store and serve), NODETOOL_DATA_DIR (serve's data, default
./nodetool-data), NODETOOL_API_URL and NODETOOL_API_TOKEN (only for server commands).
Local secrets live in the database every run reads (DB_PATH, or nodetool.sqlite3 in the
NodeTool data directory). \`nodetool info\` prints its path.
Commands marked "Requires ... feature" need \`nodetool packs add <feature> --yes\`.
`;
interface ExampleWorkflow {
  readonly name: string;
  readonly graph: {
    readonly nodes: readonly { readonly id: string; readonly type: string; readonly properties: Readonly<Record<string, string>> }[];
    readonly edges: readonly { readonly source: string; readonly sourceHandle: string; readonly target: string; readonly targetHandle: string }[];
  };
}
/** A two-node-input workflow that runs on the built-in nodes with only OPENAI_API_KEY. */
export function exampleWorkflow(model: string): ExampleWorkflow {
  return {
    name: "Haiku",
    graph: {
      nodes: [
        { id: "topic", type: "nodetool.input.StringInput", properties: { name: "topic", value: "autumn" } },
        { id: "prompt", type: "nodetool.text.Template", properties: { string: "Write a haiku about {{ topic }}." } },
        { id: "llm", type: "openai.text.ChatComplete", properties: { model } },
        { id: "result", type: "nodetool.output.Output", properties: { name: "haiku" } }
      ],
      edges: [
        { source: "topic", sourceHandle: "output", target: "prompt", targetHandle: "topic" },
        { source: "prompt", sourceHandle: "output", target: "llm", targetHandle: "prompt" },
        { source: "llm", sourceHandle: "output", target: "result", targetHandle: "value" }
      ]
    }
  };
}
/** Read stdin to the end. Chunks are joined before decoding, so a UTF-8 character split across two chunks survives. */
export async function readStream(stream: AsyncIterable<string | Uint8Array>): Promise<string> {
  const chunks: Buffer[] = [];
  // A stream with an encoding set yields strings, which Buffer.from encodes back to UTF-8.
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}
function readStdin(): Promise<string> {
  return readStream(process.stdin);
}
function isAuthoredSource(file: string): boolean {
  return [".ts", ".js", ".mts", ".mjs", ".cts", ".cjs"].includes(extname(file).toLowerCase());
}

/** Build the separately installable execution CLI command tree. */
const CONTENT_TYPES: ReadonlyMap<string, string> = new Map(Object.entries({
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".flac": "audio/flac",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".json": "application/json", ".pdf": "application/pdf", ".glb": "model/gltf-binary"
}));
/** The upload content type for a file name. Unknown extensions stay binary. */
export function contentTypeFor(file: string): string {
  return CONTENT_TYPES.get(extname(file).toLowerCase()) ?? "application/octet-stream";
}
const nodeToolNotFoundSchema = z.object({ error: z.string() }).strict();
/** A NodeTool route answers a missing resource with `{error}`. Fastify's default 404 for an unknown route also has `message` and `statusCode`. */
export function isNodeToolNotFound(payload: JsonDocument | undefined): boolean {
  return nodeToolNotFoundSchema.safeParse(payload).success;
}
/** `nodetool serve` loads only the features in NODETOOL_FEATURES, so give the CLI steps, not the embedding API text. */
/** The server returns at most this many workflows per page. */
const MAX_WORKFLOW_PAGE_SIZE = 500;
/** Parse `--limit` as a whole page size, so a typo fails before any request. */
export function parsePageSize(value: string): number {
  const size = /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_WORKFLOW_PAGE_SIZE) {
    throw new InvalidArgumentError(`must be a whole number from 1 to ${MAX_WORKFLOW_PAGE_SIZE} (got "${value}")`);
  }
  return size;
}
/** Parse `--port` as a whole number from 0 (any free port) to 65535, so an empty or mistyped value fails instead of binding a random port. */
export function parseListenPort(value: string): number {
  const port = /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  if (!Number.isInteger(port) || port > 65535) {
    throw new Error(`--port (or PORT) must be a whole number from 0 to 65535 (got "${value}")`);
  }
  return port;
}
/**
 * An API path resolved under the server URL. The path is joined to the URL's
 * own path, so a server behind a reverse proxy at `https://host/nodetool`
 * keeps its prefix: `new URL("/api/x", base)` would drop it.
 */
export function serverUrl(apiUrl: string, path: string): URL {
  return new URL(path.replace(/^\/+/, ""), `${apiUrl.replace(/\/+$/, "")}/`);
}
/** A URL with its credentials, query and fragment removed, safe to print in a diagnostic. */
export function displayEndpoint(url: URL): string {
  return `${url.origin}${url.pathname}`;
}
const FETCH_FAILED_REASON = "the request failed before the server answered";
/** The transport reason behind a failed fetch: Node puts the system error (ECONNREFUSED, ENOTFOUND) on `cause`. */
export function transportReason(error: Error): string {
  const reasons: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current instanceof Error && depth < 4; depth += 1) {
    const parsedCode = z.object({ code: z.string() }).safeParse(current);
    const code = parsedCode.success ? parsedCode.data.code : undefined;
    const message = current.message && current.message !== "fetch failed" ? current.message : undefined;
    const reason = code && message && !message.includes(code) ? `${code}: ${message}` : message ?? code;
    if (reason && !reasons.includes(reason)) { reasons.push(reason); }
    current = current.cause;
  }
  return reasons.join(": ") || FETCH_FAILED_REASON;
}
function serverRecovery<T extends { recovery?: readonly { configuration?: string; restart?: string }[] }>(failure: T): T {
  if (!failure.recovery) { return failure; }
  return { ...failure, recovery: failure.recovery.map(item => ({ ...item,
    configuration: "Serve every installed pack with `nodetool server serve` (install it with `nodetool packs add cli-server --yes`), or add the feature to NODETOOL_FEATURES for `nodetool serve`.",
    restart: "Restart the server, then run the workflow again." })) };
}
const inputNodeSchema = z.object({ id: z.string(), type: z.string(), name: z.string().optional(), properties: z.object({ name: z.string().optional().catch(undefined) }).optional().catch(undefined) });
/** The parameter names a graph's input nodes accept, keyed the way the runner reads them: the `name` property, then the node name, then its id. */
export function declaredInputNames(graph: SavedGraph): string[] {
  const nodes = z.object({ nodes: z.array(z.unknown()) }).safeParse(graph);
  if (!nodes.success) { return []; }
  const names: string[] = [];
  for (const candidate of nodes.data.nodes) {
    const node = inputNodeSchema.safeParse(candidate);
    if (!node.success || !(node.data.type.startsWith("nodetool.input.") || node.data.type === "test.Input")) { continue; }
    const name = node.data.properties?.name?.trim() || node.data.name || node.data.id;
    if (!names.includes(name)) { names.push(name); }
  }
  return names;
}
/** A warning for --params keys that no input node reads, or undefined when every key is used. */
export function unusedParamsWarning(paramNames: readonly string[], declared: readonly string[]): string | undefined {
  const unused = paramNames.filter(key => !declared.includes(key));
  if (!unused.length) { return undefined; }
  const inputs = declared.length ? `Declared inputs: ${declared.join(", ")}.` : "The workflow declares no inputs.";
  return `Warning: --params ${unused.length === 1 ? "key" : "keys"} ${unused.join(", ")} ${unused.length === 1 ? "matches" : "match"} no workflow input and ${unused.length === 1 ? "was" : "were"} ignored. ${inputs}`;
}
/** Explain why OPENAI_BASE_URL was refused, without printing credentials, query or fragment. */
export function rejectedBaseUrlMessage(baseUrl: string): string {
  let shown = "the configured value";
  try { shown = displayEndpoint(new URL(baseUrl)); } catch { /* Not a URL: describe it without echoing it. */ }
  return `OPENAI_BASE_URL (${shown}) is refused by the outbound URL policy: the endpoint must use https and a public host, not localhost, a private or link-local address, or a .local or .internal name. Unset OPENAI_BASE_URL to use api.openai.com.`;
}
export function createProgram(options: CliOptions = {}): Command {
  const env = options.env ?? process.env;
  const output = options.stdout ?? (value => process.stdout.write(value));
  const diagnostic = options.stderr ?? (value => process.stderr.write(value));
  const transport = options.fetch ?? fetch;
  const featureCatalog = new Map(OPTIONAL_FEATURE_CATALOG.map(feature => [feature.id, feature]));
  const print = (value: JsonDocument | undefined): void => {
    const text = z.string().safeParse(value);
    output(`${text.success ? text.data : JSON.stringify(value, null, 2)}\n`);
  };
  const version = z.object({ version: z.string() }).parse(JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))).version;
  const program = new Command("nodetool").description("NodeTool workflow runner, LLM client and execution server").version(version);
  program.configureOutput({ writeOut: output });
  program.addHelpText("after", QUICK_START);
  program.option("--api-url <url>", "Server URL", env.NODETOOL_API_URL ?? "http://127.0.0.1:7777").option("--token <token>", "Authentication token (or NODETOOL_API_TOKEN)", env.NODETOOL_API_TOKEN)
    .option("--env-file <path>", "Load this env file before ./.env.local, ./.env, ~/.nodetool/.env and ~/.env (or NODETOOL_ENV_FILE)");
  const directory = (): string => resolve(env.NODETOOL_DATA_DIR ?? "./nodetool-data");
  const owner = (): string => env.NODETOOL_USER_ID || DEFAULT_LOCAL_USER_ID;
  const hasToken = (): boolean => Boolean(program.opts<{ token?: string }>().token);
  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const flags = program.opts<{ apiUrl: string; token?: string }>();
    if (!flags.token) throw new Error("Set NODETOOL_API_TOKEN or --token");
    const url = serverUrl(flags.apiUrl, path);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Server URL must use HTTP(S) without credentials");
    const method = (init.method ?? "GET").toUpperCase();
    let response: Response;
    try {
      response = await transport(url, { ...init, headers: { authorization: `Bearer ${flags.token}`, ...init.headers }, redirect: "error" });
    } catch (error) {
      throw new Error(`${method} ${displayEndpoint(url)} failed: ${error instanceof Error ? transportReason(error) : FETCH_FAILED_REASON}. Is the server running? Start one with \`nodetool serve\`, or set NODETOOL_API_URL or --api-url.`, { cause: error });
    }
    if (!response.ok) {
      const text = await response.text();
      let payload: JsonDocument | undefined;
      try { payload = JSON.parse(text); } catch { payload = undefined; }
      const hint = response.status === 404 && !isNodeToolNotFound(payload) ? ` (no NodeTool route at ${url.pathname}: is ${flags.apiUrl} a server started with \`nodetool serve\`? Set NODETOOL_API_URL or --api-url)` : "";
      const error = new Error(`Server returned ${response.status}${hint}: ${text}`);
      const structured = cliFailureSchema.safeParse(payload);
      if (structured.success) { Object.assign(error, serverRecovery(structured.data)); }
      throw error;
    }
    return response;
  }
  async function json(path: string, method = "GET", body?: JsonDocument): Promise<JsonDocument> {
    const init: RequestInit = { method };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers = { "content-type": "application/json" }; }
    const response = await request(path, init);
    return response.status === 204 ? { ok: true } : jsonDocumentSchema.parse(await response.json());
  }
  const segment = (value: string): string => encodeURIComponent(value);
  async function fileJson(path: string): Promise<JsonDocument> { return JSON.parse(await readFile(path, "utf8")); }
  function workflowGraph(document: JsonDocument): SavedGraph {
    const wrapper = z.record(z.string(), z.unknown()).safeParse(document);
    return wrapper.success && "graph" in wrapper.data ? wrapper.data.graph : document;
  }
  function requireMasterKey(purpose: string): string {
    const masterKey = env.SECRETS_MASTER_KEY;
    if (!masterKey || masterKey.length < 32) {
      throw new Error(`Set SECRETS_MASTER_KEY (at least 32 characters, e.g. \`openssl rand -base64 32\`) to ${purpose}: export it, or add SECRETS_MASTER_KEY=... to ~/.nodetool/.env (mode 600), which every command loads. Keep it: secrets stored with one key cannot be read with another. \`nodetool env check\` shows where each variable comes from.`);
    }
    return masterKey;
  }
  const reportMigration = (migration: SecretMigration, target: string): void => {
    process.stderr.write(`Copied ${migration.copied.length} secret(s) (${migration.copied.join(", ")}) from ${migration.from} to ${target}, the store every run reads.\n`);
  };
  /**
   * The local secret store, shared with every run (`node run`, chat, the desktop
   * app). Secrets from the store older releases used are copied in once.
   */
  function withSecretStore<T>(operate: (repository: ReturnType<typeof createSqliteRepository>) => Promise<T>): Promise<T>;
  function withSecretStore<T>(operate: (repository: ReturnType<typeof createSqliteRepository>) => Promise<T>, create: false): Promise<T | null>;
  function withSecretStore<T>(operate: (repository: ReturnType<typeof createSqliteRepository>) => Promise<T>, create = true): Promise<T | null> {
    const options = { env, userId: owner(), onMigrated: reportMigration };
    return create ? withLocalSecretStore({ ...options, create: true }, operate) : withLocalSecretStore({ ...options, create: false }, operate);
  }
  const usingDaemonSecretStore = (): boolean => usesDaemonLocalSecretStore(env, owner());
  /** The local user's secrets that decrypt with SECRETS_MASTER_KEY, by key. */
  async function decryptedSecrets(): Promise<Map<string, string>> {
    const masterKey = env.SECRETS_MASTER_KEY;
    if (!masterKey) return new Map();
    const userId = owner();
    const values = await withSecretStore(async repository => {
      const found = new Map<string, string>();
      for (const row of await repository.list("secrets", userId)) {
        try { found.set(String(row.key), decrypt(masterKey, userId, z.string().parse(row.encrypted_value))); }
        catch { /* Stored under another master key: no run can read it with this one. */ }
      }
      return found;
    }, false);
    return values ?? new Map();
  }
  /** Names in the local store and which of them decrypt with SECRETS_MASTER_KEY. Never returns values. */
  async function secretStoreState(): Promise<SecretStoreState> {
    const path = localSecretStorePath(env);
    let names: string[] = [];
    try { names = await withSecretStore(async repository => (await repository.list("secrets", owner())).map(row => String(row.key)), false) ?? []; }
    catch { /* An unreadable database holds nothing a run can use. */ }
    if (usingDaemonSecretStore()) {
      return { path, exists: existsSync(path), names: new Set(names), readable: new Set(names), masterKey: "set" };
    }
    const masterKey = env.SECRETS_MASTER_KEY;
    const readable = masterKey ? new Set((await decryptedSecrets().catch(() => new Map<string, string>())).keys()) : new Set<string>();
    return { path, exists: existsSync(path), names: new Set(names), readable, masterKey: !masterKey ? "missing" : masterKey.length < 32 ? "too short" : "set" };
  }
  /** Read a secret from the local encrypted store, when one exists and a master key is configured. */
  async function storedSecret(key: string): Promise<string | undefined> {
    if (usingDaemonSecretStore()) {
      const userId = owner();
      const value = await withSecretStore(async repository => {
        const row = await repository.get("secrets", userId, key);
        const parsed = z.string().safeParse(row?.value);
        return parsed.success ? parsed.data : undefined;
      }, false);
      return value ?? undefined;
    }
    return (await decryptedSecrets()).get(key);
  }
  /** Stored tenant secret first, then the process environment. */
  async function provider(): Promise<OpenAITextProvider> {
    const apiKey = (await storedSecret("OPENAI_API_KEY")) ?? env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error(`${missingCredentialMessage("OPENAI_API_KEY", await secretStoreState())} Set OPENAI_BASE_URL to use another OpenAI-compatible endpoint.`);
    }
    const baseURL = env.OPENAI_BASE_URL;
    if (baseURL && !isSafePublicHttpsUrl(baseURL)) { throw new Error(rejectedBaseUrlMessage(baseURL)); }
    return new OpenAITextProvider(baseURL ? { fetch: transport, apiKey, baseURL } : { fetch: transport, apiKey });
  }
  /** NODETOOL_TOKENS maps tokens to users; a single NODETOOL_API_TOKEN serves NODETOOL_USER_ID. */
  function serverTokens(): ReadonlyServerTokens {
    if (env.NODETOOL_TOKENS) {
      let parsed: unknown;
      try { parsed = JSON.parse(env.NODETOOL_TOKENS); } catch { parsed = undefined; }
      const tokens = z.record(z.string().min(1), z.string().min(1)).safeParse(parsed);
      if (!tokens.success || Object.keys(tokens.data).length === 0) throw new Error("NODETOOL_TOKENS must be a JSON object mapping bearer tokens to user IDs, e.g. {\"<token>\":\"1\"}");
      return tokens.data;
    }
    if (env.NODETOOL_API_TOKEN) return { [env.NODETOOL_API_TOKEN]: owner() };
    throw new Error("Set NODETOOL_API_TOKEN (at least 32 characters, e.g. `export NODETOOL_API_TOKEN=\"$(openssl rand -hex 32)\"`) so clients can authenticate, or NODETOOL_TOKENS for several users. Local commands (text, run, nodes, secrets) do not need a server.");
  }
  function executionHost(): ReturnType<typeof createCoreExecutionHost> {
    const nodeFeatures: Record<string, string[]> = {};
    for (const feature of OPTIONAL_FEATURE_CATALOG) {
      for (const type of feature.nodeTypes ?? []) {
        const owners = nodeFeatures[type] ?? [];
        owners.push(feature.id);
        nodeFeatures[type] = owners;
      }
    }
    return createCoreExecutionHost({ nodeFeatures, provider: async () => provider() });
  }
  function validationIssues(host: ReturnType<typeof createCoreExecutionHost>, graph: SavedGraph) {
    return host.validate(graph).map(issue => {
      if (!issue.featureIds?.length) { return issue; }
      const recovery = issue.featureIds.map(id => {
        const descriptor = featureCatalog.get(id);
        // The CLI runs pack nodes through the cli-workflow feature, not a
        // configured server, so the server configuration text does not apply.
        return { ...featureRecovery(id, descriptor?.packageName, descriptor?.packId),
          configuration: "Install the workflow feature with `nodetool packs add cli-workflow --yes`. It loads every installed pack.",
          restart: "Run the command again." };
      });
      return { ...issue, recovery };
    });
  }
  function validationError(issues: ReturnType<typeof validationIssues>): Error {
    const featureIssues = issues.filter(issue => issue.featureIds?.length);
    return Object.assign(new Error("Workflow validation failed"), {
      code: featureIssues[0]?.code ?? "WORKFLOW_VALIDATION_FAILED",
      featureIds: [...new Set(featureIssues.flatMap(issue => issue.featureIds ?? []))],
      recovery: featureIssues.flatMap(issue => "recovery" in issue ? issue.recovery ?? [] : []),
      validation_issues: issues
    });
  }
  async function delegateAuthoredSource(file: string): Promise<boolean> {
    if (!isAuthoredSource(file)) { return false; }
    const feature = await loadInstalledCommandFeature(import.meta.url, "cli-workflow");
    await feature.run((options.argv ?? process.argv).slice(2));
    return true;
  }
  async function executeFile(file: string, parameters: string): Promise<void> {
    if (await delegateAuthoredSource(file)) { return; }
    const document = await fileJson(file);
    const graph = workflowGraph(document);
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    process.once("SIGINT", abort);
    try {
      const host = executionHost();
      const issues = validationIssues(host, graph);
      if (issues.length) { print({ valid: false, issues }); throw validationError(issues); }
      const params = z.record(z.string(), z.unknown()).parse(JSON.parse(parameters));
      const warning = unusedParamsWarning(Object.keys(params), declaredInputNames(graph));
      if (warning) { diagnostic(`${warning}\n`); }
      print(await host.run({ graph, params, signal: controller.signal, userId: owner(), jobId: "cli-local", emit: () => {} }));
    } finally { process.removeListener("SIGINT", abort); }
  }
  /**
   * Secret names a run can resolve from the local store. Without
   * SECRETS_MASTER_KEY every stored name counts, because a run may take the key
   * from the system keychain. With it, only names that decrypt under it count.
   */
  async function storedKeyNames(): Promise<Set<string>> {
    try {
      if (usingDaemonSecretStore()) {
        return new Set(await withSecretStore(async repository => (await repository.list("secrets", owner())).map(row => String(row.key)), false) ?? []);
      }
      if (env.SECRETS_MASTER_KEY) return new Set((await decryptedSecrets()).keys());
      return new Set(await withSecretStore(async repository => (await repository.list("secrets", owner())).map(row => String(row.key)), false) ?? []);
    } catch {
      return new Set();
    }
  }
  async function installedPackIds(): Promise<Set<string>> {
    try { return new Set((await loadCliPackSnapshot()).packs.map(pack => pack.id)); }
    catch { return new Set(); }
  }
  async function currentProviderStates(): Promise<ProviderState[]> {
    const oauth = readOnlyOAuthProviders();
    return providerStates({
      env,
      storedKeys: await storedKeyNames(),
      oauthProviders: oauth.active,
      expiredOAuthProviders: oauth.expired,
      installedPacks: await installedPackIds()
    });
  }
  const credentialStatus = (state: ProviderState): string => {
    if (state.source === "claude CLI") return "found";
    if (state.source === "pack" || state.source === "runtime") return "installed";
    if (state.source) return `set (${state.source})`;
    if (state.requires === "claude CLI") return "not found";
    return state.requires.startsWith("pack ") || state.requires.startsWith("runtime ") ? "not installed" : "not set";
  };
  const usableProviders = async (): Promise<ProviderState[]> => (await currentProviderStates()).filter(state => state.usable);
  const daemonSecretsListSchema = z.object({
    secrets: z.array(z.object({ name: z.string() }).passthrough())
  });
  const sqliteSecretRowSchema = z.object({
    key: z.string(),
    encrypted_value: z.string()
  });
  const sqliteOAuthRowSchema = z.object({
    provider: z.string(),
    encrypted_access_token: z.string(),
    encrypted_refresh_token: z.string().nullable().optional(),
    expires_at: z.string().nullable().optional()
  });
  const incompatibleProtocolSchema = z.object({
    protocol: z.number().int().optional()
  });
  interface ReadOnlyDaemonInspection {
    readonly probe: LiveDaemonProbeResult;
    readonly secretNames: ReadonlySet<string> | null;
  }
  interface LocalDbTargetClassification {
    readonly transient: boolean;
    readonly invalid: boolean;
  }
  function classifyLocalDbTarget(): LocalDbTargetClassification {
    try {
      return {
        transient: classifySqliteTarget(getDefaultDbPath(env)).transient,
        invalid: false
      };
    } catch {
      return { transient: false, invalid: true };
    }
  }
  function redactedLocalSecretStoreLabel(): string {
    try {
      const target = classifySqliteTarget(getDefaultDbPath(env));
      if (target.transient) {
        return target.sqlitePath;
      }
    } catch {
      return "";
    }
    if (env.DB_PATH !== undefined && env.DB_PATH.trim().length > 0) {
      return "<env:DB_PATH>";
    }
    if (env.DATABASE_URL?.trim() && !isPostgresConnectionUrl(env.DATABASE_URL)) {
      return "<env:DATABASE_URL>";
    }
    if (process.platform === "win32" && env.APPDATA?.trim()) {
      return "<env:APPDATA>";
    }
    if (process.platform !== "win32" && env.XDG_DATA_HOME?.trim()) {
      return "<env:XDG_DATA_HOME>";
    }
    try {
      return localSecretStorePath(env);
    } catch {
      return "";
    }
  }
  interface InfoConfiguredUsersResult {
    readonly configuredUserIds?: readonly string[];
    readonly configuredUsersStatus?: ConfiguredUsersStatus;
  }
  interface DefaultFamilyAnchors {
    readonly daemon: NativeDiagnosticsFamilyAnchor;
    readonly "native-runtime": NativeDiagnosticsFamilyAnchor;
  }
  function resolveConfiguredUsersForInfo(
    overrides: Partial<CollectNativeDiagnosticsOptions> | undefined
  ): InfoConfiguredUsersResult {
    if (
      overrides?.configuredUserIds !== undefined ||
      overrides?.apiUserIds !== undefined ||
      overrides?.configuredUsersStatus !== undefined
    ) {
      return {};
    }
    const targetPlatform = overrides?.platform ?? process.platform;
    const homeFromEnv =
      targetPlatform === "win32"
        ? (env.USERPROFILE?.trim() || undefined)
        : (env.HOME?.trim() || undefined);
    const resolvedHome = overrides?.home ?? homeFromEnv;
    const readResult = readConfiguredUserIdsReadOnly({
      env,
      platform: targetPlatform,
      ...(resolvedHome !== undefined ? { home: resolvedHome } : undefined),
      ...(overrides?.usersFile !== undefined ? { usersFile: overrides.usersFile } : undefined),
      ...(overrides?.usersConfigDir !== undefined
        ? { configDir: overrides.usersConfigDir }
        : undefined)
    });
    return {
      configuredUserIds: readResult.status === "known" ? readResult.userIds : [],
      configuredUsersStatus: readResult.status
    };
  }
  function collectInstalledFeatureAnchors(
    snapshot: Awaited<ReturnType<typeof loadCliPackSnapshot>> | null
  ): readonly string[] {
    const anchors: string[] = [];
    const seen = new Set<string>();
    const addDirAnchor = (dir: string | null | undefined): void => {
      if (!dir) {
        return;
      }
      const manifest = join(dir, "package.json");
      if (!seen.has(manifest) && existsSync(manifest)) {
        seen.add(manifest);
        anchors.push(manifest);
      }
    };
    if (snapshot !== null) {
      addDirAnchor(snapshot.projectRoot);
      for (const pack of snapshot.packs) {
        addDirAnchor(pack.packageRoot);
        for (const provided of pack.providedPackages) {
          addDirAnchor(provided.packageRoot);
        }
      }
    }
    const optionalModules = env.NODETOOL_OPTIONAL_NODE_MODULES?.trim();
    if (optionalModules) {
      addDirAnchor(dirname(optionalModules));
      addDirAnchor(optionalModules);
    }
    return anchors;
  }
  function buildDefaultFamilyAnchors(
    additionalRuntimeAnchors: readonly string[]
  ): DefaultFamilyAnchors {
    const daemonMeta = resolveHostAnchorMetadata("daemon", { resolveFrom: import.meta.url });
    const daemonExpectedVersion =
      daemonMeta.expectedVersion ??
      (daemonMeta.resolveFrom !== undefined
        ? resolveHostPackageVersion(daemonMeta.resolveFrom, {
            packageName: daemonMeta.hostPackage
          })
        : undefined);
    const runtimeMeta = resolveHostAnchorMetadata("native-runtime", {
      resolveFrom: import.meta.url,
      ...(additionalRuntimeAnchors.length > 0
        ? { additionalResolveFrom: additionalRuntimeAnchors }
        : undefined)
    });
    const runtimeExpectedVersion =
      runtimeMeta.expectedVersion ??
      (runtimeMeta.resolveFrom !== undefined
        ? resolveHostPackageVersion(runtimeMeta.resolveFrom, {
            packageName: runtimeMeta.hostPackage
          })
        : undefined);
    return {
      daemon: {
        ...(daemonMeta.resolveFrom !== undefined
          ? { resolveFrom: daemonMeta.resolveFrom }
          : undefined),
        ...(daemonMeta.hostPackageDir !== null
          ? { hostPackageDir: daemonMeta.hostPackageDir }
          : undefined),
        ...(daemonExpectedVersion !== undefined
          ? { expectedVersion: daemonExpectedVersion }
          : undefined)
      },
      "native-runtime": {
        ...(runtimeMeta.resolveFrom !== undefined
          ? { resolveFrom: runtimeMeta.resolveFrom }
          : undefined),
        ...(runtimeMeta.hostPackageDir !== null
          ? { hostPackageDir: runtimeMeta.hostPackageDir }
          : undefined),
        ...(runtimeExpectedVersion !== undefined
          ? { expectedVersion: runtimeExpectedVersion }
          : undefined),
        ...(additionalRuntimeAnchors.length > 0
          ? { additionalResolveFrom: additionalRuntimeAnchors }
          : undefined)
      }
    };
  }
  /**
   * Inspect an already-running local daemon strictly read-only (`start: false`).
   * Relies on `DaemonClient.connect({ start: false })` (`endpointFor(..., { createDir: false })`)
   * so zero directories are ever created even if the data directory is missing or
   * vanishes concurrently (`ASTRA2-16`). Computes canonical path match booleans
   * privately and drops raw live `database`/`dataDir` paths (`ASTRA2-15`).
   */
  async function inspectLocalDaemonReadOnly(readSecretNames: boolean): Promise<ReadOnlyDaemonInspection> {
    if (env.NODETOOL_DAEMON === "0") {
      return {
        probe: { state: "skipped", errorCode: "disabled_by_env" },
        secretNames: null
      };
    }
    let rawDiskPath: string;
    try {
      const targetSpec = classifySqliteTarget(getDefaultDbPath(env));
      if (targetSpec.transient) {
        return {
          probe: { state: "skipped", errorCode: "transient_database" },
          secretNames: null
        };
      }
      rawDiskPath = targetSpec.rawDiskPath;
    } catch {
      return {
        probe: { state: "skipped", errorCode: "invalid_database" },
        secretNames: null
      };
    }
    try {
      const client = await DaemonClient.connect({
        database: rawDiskPath,
        identity: { kind: "trusted", name: "nodetool-cli-info" },
        start: false,
        want: [],
        unrefWhenIdle: true
      });
      try {
        const welcome = client.welcome;
        let secretNames: Set<string> | null = null;
        if (readSecretNames && client.capabilities.has(DaemonCapability.secrets)) {
          try {
            const reply = await client.call("secrets.list", {});
            const parsed = daemonSecretsListSchema.safeParse(reply.result);
            if (parsed.success) {
              secretNames = new Set<string>();
              for (const entry of parsed.data.secrets) {
                secretNames.add(entry.name);
              }
            }
          } catch {
            // Best-effort read-only key listing; fall through to read-only SQLite when unavailable.
          }
        }
        const databaseMatchesTarget = compareCanonicalPathsReadOnly(welcome.database, rawDiskPath);
        const dataDirMatchesTarget = compareCanonicalPathsReadOnly(
          welcome.dataDir,
          dirname(rawDiskPath)
        );
        return {
          probe: {
            state: "running",
            identity: {
              pid: welcome.daemon.pid,
              protocolVersion: welcome.protocol,
              version: welcome.daemon.version,
              capabilities: [...welcome.capabilities],
              databaseMatchesTarget,
              dataDirMatchesTarget
            }
          },
          secretNames
        };
      } finally {
        await client.close();
      }
    } catch (error) {
      if (error instanceof DaemonError) {
        if (
          error.code === ClientErrorCode.noDaemon ||
          (error.code === ClientErrorCode.validation && error.message.includes("not a directory"))
        ) {
          return {
            probe: { state: "not-running", errorCode: "not_running" },
            secretNames: null
          };
        }
        if (error.code === "incompatible") {
          const parsedDetails = incompatibleProtocolSchema.safeParse(error.details);
          const protocol = parsedDetails.success ? parsedDetails.data.protocol : undefined;
          return {
            probe: {
              state: "incompatible",
              errorCode: "incompatible",
              ...(protocol !== undefined ? { protocol } : undefined)
            },
            secretNames: null
          };
        }
        if (error.code === ClientErrorCode.timeout) {
          return {
            probe: { state: "unreachable", errorCode: "timeout" },
            secretNames: null
          };
        }
        return {
          probe: { state: "unreachable", errorCode: "connection_failed" },
          secretNames: null
        };
      }
      return {
        probe: { state: "unreachable", errorCode: "inspection_error" },
        secretNames: null
      };
    }
  }
  function tryUseDaemonLocalSecretStore(): boolean {
    try {
      return usesDaemonLocalSecretStore(env, owner());
    } catch {
      // Keep `nodetool info` non-throwing when a daemon override or installation is invalid;
      // `collectNativeDiagnostics()` reports the invalid status and remediation below.
      return false;
    }
  }
  /** Read stored secret names strictly read-only without launching daemons, locking, or migrating. */
  function readOnlyStoredKeyNames(
    useDaemonSecrets: boolean,
    daemonSecretNames: ReadonlySet<string> | null
  ): ReadonlySet<string> {
    if (useDaemonSecrets && daemonSecretNames !== null) {
      return daemonSecretNames;
    }
    let dbPath: string;
    try {
      dbPath = localSecretStorePath(env);
    } catch {
      return new Set<string>();
    }
    if (!dbPath || dbPath === ":memory:" || !existsSync(dbPath)) {
      return new Set<string>();
    }
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const table = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'nodetool_secrets'")
          .get();
        if (!table) {
          return new Set<string>();
        }
        const userId = owner();
        const masterKey = env.SECRETS_MASTER_KEY;
        const rows = db
          .prepare("SELECT key, encrypted_value FROM nodetool_secrets WHERE user_id = ?")
          .all(userId);
        const found = new Set<string>();
        for (const row of rows) {
          const parsed = sqliteSecretRowSchema.safeParse(row);
          if (!parsed.success) {
            continue;
          }
          if (masterKey) {
            try {
              decrypt(masterKey, userId, parsed.data.encrypted_value);
              found.add(parsed.data.key);
            } catch {
              // Stored under another master key; skip unreadable secret.
            }
          } else {
            found.add(parsed.data.key);
          }
        }
        return found;
      } finally {
        db.close();
      }
    } catch {
      return new Set<string>();
    }
  }
  interface ReadOnlyOAuthStatus {
    readonly active: ReadonlySet<string>;
    readonly expired: ReadonlySet<string>;
  }
  /** Read owner-scoped OAuth provider ids strictly read-only from SQLite without loading the full runtime. */
  function readOnlyOAuthProviders(): ReadOnlyOAuthStatus {
    const empty: ReadOnlyOAuthStatus = { active: new Set<string>(), expired: new Set<string>() };
    let dbPath: string;
    try {
      dbPath = localSecretStorePath(env);
    } catch {
      return empty;
    }
    if (!dbPath || dbPath === ":memory:" || !existsSync(dbPath)) {
      return empty;
    }
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const table = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'nodetool_oauth_credentials'")
          .get();
        if (!table) {
          return empty;
        }
        const userId = owner();
        const masterKey = env.SECRETS_MASTER_KEY;
        const rows = db
          .prepare("SELECT provider, encrypted_access_token, encrypted_refresh_token, expires_at FROM nodetool_oauth_credentials WHERE user_id = ?")
          .all(userId);
        const now = Date.now();
        const active = new Set<string>();
        const expired = new Set<string>();
        for (const row of rows) {
          const parsed = sqliteOAuthRowSchema.safeParse(row);
          if (!parsed.success) {
            continue;
          }
          const {
            provider,
            encrypted_access_token,
            encrypted_refresh_token,
            expires_at
          } = parsed.data;
          if (!encrypted_access_token) {
            continue;
          }
          const hasRefresh =
            encrypted_refresh_token !== null &&
            encrypted_refresh_token !== undefined &&
            encrypted_refresh_token.length > 0;
          const expiryMs = expires_at ? Date.parse(expires_at) : Number.NaN;
          const isExpired = Number.isFinite(expiryMs) && expiryMs <= now;
          if (isExpired && !hasRefresh) {
            expired.add(provider);
            continue;
          }
          if (masterKey) {
            try {
              const token = isExpired && encrypted_refresh_token
                ? decrypt(masterKey, userId, encrypted_refresh_token)
                : decrypt(masterKey, userId, encrypted_access_token);
              if (token) {
                active.add(provider);
              } else {
                // An empty decrypted token (expired or unexpired) cannot authenticate
                // and must block silent env fallback consistently with runtime F58.
                expired.add(provider);
              }
            } catch {
              // Stored under another master key (expired or unexpired): cannot
              // decrypt to authenticate or refresh, so block env fallback
              // consistently with runtime F58.
              expired.add(provider);
            }
          } else {
            active.add(provider);
          }
        }
        for (const provider of active) {
          expired.delete(provider);
        }
        return { active, expired };
      } finally {
        db.close();
      }
    } catch {
      return empty;
    }
  }
  program.command("info").description("Display system and environment information").option("--json", "Output as JSON").action(async (flags: { json?: boolean }) => {
    const overrides = options.nativeDiagnostics;
    const hasCustomResolution =
      overrides?.resolvePackageDir !== undefined ||
      overrides?.resolveFrom !== undefined ||
      overrides?.familyAnchors !== undefined;
    const isSimulatedTarget =
      overrides?.platform !== undefined ||
      overrides?.arch !== undefined ||
      hasCustomResolution;
    const useDaemonSecrets = isSimulatedTarget ? false : tryUseDaemonLocalSecretStore();

    let liveDaemon = overrides?.liveDaemon;
    let daemonSecretNames: ReadonlySet<string> | null = null;
    if (liveDaemon === undefined && overrides?.inspectDaemon === undefined && !isSimulatedTarget) {
      const inspected = await inspectLocalDaemonReadOnly(useDaemonSecrets);
      liveDaemon = inspected.probe;
      daemonSecretNames = inspected.secretNames;
    }

    let packSnapshot: Awaited<ReturnType<typeof loadCliPackSnapshot>> | null;
    try {
      packSnapshot = await loadCliPackSnapshot();
    } catch {
      packSnapshot = null;
    }

    const dbTarget = classifyLocalDbTarget();
    const configuredUsers = resolveConfiguredUsersForInfo(overrides);
    const defaultFamilyAnchors = hasCustomResolution
      ? undefined
      : buildDefaultFamilyAnchors(collectInstalledFeatureAnchors(packSnapshot));

    const nativeReport = await collectNativeDiagnostics({
      env,
      userId: owner(),
      transientDatabase: dbTarget.transient,
      invalidDatabaseTarget: dbTarget.invalid,
      ...(configuredUsers.configuredUserIds !== undefined
        ? { configuredUserIds: configuredUsers.configuredUserIds }
        : undefined),
      ...(configuredUsers.configuredUsersStatus !== undefined
        ? { configuredUsersStatus: configuredUsers.configuredUsersStatus }
        : undefined),
      ...(!hasCustomResolution ? { resolveFrom: import.meta.url } : undefined),
      ...(defaultFamilyAnchors !== undefined ? { familyAnchors: defaultFamilyAnchors } : undefined),
      expectedDaemonProtocol: WIRE_VERSION,
      expectedDaemonVersion: SHIPPED_DAEMON_VERSION,
      requiredDaemonCapabilities: useDaemonSecrets ? [DaemonCapability.secrets] : [],
      ...(liveDaemon !== undefined ? { liveDaemon } : undefined),
      ...overrides,
      // Default `nodetool info` is strictly read-only and never runs binary probes.
      probe: false
    });

    const storedKeys = isSimulatedTarget
      ? new Set<string>()
      : readOnlyStoredKeyNames(useDaemonSecrets, daemonSecretNames);
    const oauth = isSimulatedTarget
      ? { active: new Set<string>(), expired: new Set<string>() }
      : readOnlyOAuthProviders();
    const packIds = new Set(packSnapshot?.packs.map(pack => pack.id) ?? []);
    const states = providerStates({
      env,
      storedKeys,
      oauthProviders: oauth.active,
      expiredOAuthProviders: oauth.expired,
      installedPacks: packIds
    });
    const names = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "MISTRAL_API_KEY", "GROQ_API_KEY", "OLLAMA_API_URL", "SERPAPI_API_KEY", "HF_TOKEN"];
    const secretsStore = redactedLocalSecretStoreLabel();
    const data = { version, node_version: process.version, platform: process.platform, arch: process.arch, secrets_store: secretsStore,
      api_keys: Object.fromEntries(names.map(name => [name, env[name] ? "configured" : "not set"])),
      providers: states.map(state => ({ id: state.id, requires: state.requires, status: credentialStatus(state) })),
      environment: { ENV: env.ENV ?? "development", LOG_LEVEL: env.LOG_LEVEL ?? "INFO", PORT: env.PORT ?? "7777" },
      native: nativeReport
    };
    if (flags.json) { print(data); return; }
    output("\nNodeTool System Information\n\n");
    printTable([{ property: "Version", value: data.version }, { property: "Node.js", value: data.node_version }, { property: "Platform", value: `${data.platform}/${data.arch}` }, { property: "Secrets store", value: data.secrets_store }]);
    output("\nAPI Keys:\n");
    printTable(Object.entries(data.api_keys).map(([key, status]) => ({ key, status })));
    output("\nProviders:\n");
    printTable(data.providers);
    output("\nEnvironment:\n");
    printTable(Object.entries(data.environment).map(([variable, value]) => ({ variable, value })));
    output(`\n${formatNativeDiagnosticsSummary(nativeReport)}\n`);
  });
  program.command("nodes").description("List the built-in node types usable by `run` without installing packs (JSON)").option("--example", "Print a runnable example workflow instead").option("-m, --model <id>", "Model for the example workflow", env.NODETOOL_TEXT_MODEL ?? DEFAULT_TEXT_MODEL).action((flags: { example?: boolean; model: string }) => {
    if (flags.example) { print(exampleWorkflow(flags.model)); return; }
    print({
      note: "Workflow JSON is {nodes:[{id,type,properties}],edges:[{source,sourceHandle,target,targetHandle}]} (optionally wrapped as {graph}). Wire an output name into an input name; dynamic-input nodes accept any targetHandle. Nodes from packs need `nodetool packs add <pack>`; `nodetool nodes --example` prints a complete workflow. `nodetool examples --no-keys` lists shipped examples that need no API key (cli-workflow feature).",
      nodes: executionHost().describe()
    });
  });
  program.command("run <file>").description("Execute a saved workflow JSON file locally (see `nodetool nodes`)").option("--params <json>", "Workflow parameters", "{}").action(async (file: string, flags: { params: string }) => executeFile(file, flags.params));
  program.command("validate <file>").description("Validate a native JSON workflow or explicitly installed authored-source workflow").action(async (file: string) => {
    if (await delegateAuthoredSource(file)) { return; }
    const document = await fileJson(file);
    const graph = workflowGraph(document);
    const issues = validationIssues(executionHost(), graph);
    print({ valid: issues.length === 0, issues });
    if (issues.length) throw validationError(issues);
  });
  const workflows = program.command("workflows").description("Manage authenticated workflows");
  workflows.command("list").option("--limit <number>", `Workflows per page, 1 to ${MAX_WORKFLOW_PAGE_SIZE}`, parsePageSize).option("--cursor <id>").option("--project-id <id>").option("--run-mode <mode>").action(async (flags: { limit?: number; cursor?: string; projectId?: string; runMode?: string }) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries({ limit: flags.limit === undefined ? undefined : String(flags.limit), cursor: flags.cursor, project_id: flags.projectId, run_mode: flags.runMode })) if (value) query.set(key, value);
    print(await json(`/api/workflows?${query}`));
  });
  workflows.command("get <id>").action(async (id: string) => print(await json(`/api/workflows/${segment(id)}`)));
  workflows.command("create <file>").action(async (file: string) => print(await json("/api/workflows", "POST", await fileJson(file))));
  workflows.command("update <id> <file>").action(async (id: string, file: string) => print(await json(`/api/workflows/${segment(id)}`, "PUT", await fileJson(file))));
  workflows.command("delete <id>").action(async (id: string) => print(await json(`/api/workflows/${segment(id)}`, "DELETE")));
  workflows.command("run <id>").option("--params <json>", "Workflow parameters", "{}").action(async (id: string, flags: { params: string }) => print(await json(`/api/workflows/${segment(id)}/run`, "POST", { params: JSON.parse(flags.params) })));
  const jobs = program.command("jobs");
  jobs.command("list").action(async () => print(await json("/api/jobs")));
  jobs.command("get <id>").action(async (id: string) => print(await json(`/api/jobs/${segment(id)}`)));
  jobs.command("cancel <id>").action(async (id: string) => print(await json(`/api/jobs/${segment(id)}/cancel`, "POST")));
  const assets = program.command("assets");
  assets.command("upload <file>").action(async (file: string) => {
    const form = new FormData();
    form.append("file", new Blob([await readFile(file)], { type: contentTypeFor(file) }), basename(file));
    const response = await request("/api/assets", { method: "POST", body: form });
    print(jsonDocumentSchema.parse(await response.json()));
  });
  assets.command("get <id>").action(async (id: string) => print(await json(`/api/assets/${segment(id)}`)));
  assets.command("download <id> <file>").description("Save an asset's bytes to <file>. An existing file is kept unless --force is given").option("--force", "Replace <file> if it exists").action(async (id: string, file: string, flags: { force?: boolean }) => {
    if (!flags.force && existsSync(file)) { throw new Error(`${file} already exists. Pass --force to replace it, or choose another destination.`); }
    const response = await request(`/api/storage/${segment(id)}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    try { await writeFile(file, bytes, { flag: flags.force ? "w" : "wx" }); }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") { throw new Error(`${file} already exists. Pass --force to replace it, or choose another destination.`, { cause: error }); }
      throw error;
    }
  });
  assets.command("delete <id>").action(async (id: string) => print(await json(`/api/assets/${segment(id)}`, "DELETE")));
  const secrets = program.command("secrets").description("Manage encrypted secrets: on the server with a token, otherwise in the local store (needs SECRETS_MASTER_KEY)");
  secrets.command("list").description("List secret names (never values)").action(async () => {
    if (hasToken()) { print(await json("/api/secrets")); return; }
    print(await withSecretStore(async repository => (await repository.list("secrets", owner())).map(({ encrypted_value: _encrypted, ...metadata }) => metadata), false) ?? []);
  });
  secrets.command("set <key>").alias("store").description("Read a secret value from stdin, e.g. printf %s \"$OPENAI_API_KEY\" | nodetool secrets set OPENAI_API_KEY. With a token (--token or NODETOOL_API_TOKEN) it writes to the server. Without a token it writes to the local encrypted store, which needs SECRETS_MASTER_KEY.").action(async (key: string) => {
    if (process.stdin.isTTY) throw new Error("Pipe the secret value on stdin, e.g. printf %s \"$VALUE\" | nodetool secrets set KEY");
    const value = (await readStdin()).replace(/\r?\n$/, "");
    if (hasToken()) { print(await json("/api/secrets", "POST", { key, value })); return; }
    const userId = owner();
    if (usingDaemonSecretStore()) {
      print(await withSecretStore(async repository => {
        const { encrypted_value: _encrypted, ...metadata } = await repository.put("secrets", userId, { key, description: "", value });
        return metadata;
      }));
      return;
    }
    const masterKey = requireMasterKey("store secrets locally");
    print(await withSecretStore(async repository => {
      const existing = (await repository.list("secrets", userId)).find(secret => secret.key === key);
      const { encrypted_value: _encrypted, ...metadata } = await repository.put("secrets", userId, { ...existing, key, description: existing?.description ?? "", encrypted_value: encrypt(masterKey, userId, value) });
      return metadata;
    }));
  });
  const providers = program.command("providers").description("Inspect providers and their credential state");
  providers.command("list").description("List usable providers: a key, pack, local runtime or logged-in CLI enables them").option("--all", "Include providers that are not usable yet").action(async (flags: { all?: boolean }) => print(flags.all ? await currentProviderStates() : await usableProviders()));
  providers.command("info [provider]").option("--json", "Output JSON (the default)").action(async (providerId = "openai", flags: { json?: boolean }) => {
    if (providerId === "openai" || providerId === "stable_diffusion_cpp") { print((await currentProviderStates()).find(state => state.id === providerId)); return; }
    const feature = await loadInstalledCommandFeature(import.meta.url, "cli-models");
    const delegated = ["providers", "info", providerId];
    if (flags.json) { delegated.push("--json"); }
    await feature.run(delegated);
  });
  const models = program.command("models").description("List remote models using a tenant's configured provider");
  models.command("providers").description("List usable providers (same as `nodetool providers list`)").action(async () => print(await usableProviders()));
  models.command("list").option("-p, --provider <provider>", "Remote provider", "openai").option("--json", "Output JSON (the default)").action(async (flags: { provider: string; json?: boolean }) => {
    if (flags.provider !== "openai") {
      const feature = await loadInstalledCommandFeature(import.meta.url, "cli-models");
      const delegated = ["models", "list", "--provider", flags.provider];
      if (flags.json) { delegated.push("--json"); }
      if (program.getOptionValueSource("apiUrl") === "cli") {
        delegated.push("--api-url", program.opts<{ apiUrl: string }>().apiUrl);
      }
      await feature.run(delegated);
      return;
    }
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    process.once("SIGINT", abort);
    try { print({ provider: flags.provider, models: await (await provider()).listModels(controller.signal) }); }
    finally { process.removeListener("SIGINT", abort); }
  });
  for (const name of ["recommended", "huggingface", "hf", "ollama", "by-provider", "storage"]) {
    models.command(name).description("Requires the independently installed cli-models feature").helpOption(false).allowUnknownOption().allowExcessArguments().action(async () => {
      const feature = await loadInstalledCommandFeature(import.meta.url, "cli-models");
      await feature.run((options.argv ?? process.argv).slice(2));
    });
  }
  program.command("text [prompt]").description("Stream one completion from an OpenAI-compatible model (prompt from argument or stdin; uses OPENAI_API_KEY)")
    .option("-m, --model <id>", "Model ID (or NODETOOL_TEXT_MODEL)", env.NODETOOL_TEXT_MODEL ?? DEFAULT_TEXT_MODEL)
    .option("-s, --system <text>", "System prompt")
    .option("--json", "Print one JSON object {model,text,usage} instead of streaming text")
    .action(async (argument: string | undefined, flags: { model: string; system?: string; json?: boolean }) => {
      const prompt = argument === undefined || argument === "-" ? process.stdin.isTTY ? "" : await readStdin() : argument;
      if (!prompt.trim()) throw new Error("Provide a prompt argument or pipe one on stdin");
      const messages: { role: "system" | "user"; content: string }[] = [];
      if (flags.system) messages.push({ role: "system", content: flags.system });
      messages.push({ role: "user", content: prompt });
      const controller = new AbortController();
      const abort = (): void => controller.abort();
      process.once("SIGINT", abort);
      try {
        let text = "";
        let usage: TextUsage | null = null;
        for await (const chunk of (await provider()).stream({ model: flags.model, messages, signal: controller.signal })) {
          if (chunk.done) { usage = chunk.usage; continue; }
          if (flags.json) { text += chunk.text; } else { output(chunk.text); }
        }
        if (flags.json) { print({ model: flags.model, text, usage }); } else { output("\n"); }
      } finally { process.removeListener("SIGINT", abort); }
    });
  program.command("serve").description("Start the minimal execution server. Needs SECRETS_MASTER_KEY and NODETOOL_API_TOKEN (or NODETOOL_TOKENS). It runs core nodes only: add pack features with NODETOOL_FEATURES=feature-id=package,..., or serve every installed pack with `nodetool server serve` (nodetool packs add cli-server --yes).").option("--host <host>", "Listen address", env.HOST?.trim() || "127.0.0.1").option("--port <port>", "Listen port, or 0 for any free port", env.PORT?.trim() || "7777").action(async (flags: { host: string; port: string }) => {
    const port = parseListenPort(flags.port);
    const missing: string[] = [];
    let masterKey = "";
    let tokens: Record<string, string> = {};
    let tokenError: string | null = null;
    try { tokens = serverTokens(); } catch (error) { tokenError = error instanceof Error ? error.message : String(error); }
    const backend = resolveMinimalServerBackend({ directory: directory(), tokens, env });
    if (tokenError === null ? backend.requiresMasterKey : env.NODETOOL_DAEMON !== "1") {
      try { masterKey = requireMasterKey("start the server (it encrypts tenant secrets)"); } catch (error) { missing.push(error instanceof Error ? error.message : String(error)); }
    }
    if (tokenError !== null) { missing.push(tokenError); }
    if (missing.length) { throw new Error(missing.join("\n")); }
    type ConfiguredFeature = NonNullable<Parameters<typeof createMinimalServer>[0]["features"]>[number];
    type Feature = Awaited<ReturnType<ConfiguredFeature["load"]>>;
    const features: ConfiguredFeature[] = [];
    for (const entry of (env.NODETOOL_FEATURES ?? "").split(",").filter(Boolean)) {
      const separator = entry.indexOf("=");
      const id = entry.slice(0, separator);
      const specifier = entry.slice(separator + 1);
      if (separator < 1 || !/^(@[a-z0-9-]+\/)?[a-z0-9-]+(\/[a-z0-9/.-]+)?$/.test(specifier)) throw new Error("NODETOOL_FEATURES entries must be feature-id=installed-package");
      features.push({ id, load: async () => {
        const module = z.record(z.string(), z.unknown()).parse(await import(specifier));
        return z.object({
          descriptor: z.object({ id: z.string(), apiVersion: z.number(), packageName: z.string().optional(), packId: z.string().nullable().optional(), requires: z.array(z.string()).optional(), capabilities: z.array(z.string()).optional(), nodeTypes: z.array(z.string()).optional() }),
          activate: z.custom<Feature["activate"]>(value => z.function().safeParse(value).success)
        }).parse(module.default);
      } });
    }
    refusePackInstallsInProcess("serve");
    const configuration = {
      directory: backend.directory,
      databasePath: backend.databasePath,
      masterKey,
      tokens,
      useDaemon: backend.useDaemon,
      features
    } satisfies MinimalServerOptions;
    const app = await createMinimalServer(env.OPENAI_BASE_URL ? { ...configuration, openAIBaseURL: env.OPENAI_BASE_URL } : configuration);
    const removeSignalHandlers = (): void => {
      process.removeListener("SIGINT", close);
      process.removeListener("SIGTERM", close);
    };
    const close = (): void => {
      removeSignalHandlers();
      void app.close().catch(() => { process.exitCode = 1; });
    };
    process.once("SIGINT", close); process.once("SIGTERM", close);
    try {
      const url = await app.listen({ host: flags.host, port });
      process.stderr.write(`NodeTool server ready at ${url}. Point clients at it with NODETOOL_API_URL=${url}. Stop it with Ctrl+C.\n`);
      print({ url });
    }
    catch (error) {
      removeSignalHandlers();
      await app.close();
      if (error instanceof Error && "code" in error && error.code === "EADDRINUSE") throw new Error(`Port ${flags.port} is already in use (the NodeTool desktop app uses 7777). Pass --port or set PORT, and point clients at it with NODETOOL_API_URL.`);
      throw error;
    }
  });
  program.command("feature <id> [args...]").description("Run a command from one explicitly installed command feature").helpOption(false).allowUnknownOption().allowExcessArguments().action(async (featureId: string) => {
    const feature = await loadInstalledCommandFeature(import.meta.url, featureId);
    const argv = [...(options.argv ?? process.argv)];
    const index = argv.indexOf("feature", 2);
    argv.splice(index, 2);
    await feature.run(argv.slice(2));
  });
  const storyboard = program
    .command("storyboard")
    .description("Storyboard authoring runs through `nodetool tools` (requires cli-chat)")
    .addHelpText(
      "after",
      "\nStoryboard tools live under `nodetool tools` (requires the cli-chat feature):\n" +
        "  nodetool tools list storyboard\n" +
        "  nodetool tools info create_storyboard\n" +
        "  nodetool tools call create_storyboard --args '{\"name\":\"Intro\"}'\n" +
        "  nodetool tools call preview_storyboard_design --args '{\"storyboardId\":\"<id>\",\"expectedStoryboardRevision\":1}'\n"
    )
    .action(() => {
      storyboard.outputHelp();
    });
  const envCommandDeps: EnvCommandDeps = {
    env, cwd: options.cwd ?? process.cwd(), print, output, secretStoreState,
    storeSecrets: async pairs => {
      const userId = owner();
      if (usingDaemonSecretStore()) {
        await withSecretStore(async repository => {
          for (const [key, value] of pairs) {
            await repository.put("secrets", userId, { key, description: "", value });
          }
        });
        return;
      }
      const masterKey = requireMasterKey("import secrets into the local store");
      await withSecretStore(async repository => {
        const existing = await repository.list("secrets", userId);
        for (const [key, value] of pairs) {
          const current = existing.find(secret => secret.key === key);
          await repository.put("secrets", userId, { ...current, key, description: current?.description ?? "", encrypted_value: encrypt(masterKey, userId, value) });
        }
      });
    }
  };
  if (options.envLoad) { envCommandDeps.envLoad = options.envLoad; }
  registerEnvCommands(program, envCommandDeps);
  configureCliPackHost(import.meta.url);
  registerPackCommands(program, import.meta.url);
  const native = new Set(program.commands.map(command => command.name()));
  for (const [name, featureId] of COMMAND_FEATURES) {
    if (native.has(name)) { continue; }
    program.command(name).description(`Requires the ${featureId} feature (nodetool packs add ${featureId} --yes)`).helpOption(false).allowUnknownOption().allowExcessArguments().action(async () => {
      const feature = await loadInstalledCommandFeature(import.meta.url, featureId);
      await feature.run((options.argv ?? process.argv).slice(2));
    });
  }
  return program;
}
const GLOBAL_VALUE_OPTIONS = new Set(["--api-url", "--token"]);
/** Accept `--api-url` and `--token` after the subcommand too: move them before it. */
export function hoistGlobalOptions(argv: readonly string[]): string[] {
  const head = argv.slice(0, 2);
  const hoisted: string[] = [];
  const rest: string[] = [];
  for (let index = 2; index < argv.length; index++) {
    const argument = argv[index] ?? "";
    if (argument === "--") { rest.push(...argv.slice(index)); break; }
    if (GLOBAL_VALUE_OPTIONS.has(argument) && index + 1 < argv.length) { hoisted.push(argument, argv[index + 1] ?? ""); index++; }
    else if ([...GLOBAL_VALUE_OPTIONS].some(option => argument.startsWith(`${option}=`))) { hoisted.push(argument); }
    else { rest.push(argument); }
  }
  return [...head, ...hoisted, ...rest];
}
/** Bearer token to user ID, as `createMinimalServer` takes it. */
type ReadonlyServerTokens = MinimalServerOptions["tokens"];
interface CommandPosition { readonly commandIndex: number; readonly workflowTrace: boolean }
/** The index of the command name, after the global and tracing flags that may precede it. */
function commandPosition(argv: readonly string[]): CommandPosition {
  let commandIndex = 2;
  let workflowTrace = false;
  while (commandIndex < argv.length) {
    const argument = argv[commandIndex];
    if (argument === "--api-url" || argument === "--token") { commandIndex += 2; }
    else if (argument?.startsWith("--api-url=") || argument?.startsWith("--token=")) { commandIndex++; }
    else if (argument === "--trace-file") { workflowTrace = true; commandIndex += 2; }
    else if (argument?.startsWith("--trace-file=") || argument?.startsWith("--trace-stdout=") || argument === "--no-trace-stdout") { workflowTrace = true; commandIndex++; }
    else if (argument === "--trace-stdout") {
      workflowTrace = true;
      commandIndex += ["pretty", "json"].includes(argv[commandIndex + 1] ?? "") ? 2 : 1;
    }
    else { break; }
  }
  return { commandIndex, workflowTrace };
}
/**
 * True when `run`/`validate` names a JSON workflow made only of built-in core
 * nodes and passes no flag the native command lacks. Such a file runs here
 * even when cli-workflow is installed: its registry lacks core-only nodes such
 * as openai.text.ChatComplete, so `nodetool nodes --example` failed there.
 */
export async function runsOnCoreHost(command: "run" | "validate", rest: readonly string[]): Promise<boolean> {
  const positionals: string[] = [];
  for (let index = 0; index < rest.length; index++) {
    const argument = rest[index] ?? "";
    if (command === "run" && argument === "--params") { index++; continue; }
    if (command === "run" && argument.startsWith("--params=")) { continue; }
    if (argument.startsWith("-")) { return false; }
    positionals.push(argument);
  }
  const file = positionals[0];
  if (positionals.length !== 1 || file === undefined) { return false; }
  let document: unknown;
  try { document = JSON.parse(await readFile(file, "utf8")); } catch { return false; }
  const wrapper = z.object({ graph: z.unknown() }).passthrough().safeParse(document);
  const graph = z.object({ nodes: z.array(z.object({ type: z.string() }).passthrough()).min(1) }).passthrough().safeParse(wrapper.success ? wrapper.data.graph : document);
  if (!graph.success) { return false; }
  const coreTypes = new Set(createCoreExecutionHost({}).nodeTypes());
  return graph.data.nodes.every(node => coreTypes.has(node.type));
}
const RUN_VALUE_OPTIONS = new Set([
  "--params",
  "--max-decisions",
  "--max-retries",
  "--supervisor-cost-cap",
  "--supervisor-model",
  "--asset-output-mode",
  "--workspace",
  "--trigger-event",
  "--trace-file"
]);
/** Positional arguments after `run`/`validate`, skipping known value-flag arguments. */
function commandPositionals(args: readonly string[]): string[] {
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index] ?? "";
    if (argument === "--") { positionals.push(...args.slice(index + 1)); break; }
    if (RUN_VALUE_OPTIONS.has(argument)) { index++; continue; }
    if (argument === "--trace-stdout") {
      if (["pretty", "json"].includes(args[index + 1] ?? "")) { index++; }
      continue;
    }
    if (argument.startsWith("-")) { continue; }
    positionals.push(argument);
  }
  return positionals;
}
/** Dispatch native commands or one explicitly installed command feature. */
export async function runCli(input: readonly string[] = process.argv, env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): Promise<void> {
  const extracted = extractEnvFileFlag(input);
  // Before any command, so installed command features read the same environment.
  const envLoad = loadCliEnvironment(extracted.envFile === undefined ? { env, cwd } : { env, cwd, envFile: extracted.envFile });
  const debug = [env.NODETOOL_LOG_LEVEL, env.LOG_LEVEL].some(level => level?.toLowerCase() === "debug");
  if (debug) { for (const line of describeEnvLoad(envLoad)) { process.stderr.write(`${line}\n`); } }
  for (const file of envLoad.files) { for (const warning of file.warnings) { process.stderr.write(`Warning: ${warning}\n`); } }
  // Command features get the arguments in the order they were typed: several
  // define their own --token or --api-url on a subcommand (`deploy`, `game
  // preview`, `runs`), which a hoisted copy would hand to their root instead.
  const argv = extracted.argv;
  const hoisted = hoistGlobalOptions(argv);
  const { commandIndex, workflowTrace } = commandPosition(argv);
  const command = argv[commandIndex];
  const explicitlySelected = command === "feature" ? argv[commandIndex + 1] : undefined;
  if (explicitlySelected) {
    const feature = await loadInstalledCommandFeature(import.meta.url, explicitlySelected);
    const delegated = [...argv];
    delegated.splice(commandIndex, 2);
    await feature.run(delegated.slice(2));
    return;
  }
  // Positional arguments after the command, without the values of --api-url, --token, or run value flags.
  const positionals = commandPositionals(hoisted.slice(commandPosition(hoisted).commandIndex + 1));
  const hasAuthoredSource = positionals.some(isAuthoredSource);
  if ((command === "run" || command === "validate" || command === "workflows" && argv[commandIndex + 1] === "run") && (workflowTrace || hasAuthoredSource)) {
    const feature = await loadInstalledCommandFeature(import.meta.url, "cli-workflow");
    // The feature's `run <file>` runs authored source only. A JSON workflow
    // runs through its `workflows run`, which also takes --params.
    const jsonRun = command === "run" && !hasAuthoredSource && positionals.length > 0;
    await feature.run(jsonRun ? [...argv.slice(2, commandIndex), "workflows", ...argv.slice(commandIndex)] : argv.slice(2));
    return;
  }
  // A JSON workflow may use nodes from installed packs, which only the
  // cli-workflow feature registers. Hand it the file when it is installed.
  if ((command === "run" || command === "validate") && argv.slice(commandIndex + 1).some(argument => argument.endsWith(".json")) && !(await runsOnCoreHost(command, argv.slice(commandIndex + 1)))) {
    const feature = await loadInstalledCommandFeature(import.meta.url, "cli-workflow").catch((error: Error) => {
      if (error instanceof CliFeatureNotInstalledError) { return null; }
      throw error;
    });
    if (feature) {
      const rest = argv.slice(commandIndex + 1);
      await feature.run(command === "run" ? ["workflows", "run", ...rest] : ["validate", ...rest]);
      return;
    }
  }
  if (command === "workflows" && argv[commandIndex + 1] === "migrate-code-inputs") {
    const feature = await loadInstalledCommandFeature(import.meta.url, "cli-admin");
    await feature.run(argv.slice(2));
    return;
  }
  const program = createProgram({ argv, env, envLoad, cwd });
  const nativeCommands = new Set(["run", "validate", "workflows", "jobs", "assets", "secrets", "providers", "models", "serve", "packs"]);
  const featureId = command ? COMMAND_FEATURES.get(command) : undefined;
  if (featureId && !nativeCommands.has(command ?? "")) {
    const feature = await loadInstalledCommandFeature(import.meta.url, featureId);
    const delegated = [...argv];
    if (command === "server") { delegated.splice(commandIndex, 1); }
    // These live under `workflows` in the feature; accept them at the top level too.
    if (WORKFLOW_SUBCOMMANDS.has(command ?? "")) { delegated.splice(commandIndex, 0, "workflows"); }
    await feature.run(delegated.slice(2));
    return;
  }
  const group = program.commands.find(candidate => candidate.name() === command);
  const subcommand = argv[commandIndex + 1];
  if (featureId && group?.commands.length && subcommand && !subcommand.startsWith("-") && !group.commands.some(candidate => candidate.name() === subcommand || candidate.aliases().includes(subcommand))) {
    const feature = await loadInstalledCommandFeature(import.meta.url, featureId);
    await feature.run(argv.slice(2));
    return;
  }
  await program.parseAsync(hoisted);
}
/** Run the `nodetool-chat` entry point with the same env loading and `--env-file` handling as `nodetool chat`. */
export async function runChatCli(input: readonly string[] = process.argv, env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): Promise<void> {
  await runCli([input[0] ?? "node", input[1] ?? "nodetool-chat", "chat", ...input.slice(2)], env, cwd);
}
