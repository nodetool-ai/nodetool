/**
 * Pure, dependency-free backend-selection policy shared across `websocket`,
 * `cli-local`, `cli`, and diagnostics.
 *
 * Contains zero `node:` built-in imports and zero `process` references so it is
 * safe for browser bundles and minimal CLI graphs.
 */

/** Sole local owner user ID served by a single-user `nodetool-daemon`. */
export const LOCAL_DAEMON_OWNER_ID = "1";

/** Capability string advertised by `nodetool-daemon` for SQL RPCs. */
export const DAEMON_SQL_CAPABILITY = "sql.v1";

/** Capability string advertised by `nodetool-daemon` for secret-store RPCs. */
export const DAEMON_SECRETS_CAPABILITY = "secrets.v1";

/** Capability string advertised by `nodetool-daemon` for native trigger scheduling. */
export const DAEMON_TRIGGERS_CAPABILITY = "triggers.v1";

/** Capability set or array reported by a connected daemon client. */
export type DaemonCapabilityCollection =
  | ReadonlySet<string>
  | readonly string[]
  | null
  | undefined;

/** Multi-tenant exclusion reasons shared across server backend decisions. */
export type ServerMultiTenantReason =
  | "multi_tenant_supabase"
  | "multi_tenant_oidc"
  | "multi_tenant_auth_enforced"
  | "multi_tenant_api_users";

/** Whether configured API users (`FileUserManager` / `users.json`) were read reliably. */
export type ConfiguredUsersStatus = "known" | "unknown";

/** Database backend chosen by `packages/websocket` at server startup. */
export type ServerDatabaseBackend = "postgres" | "daemon" | "sqlite" | "unknown";

/** Reason explaining why `selectServerDatabaseBackend` chose its backend. */
export type ServerDatabaseBackendReason =
  | "postgres_configured"
  | "transient_sqlite"
  | ServerMultiTenantReason
  | "configured_users_unknown"
  | "daemon_disabled_by_env"
  | "daemon_enabled_by_env"
  | "daemon_binary_available"
  | "live_daemon_running"
  | "daemon_binary_unavailable";

/** Inputs for `selectServerDatabaseBackend`. */
export interface ServerDatabaseBackendInput {
  /** Configured PostgreSQL connection URL, or null/undefined/empty when unset. */
  readonly postgresDatabaseUrl: string | null | undefined;
  /** True for `:memory:` or `""` SQLite targets. */
  readonly sqliteTransient: boolean;
  /** True when Supabase Auth (`SUPABASE_URL` + `SUPABASE_KEY`) is configured. */
  readonly supabaseMode: boolean;
  /** True when OIDC SSO (`OIDC_ISSUER` + `OIDC_CLIENT_ID`) is configured. */
  readonly oidcMode: boolean;
  /** True when authentication is enforced across multiple users. */
  readonly enforceAuth: boolean;
  /**
   * User IDs configured in `FileUserManager` (`USERS_FILE`), if any.
   * Any non-`"1"` user ID or multiple users disable single-user daemon mode.
   */
  readonly apiUserIds: readonly string[];
  /**
   * Whether `apiUserIds` came from a reliable read of `users.json` (defaults to `"known"`).
   * When `"unknown"`, selection reports `{ backend: "unknown", reason: "configured_users_unknown" }`
   * instead of falsely claiming single-user daemon mode (`ASTRA2-14`).
   */
  readonly configuredUsersStatus?: ConfiguredUsersStatus;
  /** Raw `NODETOOL_DAEMON` environment value (`"0"`, `"1"`, or unset). */
  readonly daemonEnv: string | undefined;
  /**
   * Whether a validated `nodetool-daemon` installation is available.
   * Accepts a lazy thunk so callers skip binary lookup (and avoid failing on
   * unused overrides) when PostgreSQL, transient SQLite, multi-tenant auth,
   * or explicit `NODETOOL_DAEMON=0`/`1` already determines the backend.
   */
  readonly hasDaemonBinary: boolean | (() => boolean);
  /**
   * Whether a live `nodetool-daemon` is already serving the target database/dataDir.
   * Accepts a lazy thunk so callers only probe when single-user local mode is active,
   * `NODETOOL_DAEMON !== "0"`, and binary discovery did not already select `"daemon"`.
   */
  readonly hasLiveDaemon?: boolean | (() => boolean);
}

