/**
 * Master key management with keychain support.
 *
 * This module manages the master encryption key for secrets, storing it securely
 * in the system keychain (macOS Keychain, Windows Credential Manager, Linux Secret Service).
 *
 * Key sources (in order of precedence):
 * 1. SECRETS_MASTER_KEY environment variable
 * 2. System keychain via keytar
 * 3. Auto-generated key (persisted to keychain when available)
 *
 * NOTE on encryption compatibility: TS uses AES-256-GCM while Python uses Fernet.
 * Secrets encrypted in one runtime cannot be decrypted in the other.
 * New secrets must be created via the appropriate runtime's endpoints.
 */

import { generateMasterKey } from "./crypto.js";
import { createLogger } from "@nodetool-ai/config";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not behavior
const log = createLogger("nodetool.security.master-key");

const KEYRING_SERVICE = "nodetool";
const KEYRING_ACCOUNT = "secrets_master_key";

let cachedMasterKey: string | null = null;

interface InitFailure {
  message: string;
  isKeychainError: boolean;
}

/** Why the last key resolution failed, named when a secret then needs the key. */
let lastInitFailure: InitFailure | null = null;

/** In-flight resolution promise, used to de-duplicate concurrent first-run inits. */
let initInFlight: Promise<string> | null = null;

/** Generation counter at which `initInFlight` was started. */
let initInFlightGeneration = -1;

/** Monotonic generation counter bumped on cache/keychain mutations to fence stale resolutions. */
let cacheGeneration = 0;

/** Minimal keytar interface for the methods we use. */
interface KeytarModule {
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(
    service: string,
    account: string,
    password: string
  ): Promise<void>;
  deletePassword(service: string, account: string): Promise<boolean>;
}

/**
 * Thrown when the system keychain cannot be accessed. Callers can detect this
 * specifically (vs other startup failures) to decide whether re-prompting the
 * user for keychain access makes sense.
 */
export class KeychainAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeychainAccessError";
  }
}

const KEYCHAIN_BACKEND_MISSING = "Unable to load system keychain backend";

/**
 * True when init failed only because the keychain module could not load. A
 * command that never reads a stored secret can ignore it: getMasterKey names
 * the failure when a secret is read.
 */
export function isKeychainBackendMissing(err: Error): boolean {
  return err instanceof KeychainAccessError && err.message.includes(KEYCHAIN_BACKEND_MISSING);
}

function keychainAccessError(message: string): KeychainAccessError {
  return new KeychainAccessError(
    `${message}. Allow NodeTool access to the system keychain when prompted. ` +
      "On a machine without a keychain (a headless server or container), set SECRETS_MASTER_KEY instead: " +
      "export it, or add it to ~/.nodetool/.env, which the nodetool CLI loads at startup. " +
      "`nodetool env check` shows where each variable comes from."
  );
}

/** Lazy-load keytar. Keychain failures are fatal: no generated fallback key. */
let _keytarResolved: KeytarModule | null = null;
async function loadKeytar(): Promise<KeytarModule> {
  // Stryker disable next-line ConditionalExpression,BlockStatement: cache fast-path — re-importing yields the same module, so this mutant is behaviorally equivalent
  if (_keytarResolved) {
    return _keytarResolved;
  }
  try {
    const mod = await import("keytar");
    _keytarResolved = mod.default ?? mod;
    return _keytarResolved;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    // Debug only: many commands never read a stored secret. getMasterKey
    // names this failure when one does.
    // Stryker disable next-line all: diagnostic log, not behavior
    log.debug("keytar native module failed to load", { error: message });
    throw keychainAccessError(`${KEYCHAIN_BACKEND_MISSING}: ${message}`);
  }
}

/** Active keytar implementation (can be overridden in tests). */
let _keytar: KeytarModule | null = null;

/**
 * Replace the keytar implementation (for testing / dependency injection).
 */
export function setKeytarLoader(keytarImpl: KeytarModule): void {
  _keytar = keytarImpl;
  _keytarResolved = keytarImpl;
}

/**
 * Restore the default keytar implementation (for testing).
 */
