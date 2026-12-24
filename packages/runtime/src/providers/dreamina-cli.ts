/**
 * Transport to Dreamina's official command-line tool, `dreamina-canvas`.
 *
 * The CLI is Dreamina's supported way for a program to generate on a user's
 * account. It holds the login, saves each generation as a node on a canvas,
 * checks the price against a ceiling and tracks each job by a submit id. This
 * module starts the program and reads its JSON answers. The provider decides
 * what to generate.
 *
 * The user installs the CLI and signs in once with `dreamina-canvas auth
 * login`. NodeTool never sees the credentials.
 */
import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createLogger, getNodetoolDataDir, importNodeBuiltin, isSharedServer } from "@nodetool-ai/config";

const log = createLogger("nodetool.runtime.providers.dreamina");

/** Location of NodeTool's managed `dreamina-canvas` executable. */
export function getDreaminaManagedBinaryPath(
  platform: string = typeof process !== "undefined" ? process.platform : "linux"
): string {
  const binaryName = platform === "win32" ? "dreamina-canvas.exe" : "dreamina-canvas";
  return join(getNodetoolDataDir(), "bin", "dreamina", binaryName);
}

/** The setting that names the executable when it is not on PATH. */
export const DREAMINA_CLI_PATH_SETTING = "DREAMINA_CLI_PATH";

function installHint(): string {
  return typeof process !== "undefined" && process.platform === "win32"
    ? "Install it in PowerShell with `irm https://dreamina.capcut.com/canvas-cli/install.ps1 | iex`"
    : "Install it with `curl -fsSL https://dreamina.capcut.com/canvas-cli/install.sh | bash`";
}
const LOGIN_HINT = "Run `dreamina-canvas auth login` in a terminal, approve the access in the browser and try again";

/** The CLI's exit codes, from its published contract. */
const EXIT = { ok: 0, input: 2, approval: 10, login: 11, policy: 13, incomplete: 20 } as const;

/** A quick call: a status read, a save or a submit. */
const CALL_TIMEOUT_MS = 2 * 60_000;
/** An upload or a download of one media file. */
const TRANSFER_TIMEOUT_MS = 10 * 60_000;
/** One `operation wait` process runs at most this long. The provider then starts the next one. */
const WAIT_SLICE_MS = 5 * 60_000;
const WAIT_INTERVAL_SECONDS = 5;
/** The pause after a wait that ended early on a connection problem. */
const WAIT_RETRY_MS = 5_000;
const MAX_WAIT_FAILURES = 5;
/** How long a submit without an answer has to show up on Dreamina. */
const LOCATE_TIMEOUT_MS = 30_000;
/** How long the id of the shared canvas is trusted before it is looked up again. */
const CANVAS_TTL_MS = 5 * 60_000;
/** The CLI's error code for a job the service has no record of. */
const NO_RECORD = 40012;
const MAX_OUTPUT_CHARS = 32 * 1024 * 1024;

/** How one CLI process ended. */
export interface DreaminaCliResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

/** Starts the CLI with `args` and returns what it printed. */
export type DreaminaCliRunner = (args: string[], options: { cliPath?: string; timeoutMs: number; signal?: AbortSignal }) => Promise<DreaminaCliResult>;

interface CachedCanvas {
  at: number;
  id: Promise<string>;
}

interface CachedAccountScope {
  at: number;
  scope: string;
}

let cliRunner: DreaminaCliRunner | null = null;
/** Cached canvas ids, keyed by `(cliPath, scope, name)`. Concurrent calls for the same key share one lookup. */
const sharedCanvases = new Map<string, CachedCanvas>();
/** Cached resolved account scopes keyed by `(cliPath, profile, region, expiresAt)`. */
const accountScopes = new Map<string, CachedAccountScope>();
const accountScopeInFlight = new Map<string, Promise<CachedAccountScope>>();
let cacheEpoch = 0;

/** Clear cached Dreamina canvas ids and account scopes. */
export function clearDreaminaCanvasCache(): void {
  cacheEpoch += 1;
  sharedCanvases.clear();
  accountScopes.clear();
  accountScopeInFlight.clear();
}

/** Replace the process runner. Tests use this to avoid a real program and account. */
export function setDreaminaCliRunner(runner: DreaminaCliRunner | null): void {
  cliRunner = runner;
  clearDreaminaCanvasCache();
}