/** Result of `selectServerDatabaseBackend`. */
export interface ServerDatabaseBackendDecision {
  readonly backend: ServerDatabaseBackend;
  readonly reason: ServerDatabaseBackendReason;
}

/** Multi-tenant authentication flags extracted purely from environment variables. */
export interface ServerMultiTenantEnvFlags {
  readonly supabaseMode: boolean;
  readonly oidcMode: boolean;
  readonly enforceAuth: boolean;
}

/** Local CLI database backend choice (`packages/cli-local`). */
export type LocalDbBackend = "daemon" | "sqlite";

/** Reason explaining why `selectLocalDbBackend` chose its backend. */
export type LocalDbBackendReason =
  | "transient_sqlite"
  | "daemon_disabled_by_env"
  | "daemon_enabled_by_env"
  | "daemon_binary_available"
  | "daemon_binary_unavailable";

/** Inputs for `selectLocalDbBackend`. */
export interface LocalDbBackendInput {
  /** True for `:memory:` or `""` SQLite targets. */
  readonly sqliteTransient: boolean;
  /** Raw `NODETOOL_DAEMON` environment value (`"0"`, `"1"`, or unset). */
  readonly daemonEnv: string | undefined;
  /**
   * Whether a validated `nodetool-daemon` installation is available.
   * Accepts a lazy thunk so callers skip binary lookup when transient or
   * explicit `NODETOOL_DAEMON=0`/`1` already determines the answer.
   */
  readonly hasDaemonBinary: boolean | (() => boolean);
}

/** Result of `selectLocalDbBackend`. */
export interface LocalDbBackendDecision {
  readonly backend: LocalDbBackend;
  readonly useDaemon: boolean;
  readonly reason: LocalDbBackendReason;
}

/** Local CLI secret store backend choice (`packages/cli`). */
export type LocalSecretStoreBackend = "daemon" | "sqlite-encrypted";

/** Reason explaining why `selectLocalSecretStoreBackend` chose its backend. */
export type LocalSecretStoreBackendReason =
  | "daemon_disabled_by_env"
  | "non_local_user"
  | "invalid_database_target"
  | "transient_sqlite"
  | "daemon_enabled_by_env"
  | "daemon_binary_available"
  | "daemon_binary_unavailable";

/** Inputs for `selectLocalSecretStoreBackend`. */
export interface LocalSecretStoreBackendInput {
  /** Raw `NODETOOL_DAEMON` environment value (`"0"`, `"1"`, or unset). */
  readonly daemonEnv: string | undefined;
  /** Requesting owner user ID (only `"1"` is eligible for local daemon secrets). */
  readonly userId: string;
  /** True for `:memory:` or `""` SQLite targets. */
  readonly sqliteTransient: boolean;
  /** True when the configured DB target could not be resolved or classified cleanly. */
  readonly invalidDatabaseTarget?: boolean;
  /**
   * Whether a validated `nodetool-daemon` installation is available.
   * Accepts a lazy thunk so callers skip binary lookup when env, user, or
   * target already decides the outcome.
   */
  readonly hasDaemonBinary: boolean | (() => boolean);
}

/** Result of `selectLocalSecretStoreBackend`. */
export interface LocalSecretStoreBackendDecision {
  readonly backend: LocalSecretStoreBackend;
  readonly useDaemon: boolean;
  readonly reason: LocalSecretStoreBackendReason;
}

/** Pure trigger ownership decision computed from negotiated daemon capabilities. */
export interface DaemonTriggerOwnershipDecision {
  readonly daemonOwnsLocalTriggers: boolean;
  readonly triggerServiceOptions: {
    readonly scheduler?: false;
    readonly fileWatch?: false;
  };
}

/** Trigger scheduling backend mode. */
export type TriggersBackendMode = "daemon" | "node" | "disabled";

/** Eligibility reason for trigger scheduling based on installed binaries and config. */
export type TriggerEligibilityReason =
  | "triggers_disabled_by_env"
  | "daemon_database_inactive"
  | "configured_users_unknown"
  | "runner_and_guest_available"
  | "runner_or_guest_unavailable";

/** Installed eligibility entry for secrets (incorporating server multi-tenant exclusions). */
export interface InstalledSecretsEligibility {
  readonly backend: LocalSecretStoreBackend | "unknown";
  readonly useDaemon: boolean;
  readonly reason:
    | LocalSecretStoreBackendReason
    | ServerMultiTenantReason
    | "configured_users_unknown";
}