export function resetKeytarLoader(): void {
  _keytar = null;
  _keytarResolved = null;
}

/**
 * Get the master encryption key (synchronous).
 *
 * Checks sources in order:
 * 1. Cached key (set previously by initMasterKey, setMasterKey, or a prior
 *    getMasterKey hit on SECRETS_MASTER_KEY).
 * 2. SECRETS_MASTER_KEY environment variable.
 *
 * Throws if neither is available. Callers MUST call {@link initMasterKey}
 * once at process startup (which loads from keychain / env and
 * persists a fresh key on first run) before the first sync access.
 * Auto-generating an ephemeral key here would silently encrypt secrets
 * with a value that disappears on exit — making them undecryptable on
 * the next launch — so we surface the missing-init explicitly instead.
 *
 * @returns The master key as a base64-encoded string.
 * @throws  If the key has not been initialized.
 */
export function getMasterKey(): string {
  if (cachedMasterKey !== null) {
    return cachedMasterKey;
  }

  const envKey = process.env["SECRETS_MASTER_KEY"];
  if (envKey) {
    // Stryker disable next-line all: diagnostic log, not behavior
    log.debug("Master key source", { source: "env" });
    cachedMasterKey = envKey;
    lastInitFailure = null;
    return envKey;
  }

  if (lastInitFailure !== null) {
    if (lastInitFailure.isKeychainError) {
      throw new KeychainAccessError(
        `${lastInitFailure.message}\nFor a machine without a system keychain (Docker, CI, ` +
          "Linux without libsecret), set SECRETS_MASTER_KEY to a base64-encoded 32-byte key."
      );
    }
    throw new Error(lastInitFailure.message);
  }

  throw new Error(
    "Master key is not initialized. Call `initMasterKey()` once at startup " +
      "(loads from system keychain / SECRETS_MASTER_KEY) " +
      "before any synchronous secret access. Auto-generating a key here would " +
      "silently encrypt secrets with a value that disappears on process exit."
  );
}

/**
 * Initialize the master key from all available sources (async).
 *
 * Should be called once at application startup to resolve the master key
 * from the keychain. After this call, getMasterKey() will return the
 * resolved key synchronously.
 *
 * Resolution order:
 * 1. SECRETS_MASTER_KEY environment variable
 * 2. System keychain via keytar
 * 3. Auto-generate and persist to keychain
 *
 * @returns The master key as a base64-encoded string.
 */
export async function initMasterKey(): Promise<string> {
  if (cachedMasterKey !== null) {
    return cachedMasterKey;
  }

  // Single-flight: concurrent first-run callers share one resolution. Without
  // this, each would independently generate a *different* key and race to
  // persist it, leaving the cache and keychain inconsistent and orphaning any
  // secrets encrypted under the losing key.
  if (initInFlight !== null && initInFlightGeneration === cacheGeneration) {
    return initInFlight;
  }

  const generation = cacheGeneration;
  const promise = resolveMasterKey(generation);
  initInFlight = promise;
  initInFlightGeneration = generation;
  try {
    const key = await promise;
    if (cacheGeneration === generation) {
      lastInitFailure = null;
    }
    return key;
  } catch (err: unknown) {
    if (cacheGeneration === generation) {
      lastInitFailure = {
        message: err instanceof Error ? err.message : String(err),
        isKeychainError: err instanceof KeychainAccessError
      };
    }
    throw err;
  } finally {
    if (initInFlight === promise) {
      initInFlight = null;
      initInFlightGeneration = -1;
    }
  }
}

