/**
 * The form of a service module: typed procedures with a manifest. The server
 * calls a module in Node through `createNodeClient`. The native Host loads
 * its bundle in QuickJS through `serveModule`. See
 * docs/plans/native-apps/service-modules.md.
 */

/**
 * A compiled schema check or a Zod schema. A failed parse throws with
 * `issues`, and may add `data` of the shape `ModuleErrorData`.
 */
export interface Check<T> {
  parse(value: unknown): T;
}

/**
 * An input check that builds its schema at first use, so a guest that never
 * calls the procedure never builds it. The call waits for the parse.
 */
export interface LazyCheck<T> {
  parse(value: unknown): Promise<T>;
}

export interface Needs {
  /** The NodeTool database, through `@nodetool-ai/models`. */
  db?: "read" | "write";
  /** Project folders of the granted scope. */
  folders?: "read" | "write";
  fetch?: { origins: string[]; secret?: string; baseUrlSetting?: string }[];
  /** Other URLs, under `safeFetch`, never with a key. */
  publicFetch?: boolean;
  /** A CodeAct sandbox session owned by the Host. */
  sandbox?: boolean;
  /** Executable names. First-party only. */
  spawn?: string[];
}

export interface Caller {
  userId: string;
  projectId?: string;
}

/** Structured log fields. */
export type LogFields = Readonly<Record<string, unknown>>;

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface CallContext<Item = never> {
  readonly callId: string;
  readonly signal: AbortSignal;
  readonly caller: Caller;
  /** Stream procedures only. */
  emit(item: Item): void;
  log(level: LogLevel, message: string, fields?: LogFields): void;
  /** Milliseconds, from the host clock. */
  now(): number;
  /**
   * Runs `work` after the call answers. The guest answers first and runs
   * `work` before its next call starts. The Node client answers after
   * `work`. A failure of `work` is logged and changes no answer.
   */
  afterReply(work: () => Promise<void>): void;
}

export interface Procedure<I, O, Item = never, Env = unknown> {
  shape: "call" | "stream";
  effect: "read" | "write";
  /** Run the whole procedure in one database transaction. */
  transaction?: boolean;
  /**
   * `trusted` when every caller builds the input with a generated codec, for
   * example a read the Host calls. The manifest records it as `trustedInput`.
   */
  input: Check<I> | LazyCheck<I> | { trusted: true };
  /** `trusted` when the module built the output from checked parts. */
  output: Check<O> | { trusted: true };
  item?: Check<Item>;
  run(input: I, ctx: CallContext<Item>, env: Env): Promise<O>;
}

export type ErrorCode =
  | "NotGranted"
  | "Conflict"
  | "Invalid"
  | "NotFound"
  | "Unauthorized"
  | "Cancelled"
  | "Unsupported"
  | "Internal";

export interface ModuleIssue {
  path: PropertyKey[];
  message: string;
  code?: string;
}

/** The facts a caller needs to act on an error. Each code sets its own fields. */
export interface ModuleErrorData {
  /** `Conflict`: the revision stored now. */
  currentUpdatedAt?: string;
  /** `Invalid`: every path the strict schema does not declare. */
  unknownFields?: string[];
  /** `SchemaMismatch`: the stored schema version and the one the save sent. */
  stored?: number;
  sent?: number;
  /** `NotGranted`: the files the save attaches and the caller cannot read. */
  refs?: string[];
  /** `Unauthorized`: the refused setting key. */
  key?: string;
}

/** The one error shape of every module, as it crosses the guest protocol. */
export interface ModuleErrorShape {
  code: ErrorCode;
  message: string;
  status?: number;
  issues?: ModuleIssue[];
  data?: ModuleErrorData;
}

/** The error a client throws for a refused input, an output, a cancel or a bug. */
export class ServiceModuleError extends Error {
  readonly code: ErrorCode;
  readonly status?: number;
  readonly issues?: ModuleIssue[];
  readonly data?: ModuleErrorData;

  constructor(shape: ModuleErrorShape, options?: { cause?: unknown }) {
    super(shape.message, options);
    this.name = "ServiceModuleError";
    this.code = shape.code;
    if (shape.status !== undefined) this.status = shape.status;
    if (shape.issues !== undefined) this.issues = shape.issues;
    if (shape.data !== undefined) this.data = shape.data;
  }

  toShape(): ModuleErrorShape {
    return {
      code: this.code,
      message: this.message,
      ...(this.status !== undefined && { status: this.status }),
      ...(this.issues !== undefined && { issues: this.issues }),
      ...(this.data !== undefined && { data: this.data })
    };
  }
}

// oxlint-disable-next-line typescript/no-explicit-any -- A procedure table holds procedures of different input and output types.
export type AnyProcedure<Env> = Procedure<any, any, any, Env>;

export interface ModuleDefinition<Env, P extends Record<string, AnyProcedure<Env>>> {
  /** "documents", "rows", "providers". */
  name: string;
  /** Rises on any procedure or schema change. */
  version: number;
  /** The loader contract. */
  hostApi: 1;
  concurrency: "serial" | "concurrent";
  needs: Needs;
  procedures: P;
  /**
   * The module's own errors in the common shape, for the guest protocol.
   * Undefined for an error it does not know, which crosses as `Internal`.
   */
  errorOf?(error: unknown): ModuleErrorShape | undefined;
}

export interface ModuleManifest {
  name: string;
  version: number;
  hostApi: 1;
  concurrency: "serial" | "concurrent";
  needs: Needs;
  procedures: Record<
    string,
    {
      shape: "call" | "stream";
      effect: "read" | "write";
      transaction: boolean;
      trustedInput?: true;
    }
  >;
}

export interface ServiceModule<Env, P extends Record<string, AnyProcedure<Env>>>
  extends ModuleDefinition<Env, P> {
  readonly manifest: ModuleManifest;
}

export function defineModule<Env, P extends Record<string, AnyProcedure<Env>>>(
  definition: ModuleDefinition<Env, P>
): ServiceModule<Env, P> {
  const procedures: ModuleManifest["procedures"] = {};
  for (const [name, procedure] of Object.entries(definition.procedures)) {
    procedures[name] = {
      shape: procedure.shape,
      effect: procedure.effect,
      transaction: procedure.transaction === true,
      ...("trusted" in procedure.input && { trustedInput: true as const })
    };
  }
  return {
    ...definition,
    manifest: {
      name: definition.name,
      version: definition.version,
      hostApi: definition.hostApi,
      concurrency: definition.concurrency,
      needs: definition.needs,
      procedures
    }
  };
}