/** The CLI is missing or signed out. Nothing was uploaded or paid. */
export class DreaminaSetupError extends Error {}

/** The CLI answered with an error. */
export class DreaminaCliError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly envelope: CliEnvelope | null
  ) {
    super(message);
  }

  /** Whether the CLI stopped before it sent anything that costs credits. */
  get nothingSubmitted(): boolean {
    return this.exitCode === EXIT.input || this.exitCode === EXIT.approval || this.exitCode === EXIT.policy;
  }

  /** Whether the price was above the ceiling, or could not be computed. */
  get priceRefused(): boolean {
    return this.exitCode === EXIT.approval;
  }

  /** The ceiling this generation needs, when the CLI could compute it. */
  get requiredCredits(): number | undefined {
    return this.envelope?.creditConfirmation?.minimumCreditCeiling;
  }

  /**
   * Whether Dreamina has no record of the job. That is not proof that the job
   * never ran: the record may have expired.
   */
  get noRecord(): boolean {
    return this.envelope?.error?.code === NO_RECORD;
  }
}

interface CliDiagnostic { detail?: string }
interface CliEnvelope {
  ok?: boolean;
  data?: unknown;
  error?: { code?: number; message?: string; reason?: string; diagnostics?: CliDiagnostic[] };
  creditConfirmation?: { reason?: string; minimumCreditCeiling?: number };
}

/**
 * The environment the CLI needs: its own settings, the user's home and
 * session, and the network route. NodeTool's process holds provider API keys,
 * and none of them belong in another vendor's program.
 */
const FORWARDED_ENV = /^(?:PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_.*|TZ|TMPDIR|TEMP|TMP|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|SYSTEMROOT|WINDIR|COMSPEC|XDG_.*|DBUS_SESSION_BUS_ADDRESS|SSL_CERT_FILE|SSL_CERT_DIR|(?:HTTPS?|ALL|NO)_PROXY|DREAMINA_CANVAS_.*)$/i;

export function dreaminaCliEnv(
  env: NodeJS.ProcessEnv = typeof process !== "undefined" ? process.env : {}
): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => FORWARDED_ENV.test(name)));
}