/** Installed eligibility entry for trigger scheduling. */
export interface InstalledTriggersEligibility {
  readonly backend: TriggersBackendMode | "unknown";
  readonly reason: TriggerEligibilityReason;
}

/** Predicted backend eligibility derived from configuration and installed binaries only. */
export interface InstalledBackendEligibility {
  readonly database: ServerDatabaseBackendDecision;
  readonly secrets: InstalledSecretsEligibility;
  readonly triggers: InstalledTriggersEligibility;
}

/** Read-only snapshot of a live daemon instance when inspected by diagnostics or a host. */
export interface LiveDaemonObservation {
  /** True when live endpoint inspection was attempted (without starting a daemon). */
  readonly inspected: boolean;
  /** True when a live daemon responded to read-only inspection. */
  readonly running: boolean;
  /** Capabilities advertised by the running daemon (e.g. `sql.v1`, `secrets.v1`, `triggers.v1`). */
  readonly capabilities?: DaemonCapabilityCollection;
}

/** Connection state summarized on `ObservedLiveBackendOwnership`. */
export type ObservedLiveDaemonState = "connected" | "not_running" | "not_inspected";

/** Observed database ownership entry. */
export interface ObservedDatabaseOwnership {
  readonly backend: ServerDatabaseBackend;
  readonly observed: boolean;
  readonly reason:
    | ServerDatabaseBackendReason
    | "live_daemon_serving"
    | "live_daemon_missing_sql_capability"
    | "live_daemon_not_running"
    | "live_daemon_not_inspected";
}

/** Observed secrets ownership entry. */
export interface ObservedSecretsOwnership {
  readonly backend: LocalSecretStoreBackend | "unknown";
  readonly observed: boolean;
  readonly reason:
    | LocalSecretStoreBackendReason
    | ServerMultiTenantReason
    | "configured_users_unknown"
    | "live_daemon_secrets_v1"
    | "live_daemon_missing_secrets_capability"
    | "live_daemon_not_running"
    | "live_daemon_not_inspected";
}

/** Observed trigger scheduling ownership entry. */
export interface ObservedTriggersOwnership {
  readonly backend: TriggersBackendMode | "unknown";
  readonly observed: boolean;
  readonly reason:
    | "triggers_disabled_by_env"
    | "daemon_database_inactive"
    | "configured_users_unknown"
    | "live_daemon_triggers_v1"
    | "live_daemon_missing_triggers_capability"
    | "live_daemon_not_running"
    | "live_daemon_not_inspected";
}

/** Live runtime ownership derived from non-daemon rules and negotiated live daemon capabilities. */
export interface ObservedLiveBackendOwnership {
  readonly liveDaemonState: ObservedLiveDaemonState;
  readonly database: ObservedDatabaseOwnership;
  readonly secrets: ObservedSecretsOwnership;
  readonly triggers: ObservedTriggersOwnership;
}

/** Combined input for `evaluateBackendSelection`. */
export interface BackendSelectionEvaluationInput {
  /** Configured PostgreSQL connection URL, or null/undefined/empty when unset. */
  readonly postgresDatabaseUrl: string | null | undefined;
  /** True for `:memory:` or `""` SQLite targets. */
  readonly sqliteTransient: boolean;
  /** True when the configured local database target is invalid/conflicting. */
  readonly invalidDatabaseTarget?: boolean;
  /** True when Supabase Auth (`SUPABASE_URL` + `SUPABASE_KEY`) is configured. */
  readonly supabaseMode?: boolean;
  /** True when OIDC SSO (`OIDC_ISSUER` + `OIDC_CLIENT_ID`) is configured. */
  readonly oidcMode?: boolean;
  /** True when authentication is enforced across multiple users. */
  readonly enforceAuth?: boolean;
  /** Configured API user IDs (any non-`"1"` user or multiple users disable single-user daemon mode). */
  readonly apiUserIds?: readonly string[];
  /**
   * Whether `apiUserIds` came from a reliable read of `users.json` (defaults to `"known"`).
   * When `"unknown"`, daemon eligibility and ownership report `"unknown"` (`configured_users_unknown`)
   * instead of falsely claiming single-user daemon mode (`ASTRA2-14`).
   */
  readonly configuredUsersStatus?: ConfiguredUsersStatus;
  /** Owner user ID for local secret store evaluation (defaults to `"1"`). */
  readonly userId?: string;
  /** Raw `NODETOOL_DAEMON` environment value. */
  readonly daemonEnv: string | undefined;
  /** Raw `NODETOOL_DISABLE_TRIGGERS` environment value. */
  readonly disableTriggersEnv?: string | undefined;
  /** Whether a validated `nodetool-daemon` installation is available. */
  readonly hasDaemonBinary: boolean;
  /** Whether a validated `nodetool-scheduler` installation is available (defaults to `hasDaemonBinary`). */
  readonly hasSchedulerBinary?: boolean;
  /** Whether `nodetool-graph-runner` resolved together with its guest bundle and assets. */
  readonly hasGraphRunnerWithGuest?: boolean;
  /** Optional read-only observation of a currently running daemon. */
  readonly liveDaemon?: LiveDaemonObservation;
}

