/**
 * The error of every failed connect and call. `code` is the wire code of the
 * daemon's answer (daemon.md 4.5) unchanged, or one of the client's own codes
 * in {@link ClientErrorCode}. `details` is the `data` object of the answer.
 */
export class DaemonError extends Error {
  readonly code: string;
  readonly details?: unknown;
  /** The `retryable` flag of the answer, or the client's own judgement. */
  readonly retryable: boolean;

  constructor(code: string, message: string, details?: unknown, retryable = false) {
    super(message);
    this.name = "DaemonError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
    this.retryable = retryable;
  }
}

/** The codes that the client sets itself. The daemon's own codes pass through. */
export const ClientErrorCode = {
  /** A `want` entry is not in the daemon's capabilities. Details: `{capability}`. */
  missingCapability: "missing_capability",
  /** The daemon of the folder serves another database. Details: `{database}`. */
  otherDatabase: "other_database",
  /** A NodeTool server holds `writer.lock`. Details: `{baseUrl}` when it publishes one. */
  serverOwns: "server_owns",
  /** Another app holds `writer.lock`. Details: `{holder, pid}`. */
  writerLocked: "writer_locked",
  /** The database is newer than the daemon. Details: `{database, daemon}`. */
  schemaTooNew: "schema_too_new",
  /** The daemon could not migrate the database. Details: `{message}`. */
  migrationFailed: "migration_failed",
  /** No daemon answered within the start deadline or the launch limit. */
  startFailed: "start_failed",
  /** No `nodetool-daemon` executable was found. */
  daemonNotFound: "daemon_not_found",
  /** `start: false`, and no daemon listens. */
  noDaemon: "no_daemon",
  /** The runtime or endpoint folder, or a folder above them, could be replaced by another user. */
  endpointDir: "endpoint_dir",
  /** The connection was lost. Details: `{subject: "outcome_unknown" | "not_applied"}`. */
  offline: "offline",
  /** A frame or a handshake broke the wire protocol. */
  protocol: "protocol",
  /** A payload above `welcome.limits.maxPayloadBytes`. Details: `{limit}`. */
  tooLarge: "too_large",
  /** The client deadline of the call passed. */
  timeout: "timeout",
  /** The caller's `AbortSignal` ended the call. */
  cancelled: "cancelled",
  /** The client is closed. */
  closed: "closed",
  /** The platform has no transport yet. */
  unsupported: "unsupported",
  /** A request the client refuses before it sends it, such as params that are not an object. */
  validation: "validation"
} as const;

export type ClientErrorCode = (typeof ClientErrorCode)[keyof typeof ClientErrorCode];

/** Internal: nothing listens at the endpoint. Discovery starts a daemon. */
export const NOT_LISTENING = "not_listening";
/** Internal: a daemon listens and its listen backlog is full (EAGAIN on Linux). Discovery connects again. */
export const BACKLOG_FULL = "backlog_full";