/** Where the CLI can be, in order: NodeTool's managed install, PATH, then the installer's own targets. */
function cliCandidates(): string[] {
  const platform = typeof process !== "undefined" ? process.platform : "linux";
  const pathEnv = typeof process !== "undefined" ? (process.env["PATH"] ?? "") : "";
  const name = platform === "win32" ? "dreamina-canvas.exe" : "dreamina-canvas";
  const directories = [
    ...pathEnv.split(delimiter).filter(Boolean),
    // A desktop app started outside a shell often has a PATH without these.
    join(homedir(), ".local", "bin"),
    join(homedir(), "bin")
  ];
  return [getDreaminaManagedBinaryPath(platform), ...directories.map((directory) => join(directory, name))];
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

async function isExecutable(path: string): Promise<boolean> {
  if (!path || hasControlChars(path)) {
    return false;
  }
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Find an installed `dreamina-canvas` executable without throwing, or return null. */
export async function findDreaminaCliPath(configured?: string): Promise<string | null> {
  const pinned = configured?.trim();
  if (pinned) {
    return (await isExecutable(pinned)) ? pinned : null;
  }
  for (const candidate of cliCandidates()) {
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
}

async function resolveCli(configured?: string): Promise<string> {
  if (isSharedServer()) {
    throw new DreaminaSetupError("Dreamina CLI is available only on a local NodeTool install, not on a shared server.");
  }
  const pinned = configured?.trim();
  if (pinned) {
    if (await isExecutable(pinned)) return pinned;
    throw new DreaminaSetupError(`${DREAMINA_CLI_PATH_SETTING} points to ${pinned}, which is not an executable file`);
  }
  const found = await findDreaminaCliPath();
  if (found) return found;
  throw new DreaminaSetupError(`The Dreamina CLI (dreamina-canvas) is not installed. ${installHint()}. Then sign in with \`dreamina-canvas auth login\``);
}

const spawnCli: DreaminaCliRunner = async (args, { cliPath, timeoutMs, signal }) => {
  const command = await resolveCli(cliPath);
  signal?.throwIfAborted();
  const cp = await importNodeBuiltin<typeof import("node:child_process")>("node:child_process");
  if (!cp) {
    throw new DreaminaSetupError("The Dreamina CLI requires Node.js.");
  }
  return new Promise((resolve, reject) => {
    const child = cp.spawn(command, args, { env: dreaminaCliEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: timeoutMs, signal });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      if (stdout.length < MAX_OUTPUT_CHARS) stdout += text;
    });
    child.stderr.on("data", (text: string) => {
      if (stderr.length < MAX_OUTPUT_CHARS) stderr += text;
    });
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
};

function parseJsonObject(text: string): CliEnvelope | null {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as CliEnvelope) : null;
  } catch {
    return null;
  }
}

/** The CLI prints a success on stdout and a failure on stderr, where it is the last JSON line. */
function envelopeOf(result: DreaminaCliResult): CliEnvelope | null {
  return parseJsonObject(result.stdout) ?? parseJsonObject(result.stderr) ?? parseJsonObject(result.stderr.trim().split("\n").at(-1) ?? "");
}

/** The CLI's own words for what went wrong: its summary, then each verified cause. */
function reasonOf(result: DreaminaCliResult, envelope: CliEnvelope | null): string {
  const details = (envelope?.error?.diagnostics ?? []).map((diagnostic) => diagnostic.detail).filter(Boolean);
  const reason = [envelope?.error?.message, ...details].filter(Boolean).join(" ");
  return reason || result.stderr.trim().slice(-300) || "no reason given";
}

export interface DreaminaCliOptions {
  /** `DREAMINA_CLI_PATH`, when set. */
  cliPath?: string;
}

export interface DreaminaAuthStatus {
  loggedIn: boolean;
  expiresAt?: string;
  version?: string;
  profile?: string;
  region?: string;
}

export interface DreaminaAccountInfo {
  userId?: string;
  displayName?: string;
  availableCredits?: string;
  isVip?: boolean;
  vipLevel?: string;
}

export interface DreaminaLoginChallenge {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  pollSeconds?: number;
  expiresAt?: string;
}

export type DreaminaLoginStartResult =
  | { status: "authenticated"; state?: { loggedIn?: boolean; expiresAt?: string } }
  | { status: "pending"; challenge: DreaminaLoginChallenge };

const AUTH_WAIT_DEFAULT_TIMEOUT_MS = 10 * 60_000;

function redactAuthText(text: string, secrets: readonly string[] = []): string {
  let sanitized = text;
  for (const secret of secrets) {
    if (!secret) continue;
    sanitized = sanitized.replaceAll(secret, "[REDACTED]");
    const encoded = encodeURIComponent(secret);
    if (encoded && encoded !== secret) {
      sanitized = sanitized.replaceAll(encoded, "[REDACTED]");
    }
  }
  return sanitized
    .replace(/(--device-code(?:\s+|=))\S+/gi, "$1[REDACTED]")
    .replace(/(\b(?:device[_-]?code|(?:access|refresh|id|session|auth)[_-]?token|token|secret)\s*=\s*["']?)[^\s"',;}&]+/gi, "$1[REDACTED]")
    .replace(/("(?:deviceCode|device_code|accessToken|access_token|refreshToken|refresh_token|idToken|id_token|sessionToken|session_token|token|secret)"\s*:\s*")[^"]+/gi, "$1[REDACTED]")
    .replace(/(\bBearer\s+)\S+/gi, "$1[REDACTED]")
    .replace(/(\bAuthorization\s*:\s*(?:Bearer\s+)?)[^\r\n]+/gi, "$1[REDACTED]")
    .replace(/(\bCookie\s*:\s*)[^\r\n]+/gi, "$1[REDACTED]");
}

function sanitizeAuthError(
  action: string,
  error: unknown,
  secrets: readonly string[] = [],
  signal?: AbortSignal
): Error {
  if (signal?.aborted) {
    return new Error("Dreamina authentication aborted");
  }
  if (error instanceof DreaminaSetupError) {
    return new DreaminaSetupError(redactAuthText(error.message, secrets));
  }
  if (error instanceof DreaminaCliError) {
    const rawMessage = error.envelope?.error?.message?.trim();
    const safeReason = rawMessage ? redactAuthText(rawMessage, secrets) : "";
    let safeEnvelope: CliEnvelope | null = null;
    if (error.envelope) {
      safeEnvelope = { ok: error.envelope.ok };
      if (error.envelope.error) {
        const safeError: NonNullable<CliEnvelope["error"]> = {};
        if (error.envelope.error.code !== undefined) {
          safeError.code = error.envelope.error.code;
        }
        if (safeReason) {
          safeError.message = safeReason;
        }
        if (error.envelope.error.reason) {
          safeError.reason = redactAuthText(error.envelope.error.reason, secrets);
        }
        safeEnvelope.error = safeError;
      }
    }
    const message = safeReason
      ? `Dreamina ${action} failed: ${safeReason}`
      : error.exitCode !== null
        ? `Dreamina ${action} failed (exit ${error.exitCode})`
        : `Dreamina ${action} failed`;
    return new DreaminaCliError(message, error.exitCode, safeEnvelope);
  }
  if (error instanceof Error) {
    return new Error(redactAuthText(error.message, secrets));
  }
  return new Error(redactAuthText(String(error), secrets));
}

function assertHttpsUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Dreamina sign-in returned an invalid verification URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Dreamina sign-in returned a non-HTTPS verification URL");
  }
  return parsed.toString();
}

export interface DreaminaUpload { kind: "image" | "video" | "audio"; bytes: Uint8Array; extension: string }

/** One generation, as the arguments of `node create <type>`. */
export interface DreaminaNode {
  type: "image" | "video" | "audio";
  title: string;
  prompt: string;
  /** Every other flag with its value. A flag with no value is left out. */
  flags: Record<string, string | number | undefined>;
  /** Uploaded resource ids, in the order the prompt refers to them. */
  references?: string[];
}

interface OperationResource { resourceId?: string; state?: string; serviceCode?: number; message?: string; diagnostics?: CliDiagnostic[] }
export interface DreaminaOperation {
  state?: string;
  resources?: OperationResource[];
  submission?: { state?: string; resubmittable?: boolean };
  submissionOutcome?: string;
  submissionError?: { code?: number; message?: string; diagnostics?: CliDiagnostic[] };
}

const RUNNING_STATE = /^(?:pending|queued|accepted|submitted|processing|running|generating|in_progress)$/i;

/** `res:` ids go into a prompt as `{{res:<id>}}`, so a literal `{{` in the user's text needs an escape. */
export function escapeDreaminaPrompt(text: string): string {
  return text.replaceAll("{{", "\\{{");
}

export class DreaminaCli {
  constructor(private readonly options: DreaminaCliOptions = {}) {}

  private cliCacheKey(): string {
    return this.options.cliPath?.trim() ?? "";
  }

  /** Run one command and return its `data`. */
  async call<T>(args: string[], { timeoutMs = CALL_TIMEOUT_MS, signal }: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
    if (isSharedServer()) {
      throw new DreaminaSetupError("Dreamina CLI is available only on a local NodeTool install, not on a shared server.");
    }
    if (signal?.aborted) throw new Error("Dreamina generation aborted");
    const command = args.slice(0, 3).filter((arg) => !arg.startsWith("-")).join(" ");
    const started = Date.now();
    let result: DreaminaCliResult;
    try {
      result = await (cliRunner ?? spawnCli)([...args, "--non-interactive", "--format", "json"], { cliPath: this.options.cliPath, timeoutMs, signal });
    } catch (error) {
      if (signal?.aborted) throw new Error("Dreamina generation aborted", { cause: error });
      throw error;
    }
    const envelope = envelopeOf(result);
    log.debug("Dreamina CLI call", { command, exitCode: result.exitCode, ms: Date.now() - started });
    if (result.exitCode === EXIT.ok && envelope?.ok === true) return envelope.data as T;
    if (signal?.aborted) throw new Error("Dreamina generation aborted");
    if (result.exitCode === EXIT.login || envelope?.error?.code === 3) {
      throw new DreaminaSetupError(`The Dreamina CLI is not signed in. ${LOGIN_HINT}`);
    }
    throw new DreaminaCliError(`Dreamina ${command} failed: ${reasonOf(result, envelope)}`, result.exitCode, envelope);
  }

  private async callAuth<T>(
    action: string,
    args: string[],
    options: { timeoutMs?: number; signal?: AbortSignal; secrets?: readonly string[] } = {}
  ): Promise<T> {
    clearDreaminaCanvasCache();
    try {
      return await this.call<T>(args, { timeoutMs: options.timeoutMs, signal: options.signal });
    } catch (error) {
      throw sanitizeAuthError(action, error, options.secrets, options.signal);
    } finally {
      clearDreaminaCanvasCache();
    }
  }

  /** Read the local sign-in state without hitting Dreamina's servers. */
  async authStatus(signal?: AbortSignal): Promise<DreaminaAuthStatus> {
    const data = await this.call<Partial<DreaminaAuthStatus>>(["auth", "status"], { signal });
    return {
      loggedIn: data.loggedIn === true,
      expiresAt: typeof data.expiresAt === "string" ? data.expiresAt : undefined,
      version: typeof data.version === "string" ? data.version : undefined,
      profile: typeof data.profile === "string" ? data.profile : undefined,
      region: typeof data.region === "string" ? data.region : undefined
    };
  }

  /** Read the currently signed-in Dreamina account summary (user id, name, available credits, VIP). */
  async authAccount(signal?: AbortSignal): Promise<DreaminaAccountInfo> {
    const data = await this.call<Partial<Record<keyof DreaminaAccountInfo, unknown>>>(["auth", "account"], { signal });
    const userId =
      typeof data.userId === "string"
        ? data.userId.trim() || undefined
        : typeof data.userId === "number" && Number.isFinite(data.userId)
          ? String(data.userId)
          : undefined;
    return {
      userId,
      displayName: typeof data.displayName === "string" ? data.displayName : undefined,
      availableCredits: typeof data.availableCredits === "string" ? data.availableCredits : undefined,
      isVip: typeof data.isVip === "boolean" ? data.isVip : undefined,
      vipLevel: typeof data.vipLevel === "string" ? data.vipLevel : undefined
    };
  }

  /**
   * Check local login status and return a stable cache scope for the current
   * CLI binary and Dreamina account.
   */
  async accountScope(signal?: AbortSignal): Promise<string> {
    const epoch = cacheEpoch;
    const status = await this.authStatus(signal);
    if (!status.loggedIn) {
      throw new DreaminaSetupError(`The Dreamina CLI is not signed in. ${LOGIN_HINT}`);
    }
    const cliKey = this.cliCacheKey();
    const profile = status.profile ?? "default";
    const statusKey = `${cliKey}\0${profile}\0${status.region ?? ""}\0${status.expiresAt ?? ""}`;
    const cached = accountScopes.get(statusKey);
    if (cached && Date.now() - cached.at <= CANVAS_TTL_MS) {
      return cached.scope;
    }
    if (!signal) {
      const inflight = accountScopeInFlight.get(statusKey);
      if (inflight) {
        return (await inflight).scope;
      }
    }
    const lookup: Promise<CachedAccountScope> = (async (): Promise<CachedAccountScope> => {
      try {
        const account = await this.authAccount(signal);
        const scope = `${cliKey}\0${profile}\0${account.userId ?? status.region ?? ""}`;
        const entry: CachedAccountScope = { at: Date.now(), scope };
        if (epoch === cacheEpoch) {
          accountScopes.set(statusKey, entry);
        }
        return entry;
      } catch (error) {
        if (signal?.aborted || error instanceof DreaminaSetupError) {
          throw error;
        }
        log.debug("Dreamina auth account lookup failed, falling back to auth status scope", {
          error: error instanceof Error ? error.message : String(error)
        });
        const entry: CachedAccountScope = { at: Date.now(), scope: statusKey };
        if (epoch === cacheEpoch) {
          accountScopes.set(statusKey, entry);
        }
        return entry;
      }
    })();
    if (!signal && epoch === cacheEpoch) {
      accountScopeInFlight.set(statusKey, lookup);
    }
    try {
      return (await lookup).scope;
    } finally {
      if (accountScopeInFlight.get(statusKey) === lookup) {
        accountScopeInFlight.delete(statusKey);
      }
    }
  }

  /** Start device-code authorization without opening a browser on the host. */
  async startLogin({ force = false, signal }: { force?: boolean; signal?: AbortSignal } = {}): Promise<DreaminaLoginStartResult> {
    const args = ["auth", "login", "--no-browser", ...(force ? ["--force"] : [])];
    const data = await this.callAuth<{
      status?: string;
      state?: { loggedIn?: boolean; expiresAt?: string };
      challenge?: Partial<DreaminaLoginChallenge>;
    }>("auth login", args, { signal });
    if (data.state?.loggedIn || data.status === "authenticated" || data.status === "logged_in") {
      return { status: "authenticated", state: data.state };
    }
    const ch = data.challenge;
    if (!ch?.deviceCode || !ch.userCode || !ch.verificationUri) {
      throw new Error("Dreamina auth login returned no device authorization challenge");
    }
    const verificationUri = assertHttpsUrl(ch.verificationUri);
    const verificationUriComplete = ch.verificationUriComplete ? assertHttpsUrl(ch.verificationUriComplete) : undefined;
    return {
      status: "pending",
      challenge: {
        deviceCode: ch.deviceCode,
        userCode: ch.userCode,
        verificationUri,
        verificationUriComplete,
        pollSeconds: typeof ch.pollSeconds === "number" ? ch.pollSeconds : undefined,
        expiresAt: typeof ch.expiresAt === "string" ? ch.expiresAt : undefined
      }
    };
  }

  /** Wait until the user approves a pending device authorization in their browser. */
  async waitLogin(
    deviceCode: string,
    { timeoutMs = AUTH_WAIT_DEFAULT_TIMEOUT_MS, signal }: { timeoutMs?: number; signal?: AbortSignal } = {}
  ): Promise<DreaminaAuthStatus> {
    const seconds = Math.max(10, Math.ceil(timeoutMs / 1000));
    const data = await this.callAuth<{
      status?: string;
      state?: { loggedIn?: boolean; expiresAt?: string };
      version?: string;
      profile?: string;
      region?: string;
    }>("auth wait", ["auth", "wait", "--device-code", deviceCode, "--timeout", `${seconds}s`], {
      timeoutMs: timeoutMs + CALL_TIMEOUT_MS,
      signal,
      secrets: [deviceCode]
    });
    return {
      loggedIn: data.state?.loggedIn === true || data.status === "authenticated" || data.status === "logged_in",
      expiresAt: typeof data.state?.expiresAt === "string" ? data.state.expiresAt : undefined,
      version: typeof data.version === "string" ? data.version : undefined,
      profile: typeof data.profile === "string" ? data.profile : undefined,
      region: typeof data.region === "string" ? data.region : undefined
    };
  }

  /** Clear local Dreamina CLI sign-in state for the default profile. */
  async logout(signal?: AbortSignal): Promise<void> {
    await this.callAuth("auth logout", ["auth", "logout"], { signal });
  }

  /** Check that the CLI is installed and signed in, before anything is uploaded or paid for. */
  async check(signal?: AbortSignal): Promise<void> {
    const status = await this.authStatus(signal);
    if (!status.loggedIn) throw new DreaminaSetupError(`The Dreamina CLI is not signed in. ${LOGIN_HINT}`);
  }

  /** The id of the canvas called `name`, created on first use. */
  async canvas(name: string, scope?: string): Promise<string> {
    const key = `${this.cliCacheKey()}\0${scope ?? ""}\0${name}`;
    const existing = sharedCanvases.get(key);
    if (!existing || Date.now() - existing.at > CANVAS_TTL_MS) {
      const id = this.findOrCreateCanvas(name);
      const entry: CachedCanvas = { at: Date.now(), id };
      sharedCanvases.set(key, entry);
      id.catch(() => {
        if (sharedCanvases.get(key) === entry) {
          sharedCanvases.delete(key);
        }
      });
      return id;
    }
    return existing.id;
  }

  private async findOrCreateCanvas(name: string): Promise<string> {
    let cursor: string | undefined;
    do {
      const page = await this.call<{ items?: Array<{ projectId: string; name: string }>; nextCursor?: string; hasMore?: boolean }>(
        ["canvas", "ls", "--limit", "100", ...(cursor ? ["--cursor", cursor] : [])]
      );
      const found = page.items?.find((canvas) => canvas.name === name);
      if (found) return found.projectId;
      cursor = page.hasMore ? page.nextCursor : undefined;
    } while (cursor);
    const { project } = await this.call<{ project?: { projectId?: string } }>(["canvas", "create", name]);
    if (!project?.projectId) throw new Error("Dreamina created a canvas but gave no id for it");
    return project.projectId;
  }

  /** Upload one media file and return its resource id. */
  async upload(projectId: string, media: DreaminaUpload, signal?: AbortSignal): Promise<string> {
    return withTemporaryFile(`reference.${media.extension}`, async (path) => {
      await writeFile(path, media.bytes);
      const { resourceId } = await this.call<{ resourceId?: string }>(["resource", "upload", "--project-id", projectId, "--type", media.kind, "--file", path], { timeoutMs: TRANSFER_TIMEOUT_MS, signal });
      if (!resourceId) throw new Error(`Dreamina took the ${media.kind} but gave no id for it`);
      return resourceId;
    });
  }

  /**
   * Save `node` and run it, when its price is at most `creditCeiling`. The
   * caller owns `submitId`: it names the job even when the answer is lost.
   */
  async submit(projectId: string, node: DreaminaNode, submitId: string, creditCeiling: number, signal?: AbortSignal): Promise<void> {
    const flags = Object.entries(node.flags).flatMap(([name, value]) => (value === undefined ? [] : [`--${name}`, String(value)]));
    await this.call(
      [
        "node", "create", node.type,
        "--project-id", projectId,
        "--title", node.title,
        "--prompt", node.prompt,
        ...flags,
        ...(node.references ?? []).flatMap((id) => ["--ref", `res:${id}`]),
        "--submit-id", submitId,
        "--credit-ceiling", String(creditCeiling),
        "--run"
      ],
      { signal }
    );
  }

  /**
   * Look a job up by its submit id, without a wait for its result. A job whose
   * submit had no answer gets `LOCATE_TIMEOUT_MS` to show up. Returns null
   * when Dreamina has no record of it.
   */
  async locate(projectId: string, submitId: string, { fresh, signal }: { fresh: boolean; signal?: AbortSignal }): Promise<DreaminaOperation | null> {
    const deadline = Date.now() + LOCATE_TIMEOUT_MS;
    for (;;) {
      try {
        return await this.call<DreaminaOperation>(["operation", "status", submitId, "--project-id", projectId], { signal });
      } catch (error) {
        if (!(error instanceof DreaminaCliError) || error.exitCode !== EXIT.incomplete) throw error;
        if (error.noRecord && !fresh) return null;
        if (Date.now() >= deadline) {
          if (error.noRecord) return null;
          throw error;
        }
        await pause(WAIT_RETRY_MS, signal);
      }
    }
  }

  /**
   * Wait until the job ends or `timeoutMs` passes. Returns null when the time
   * is up: the job then still runs on Dreamina under the same submit id.
   */
  async wait(projectId: string, submitId: string, timeoutMs: number, signal?: AbortSignal): Promise<DreaminaOperation | null> {
    const deadline = Date.now() + timeoutMs;
    let failures = 0;
    for (;;) {
      const slice = Math.min(WAIT_SLICE_MS, deadline - Date.now());
      if (slice <= 0) return null;
      const started = Date.now();
      try {
        const operation = await this.call<DreaminaOperation>(
          ["operation", "wait", submitId, "--project-id", projectId, "--timeout", `${Math.ceil(slice / 1000)}s`, "--interval", `${WAIT_INTERVAL_SECONDS}s`],
          { timeoutMs: slice + CALL_TIMEOUT_MS, signal }
        );
        if (!RUNNING_STATE.test(operation.state ?? "")) return operation;
        await pause(WAIT_RETRY_MS, signal);
      } catch (error) {
        // Exit 20 means "not finished yet": the slice is over, or the CLI lost
        // the connection. A wait only reads, so it is safe to start again.
        if (!(error instanceof DreaminaCliError) || error.exitCode !== EXIT.incomplete) throw error;
        const endedEarly = Date.now() - started < slice / 2;
        failures = endedEarly ? failures + 1 : 0;
        if (failures > MAX_WAIT_FAILURES) throw error;
        if (endedEarly) await pause(WAIT_RETRY_MS, signal);
      }
    }
  }

  async download(projectId: string, resourceId: string, signal?: AbortSignal): Promise<Uint8Array> {
    return withTemporaryFile("result", async (path) => {
      await this.call(["resource", "download", resourceId, "--project-id", projectId, "--output", path], { timeoutMs: TRANSFER_TIMEOUT_MS, signal });
      return new Uint8Array(await readFile(path));
    });
  }
}

/** Run `run` with a path in a fresh private directory, and remove the directory after it. */
async function withTemporaryFile<T>(name: string, run: (path: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "nodetool-dreamina-"));
  try {
    return await run(join(directory, name));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("Dreamina generation aborted"));
    };
    if (signal?.aborted) return reject(new Error("Dreamina generation aborted"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