/** Resolve the master key from all sources. See {@link initMasterKey}. */
async function resolveMasterKey(generation: number): Promise<string> {
  // 1. Check environment variable
  const envKey = process.env["SECRETS_MASTER_KEY"];
  if (envKey) {
    // Stryker disable next-line all: diagnostic log, not behavior
    log.debug("Master key source", { source: "env" });
    cachedMasterKey = envKey;
    return envKey;
  }

  // AWS Secrets Manager support was removed. Fail fast instead of silently
  // ignoring the variable: falling through to a generated key would orphan
  // every secret encrypted under the AWS-sourced key.
  if (process.env["AWS_SECRETS_MASTER_KEY_NAME"]) {
    throw new Error(
      "AWS_SECRETS_MASTER_KEY_NAME is set, but AWS Secrets Manager support " +
        "has been removed. Set SECRETS_MASTER_KEY to the key value that was " +
        "stored in AWS Secrets Manager, then unset AWS_SECRETS_MASTER_KEY_NAME."
    );
  }

  // 2. Try system keychain via keytar
  const keytar = _keytar ?? (await loadKeytar());
  try {
    const storedKey = await keytar.getPassword(
      KEYRING_SERVICE,
      KEYRING_ACCOUNT
    );
    if (storedKey) {
      // Stryker disable next-line all: diagnostic log, not behavior
      log.debug("Master key source", { source: "keychain" });
      if (cacheGeneration === generation) {
        cachedMasterKey = storedKey;
      }
      return storedKey;
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw keychainAccessError(`Unable to read master key from system keychain: ${message}`);
  }

  // 3. Auto-generate and persist to keychain. Persisting is mandatory; using
  // an unpersisted generated key would make encrypted secrets unrecoverable on
  // the next launch.
  if (cacheGeneration !== generation) {
    if (cachedMasterKey !== null) {
      return cachedMasterKey;
    }
    throw new Error(
      "Master key initialization was superseded by a concurrent key update."
    );
  }

  const newKey = generateMasterKey();
  try {
    await keytar.setPassword(KEYRING_SERVICE, KEYRING_ACCOUNT, newKey);
    // Stryker disable next-line all: diagnostic log, not behavior
    log.info("Master key generated and stored");
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw keychainAccessError(`Unable to store master key in system keychain: ${message}`);
  }
  if (cacheGeneration === generation) {
    cachedMasterKey = newKey;
  }
  return newKey;
}

/**
 * Clear the cached master key.
 *
 * Forces the next call to getMasterKey() or initMasterKey() to
 * re-read from environment or keychain.
 */
export function clearMasterKeyCache(): void {
  cacheGeneration++;
  cachedMasterKey = null;
  lastInitFailure = null;
}

/**
 * Set a specific master key (useful for testing or migration).
 *
 * @param masterKey - The master key to use.
 */
export function setMasterKey(masterKey: string): void {
  cacheGeneration++;
  cachedMasterKey = masterKey;
  lastInitFailure = null;
}

/**
 * Set the master key and persist it to the system keychain.
 *
 * @param masterKey - The master key to set (base64-encoded string).
 * @throws {Error} If keychain write fails.
 */
export async function setMasterKeyPersistent(masterKey: string): Promise<void> {
  const priorInit = initInFlight;
  const generation = ++cacheGeneration;
  if (priorInit !== null) {
    await priorInit.catch(() => undefined);
  }
  const keytar = _keytar ?? (await loadKeytar());
  await keytar.setPassword(KEYRING_SERVICE, KEYRING_ACCOUNT, masterKey);
  if (cacheGeneration === generation) {
    cacheGeneration++;
    cachedMasterKey = masterKey;
    lastInitFailure = null;
  }
}

/**
 * Delete the master key from the system keychain.
 *
 * WARNING: This will make all encrypted secrets inaccessible!
 *
 * @returns True if the key was deleted, false otherwise.
 * @throws {Error} If keychain deletion fails.
 */
export async function deleteMasterKey(): Promise<boolean> {
  const priorInit = initInFlight;
  const generation = ++cacheGeneration;
  if (priorInit !== null) {
    await priorInit.catch(() => undefined);
  }
  const keytar = _keytar ?? (await loadKeytar());
  const deleted = await keytar.deletePassword(
    KEYRING_SERVICE,
    KEYRING_ACCOUNT
  );
  if (cacheGeneration === generation) {
    cacheGeneration++;
    cachedMasterKey = null;
    lastInitFailure = null;
  }
  return deleted;
}

/**
 * Check if the master key is being sourced from an environment variable.
 *
 * @returns True if SECRETS_MASTER_KEY environment variable is set.
 */
export function isUsingEnvKey(): boolean {
  return Boolean(process.env["SECRETS_MASTER_KEY"]);
}