/**
 * Unified backend-selection report cleanly separating predicted eligibility
 * from observed live ownership.
 */
export interface BackendSelectionEvaluation {
  readonly installedEligibility: InstalledBackendEligibility;
  readonly observedLiveOwnership: ObservedLiveBackendOwnership;
}

function isNonEmptyString(value: string | null | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isStringElement(value: string): value is string {
  return typeof value === "string";
}

function isLazyPredicate(
  value: boolean | (() => boolean)
): value is () => boolean {
  return typeof value === "function";
}

function evaluateHasDaemonBinary(value: boolean | (() => boolean)): boolean {
  return isLazyPredicate(value) ? value() : value;
}

function resolveMultiTenantReason(input: {
  readonly supabaseMode: boolean;
  readonly oidcMode: boolean;
  readonly enforceAuth: boolean;
  readonly apiUserIds: readonly string[];
}): ServerMultiTenantReason | null {
  if (input.supabaseMode) {
    return "multi_tenant_supabase";
  }
  if (input.oidcMode) {
    return "multi_tenant_oidc";
  }
  if (input.enforceAuth) {
    return "multi_tenant_auth_enforced";
  }
  const uniqueApiUsers = new Set(
    input.apiUserIds.filter((id) => isStringElement(id) && id.length > 0)
  );
  if (
    uniqueApiUsers.size > 1 ||
    [...uniqueApiUsers].some((id) => id !== LOCAL_DAEMON_OWNER_ID)
  ) {
    return "multi_tenant_api_users";
  }
  return null;
}

/** Return true when `value` uses a `postgres://` or `postgresql://` scheme. */
export function isPostgresConnectionUrl(value: string | null | undefined): boolean {
  if (!isNonEmptyString(value)) {
    return false;
  }
  const lower = value.trim().toLowerCase();
  return lower.startsWith("postgres://") || lower.startsWith("postgresql://");
}

/**
 * Derive server multi-tenant auth flags from environment variables alone,
 * matching `packages/websocket/src/server.ts`.
 */
export function extractServerMultiTenantFlags(
  env: Readonly<Record<string, string | undefined>>
): ServerMultiTenantEnvFlags {
  const supabaseMode = Boolean(
    isNonEmptyString(env["SUPABASE_URL"]) && isNonEmptyString(env["SUPABASE_KEY"])
  );
  const oidcMode = Boolean(
    isNonEmptyString(env["OIDC_ISSUER"]) && isNonEmptyString(env["OIDC_CLIENT_ID"])
  );
  return {
    supabaseMode,
    oidcMode,
    enforceAuth: supabaseMode || oidcMode
  };
}

/** Return true when `capabilities` contains `capability`. */
export function hasDaemonCapability(
  capabilities: DaemonCapabilityCollection,
  capability: string
): boolean {
  if (capabilities === null || capabilities === undefined) {
    return false;
  }
  if (capabilities instanceof Set) {
    return capabilities.has(capability);
  }
  return Array.isArray(capabilities) && capabilities.includes(capability);
}

/**
 * Decide which database backend `packages/websocket` opens at startup.
 *
 * `"daemon"` is selected ONLY for an explicitly single-user local SQLite
 * deployment where every authenticated request resolves to owner `"1"`. Any
 * PostgreSQL deployment, transient SQLite target, Supabase/OIDC auth mode,
 * enforced auth, multi-user / non-`"1"` API-user configuration, or
 * `NODETOOL_DAEMON=0` override stays on its direct database adapter.
 */
export function selectServerDatabaseBackend(
  input: ServerDatabaseBackendInput
): ServerDatabaseBackendDecision {
  if (isNonEmptyString(input.postgresDatabaseUrl)) {
    return { backend: "postgres", reason: "postgres_configured" };
  }
  if (input.sqliteTransient) {
    return { backend: "sqlite", reason: "transient_sqlite" };
  }
  const multiTenantReason = resolveMultiTenantReason(input);
  if (multiTenantReason !== null) {
    return { backend: "sqlite", reason: multiTenantReason };
  }
  if (input.daemonEnv === "0") {
    return { backend: "sqlite", reason: "daemon_disabled_by_env" };
  }
  if (input.configuredUsersStatus === "unknown") {
    return { backend: "unknown", reason: "configured_users_unknown" };
  }
  if (input.daemonEnv === "1") {
    return { backend: "daemon", reason: "daemon_enabled_by_env" };
  }
  if (evaluateHasDaemonBinary(input.hasDaemonBinary)) {
    return { backend: "daemon", reason: "daemon_binary_available" };
  }
  if (input.hasLiveDaemon !== undefined && evaluateHasDaemonBinary(input.hasLiveDaemon)) {
    return { backend: "daemon", reason: "live_daemon_running" };
  }
  return { backend: "sqlite", reason: "daemon_binary_unavailable" };
}

/**
 * Decide whether local in-process CLI database access (`packages/cli-local`)
 * routes through `nodetool-daemon` or opens direct SQLite under `writer.lock`.
 */
export function selectLocalDbBackend(
  input: LocalDbBackendInput
): LocalDbBackendDecision {
  if (input.sqliteTransient) {
    return { backend: "sqlite", useDaemon: false, reason: "transient_sqlite" };
  }
  if (input.daemonEnv === "0") {
    return { backend: "sqlite", useDaemon: false, reason: "daemon_disabled_by_env" };
  }
  if (input.daemonEnv === "1") {
    return { backend: "daemon", useDaemon: true, reason: "daemon_enabled_by_env" };
  }
  if (evaluateHasDaemonBinary(input.hasDaemonBinary)) {
    return { backend: "daemon", useDaemon: true, reason: "daemon_binary_available" };
  }
  return { backend: "sqlite", useDaemon: false, reason: "daemon_binary_unavailable" };
}

/** Boolean convenience wrapper around `selectLocalDbBackend`. */
export function shouldUseDaemonForLocalDb(input: LocalDbBackendInput): boolean {
  return selectLocalDbBackend(input).useDaemon;
}

/**
 * Decide whether local CLI secret operations (`packages/cli`) route through
 * `nodetool-daemon` (`secrets.v1`) or direct encrypted SQLite.
 */
export function selectLocalSecretStoreBackend(
  input: LocalSecretStoreBackendInput
): LocalSecretStoreBackendDecision {
  if (input.daemonEnv === "0") {
    return {
      backend: "sqlite-encrypted",
      useDaemon: false,
      reason: "daemon_disabled_by_env"
    };
  }
  if (input.userId !== LOCAL_DAEMON_OWNER_ID) {
    return {
      backend: "sqlite-encrypted",
      useDaemon: false,
      reason: "non_local_user"
    };
  }
  if (input.invalidDatabaseTarget === true) {
    return {
      backend: "sqlite-encrypted",
      useDaemon: false,
      reason: "invalid_database_target"
    };
  }
  if (input.sqliteTransient) {
    return {
      backend: "sqlite-encrypted",
      useDaemon: false,
      reason: "transient_sqlite"
    };
  }
  if (input.daemonEnv === "1") {
    return {
      backend: "daemon",
      useDaemon: true,
      reason: "daemon_enabled_by_env"
    };
  }
  if (evaluateHasDaemonBinary(input.hasDaemonBinary)) {
    return {
      backend: "daemon",
      useDaemon: true,
      reason: "daemon_binary_available"
    };
  }
  return {
    backend: "sqlite-encrypted",
    useDaemon: false,
    reason: "daemon_binary_unavailable"
  };
}

/** Boolean convenience wrapper around `selectLocalSecretStoreBackend`. */
export function shouldUseDaemonForLocalSecrets(
  input: LocalSecretStoreBackendInput
): boolean {
  return selectLocalSecretStoreBackend(input).useDaemon;
}

/**
 * Determine whether a connected `nodetool-daemon` owns local trigger
 * scheduling based strictly on its negotiated `triggers.v1` capability.
 */
export function evaluateDaemonTriggerOwnership(
  capabilities: DaemonCapabilityCollection
): DaemonTriggerOwnershipDecision {
  const daemonOwnsLocalTriggers = hasDaemonCapability(
    capabilities,
    DAEMON_TRIGGERS_CAPABILITY
  );
  return {
    daemonOwnsLocalTriggers,
    triggerServiceOptions: daemonOwnsLocalTriggers
      ? { scheduler: false, fileWatch: false }
      : {}
  };
}

/**
 * Evaluate installed backend eligibility and observed live ownership together
 * using one shared policy for hosts and diagnostics (`F9` / `D3`).
 *
 * Installed eligibility reflects what configuration and local binaries can
 * support. Observed live ownership derives active daemon ownership strictly
 * from negotiated live capabilities (for example `triggers.v1` and `secrets.v1`)
 * rather than assuming an installed graph runner means a live daemon owns
 * triggers.
 */
export function evaluateBackendSelection(
  input: BackendSelectionEvaluationInput
): BackendSelectionEvaluation {
  const supabaseMode = input.supabaseMode === true;
  const oidcMode = input.oidcMode === true;
  const enforceAuth = input.enforceAuth === true;
  const apiUserIds = input.apiUserIds ?? [];
  const userId = input.userId ?? LOCAL_DAEMON_OWNER_ID;
  const hasSchedulerBinary = input.hasSchedulerBinary ?? input.hasDaemonBinary;
  const hasGraphRunnerWithGuest = input.hasGraphRunnerWithGuest === true;

  const configuredUsersStatus = input.configuredUsersStatus ?? "known";
  const databaseEligibility = selectServerDatabaseBackend({
    postgresDatabaseUrl: input.postgresDatabaseUrl,
    sqliteTransient: input.sqliteTransient,
    supabaseMode,
    oidcMode,
    enforceAuth,
    apiUserIds,
    configuredUsersStatus,
    daemonEnv: input.daemonEnv,
    hasDaemonBinary: input.hasDaemonBinary
  });

  const multiTenantReason = resolveMultiTenantReason({
    supabaseMode,
    oidcMode,
    enforceAuth,
    apiUserIds
  });

  let secretsEligibility: InstalledSecretsEligibility;
  if (multiTenantReason !== null) {
    secretsEligibility = {
      backend: "sqlite-encrypted",
      useDaemon: false,
      reason: multiTenantReason
    };
  } else if (input.daemonEnv === "0") {
    secretsEligibility = {
      backend: "sqlite-encrypted",
      useDaemon: false,
      reason: "daemon_disabled_by_env"
    };
  } else if (userId !== LOCAL_DAEMON_OWNER_ID) {
    secretsEligibility = {
      backend: "sqlite-encrypted",
      useDaemon: false,
      reason: "non_local_user"
    };
  } else if (input.invalidDatabaseTarget === true) {
    secretsEligibility = {
      backend: "sqlite-encrypted",
      useDaemon: false,
      reason: "invalid_database_target"
    };
  } else if (input.sqliteTransient) {
    secretsEligibility = {
      backend: "sqlite-encrypted",
      useDaemon: false,
      reason: "transient_sqlite"
    };
  } else if (configuredUsersStatus === "unknown") {
    secretsEligibility = {
      backend: "unknown",
      useDaemon: false,
      reason: "configured_users_unknown"
    };
  } else {
    secretsEligibility = selectLocalSecretStoreBackend({
      daemonEnv: input.daemonEnv,
      userId,
      sqliteTransient: input.sqliteTransient,
      invalidDatabaseTarget: input.invalidDatabaseTarget,
      hasDaemonBinary: input.hasDaemonBinary
    });
  }

  let triggersEligibility: InstalledTriggersEligibility;
  if (input.disableTriggersEnv === "1") {
    triggersEligibility = {
      backend: "disabled",
      reason: "triggers_disabled_by_env"
    };
  } else if (databaseEligibility.backend === "unknown") {
    triggersEligibility = {
      backend: "unknown",
      reason: "configured_users_unknown"
    };
  } else if (databaseEligibility.backend !== "daemon") {
    triggersEligibility = {
      backend: "node",
      reason: "daemon_database_inactive"
    };
  } else if (hasGraphRunnerWithGuest && hasSchedulerBinary) {
    triggersEligibility = {
      backend: "daemon",
      reason: "runner_and_guest_available"
    };
  } else {
    triggersEligibility = {
      backend: "node",
      reason: "runner_or_guest_unavailable"
    };
  }

  const live = input.liveDaemon;
  const liveDaemonState: ObservedLiveDaemonState =
    live?.running === true
      ? "connected"
      : live?.inspected === true
        ? "not_running"
        : "not_inspected";

  let observedDatabase: ObservedDatabaseOwnership;
  if (databaseEligibility.backend === "unknown") {
    observedDatabase = {
      backend: "unknown",
      observed: false,
      reason: databaseEligibility.reason
    };
  } else if (databaseEligibility.backend !== "daemon") {
    observedDatabase = {
      backend: databaseEligibility.backend,
      observed: true,
      reason: databaseEligibility.reason
    };
  } else if (liveDaemonState === "connected") {
    const hasCapabilities = live?.capabilities !== undefined && live.capabilities !== null;
    if (!hasCapabilities || hasDaemonCapability(live?.capabilities, DAEMON_SQL_CAPABILITY)) {
      observedDatabase = {
        backend: "daemon",
        observed: true,
        reason: "live_daemon_serving"
      };
    } else {
      observedDatabase = {
        backend: "sqlite",
        observed: true,
        reason: "live_daemon_missing_sql_capability"
      };
    }
  } else {
    observedDatabase = {
      backend: "unknown",
      observed: false,
      reason:
        liveDaemonState === "not_running"
          ? "live_daemon_not_running"
          : "live_daemon_not_inspected"
    };
  }

  let observedSecrets: ObservedSecretsOwnership;
  if (secretsEligibility.backend === "unknown") {
    observedSecrets = {
      backend: "unknown",
      observed: false,
      reason: secretsEligibility.reason
    };
  } else if (!secretsEligibility.useDaemon) {
    observedSecrets = {
      backend: "sqlite-encrypted",
      observed: true,
      reason: secretsEligibility.reason
    };
  } else if (liveDaemonState === "connected") {
    const hasCapabilities = live?.capabilities !== undefined && live.capabilities !== null;
    if (!hasCapabilities || hasDaemonCapability(live?.capabilities, DAEMON_SECRETS_CAPABILITY)) {
      observedSecrets = {
        backend: "daemon",
        observed: true,
        reason: "live_daemon_secrets_v1"
      };
    } else {
      observedSecrets = {
        backend: "sqlite-encrypted",
        observed: true,
        reason: "live_daemon_missing_secrets_capability"
      };
    }
  } else {
    observedSecrets = {
      backend: "unknown",
      observed: false,
      reason:
        liveDaemonState === "not_running"
          ? "live_daemon_not_running"
          : "live_daemon_not_inspected"
    };
  }

  let observedTriggers: ObservedTriggersOwnership;
  if (input.disableTriggersEnv === "1") {
    observedTriggers = {
      backend: "disabled",
      observed: true,
      reason: "triggers_disabled_by_env"
    };
  } else if (databaseEligibility.backend === "unknown") {
    observedTriggers = {
      backend: "unknown",
      observed: false,
      reason: "configured_users_unknown"
    };
  } else if (databaseEligibility.backend !== "daemon") {
    observedTriggers = {
      backend: "node",
      observed: true,
      reason: "daemon_database_inactive"
    };
  } else if (liveDaemonState === "connected") {
    const triggerOwnership = evaluateDaemonTriggerOwnership(live?.capabilities);
    observedTriggers = triggerOwnership.daemonOwnsLocalTriggers
      ? {
          backend: "daemon",
          observed: true,
          reason: "live_daemon_triggers_v1"
        }
      : {
          backend: "node",
          observed: true,
          reason: "live_daemon_missing_triggers_capability"
        };
  } else {
    observedTriggers = {
      backend: "unknown",
      observed: false,
      reason:
        liveDaemonState === "not_running"
          ? "live_daemon_not_running"
          : "live_daemon_not_inspected"
    };
  }

  return {
    installedEligibility: {
      database: databaseEligibility,
      secrets: secretsEligibility,
      triggers: triggersEligibility
    },
    observedLiveOwnership: {
      liveDaemonState,
      database: observedDatabase,
      secrets: observedSecrets,
      triggers: observedTriggers
    }
  };
}
