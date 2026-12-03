/**
 * The run-time part of the compiled schema checks. The generated functions in
 * `src/schema-checks/` call these helpers. Nothing here imports zod: the server
 * and QuickJS guests can run the compiled checks without it.
 *
 * The issue objects, their key order and the messages follow zod 4 with its
 * English locale, so a compiled parse throws the same issue list as the zod
 * parse it replaces. `docs/schema-checks.md` describes the generator.
 */

/** An issue as a check pushes it, before `finalizeIssue`. */
export type RawIssue = {
  code: string;
  path?: PropertyKey[];
  message?: string;
  input?: unknown;
  /** The custom message function of the schema or check, if it has one. */
  inst?: ((issue: RawIssue) => unknown) | undefined;
  continue?: boolean;
  [key: string]: unknown;
};

/** An issue as a parse reports it. */
export interface SchemaIssue {
  code: string;
  path: PropertyKey[];
  message: string;
  [key: string]: unknown;
}

export function parsedType(data: unknown): string {
  const t = typeof data;
  if (t === "number") return Number.isNaN(data) ? "nan" : "number";
  if (t === "object") {
    if (data === null) return "null";
    if (Array.isArray(data)) return "array";
    const obj = data as { constructor?: { name: string } };
    if (Object.getPrototypeOf(obj) !== Object.prototype && "constructor" in obj && obj.constructor) {
      return obj.constructor.name;
    }
  }
  return t;
}

function stringifyPrimitive(value: unknown): string {
  if (typeof value === "bigint") return `${value.toString()}n`;
  if (typeof value === "string") return `"${value}"`;
  return `${String(value)}`;
}

function joinValues(values: readonly unknown[], separator: string): string {
  return values.map((value) => stringifyPrimitive(value)).join(separator);
}

const SIZABLE: Record<string, string> = {
  string: "characters",
  file: "bytes",
  array: "items",
  set: "items",
  map: "entries"
};

/** The message the zod English locale gives an issue without its own message. */
function localeMessage(issue: RawIssue): string {
  switch (issue.code) {
    case "invalid_type": {
      const expected = issue.expected === "nan" ? "NaN" : String(issue.expected);
      const receivedType = parsedType(issue.input);
      const received = receivedType === "nan" ? "NaN" : receivedType;
      return `Invalid input: expected ${expected}, received ${received}`;
    }
    case "invalid_value": {
      const values = Array.isArray(issue.values) ? issue.values : [];
      if (values.length === 1) return `Invalid input: expected ${stringifyPrimitive(values[0])}`;
      return `Invalid option: expected one of ${joinValues(values, "|")}`;
    }
    case "too_big": {
      const adj = issue.inclusive ? "<=" : "<";
      const origin = typeof issue.origin === "string" ? issue.origin : undefined;
      const unit = origin === undefined ? undefined : SIZABLE[origin];
      const maximum = String(issue.maximum);
      if (unit) return `Too big: expected ${origin ?? "value"} to have ${adj}${maximum} ${unit}`;
      return `Too big: expected ${origin ?? "value"} to be ${adj}${maximum}`;
    }
    case "too_small": {
      const adj = issue.inclusive ? ">=" : ">";
      const origin = typeof issue.origin === "string" ? issue.origin : undefined;
      const unit = origin === undefined ? undefined : SIZABLE[origin];
      const minimum = String(issue.minimum);
      if (unit) return `Too small: expected ${origin} to have ${adj}${minimum} ${unit}`;
      return `Too small: expected ${origin} to be ${adj}${minimum}`;
    }
    case "invalid_format":
      if (issue.format === "regex") return `Invalid string: must match pattern ${String(issue.pattern)}`;
      return `Invalid ${String(issue.format)}`;
    case "unrecognized_keys": {
      const keys = Array.isArray(issue.keys) ? issue.keys : [];
      return `Unrecognized key${keys.length > 1 ? "s" : ""}: ${joinValues(keys, ", ")}`;
    }
    case "invalid_key":
      return `Invalid key in ${String(issue.origin)}`;
    case "invalid_union": {
      const options = issue.options;
      if (Array.isArray(options) && options.length > 0) {
        return `Invalid discriminator value. Expected ${options.map((o) => `'${String(o)}'`).join(" | ")}`;
      }
      return "Invalid input";
    }
    case "invalid_element":
      return `Invalid value in ${String(issue.origin)}`;
    default:
      return "Invalid input";
  }
}

function unwrapMessage(message: unknown): string | undefined {
  if (typeof message === "string") return message;
  if (message && typeof message === "object" && "message" in message) {
    const inner = (message as { message?: unknown }).message;
    return typeof inner === "string" ? inner : undefined;
  }
  return undefined;
}

/** zod's `finalizeIssue` without a context error map, and without the input. */
export function finalizeIssue(issue: RawIssue): SchemaIssue {
  const message = issue.message
    ? issue.message
    : (unwrapMessage(issue.inst?.(issue)) ?? localeMessage(issue));
  const { inst: _inst, continue: _continue, input: _input, ...rest } = issue;
  rest.path ??= [];
  rest.message = message;
  return rest as SchemaIssue;
}

/** True when an issue from `from` on stops the checks that have no `when`. */
export function aborted(issues: readonly RawIssue[], from: number): boolean {
  for (let i = from; i < issues.length; i++) {
    if (issues[i]?.continue !== true) return true;
  }
  return false;
}

/** True when an issue from `from` on was raised with `abort`. */
export function explicitlyAborted(issues: readonly RawIssue[], from: number): boolean {
  for (let i = from; i < issues.length; i++) {
    if (issues[i]?.continue === false) return true;
  }
  return false;
}

/** Put `key` in front of the path of every issue from `from` on. */
export function prefix(issues: RawIssue[], from: number, key: PropertyKey): void {
  for (let i = from; i < issues.length; i++) {
    const issue = issues[i];
    if (!issue) continue;
    issue.path = issue.path ? [key, ...issue.path] : [key];
  }
}

/** zod's `getLengthableOrigin`: the origin of a length issue. */
export function lengthOrigin(input: unknown): string {
  if (Array.isArray(input)) return "array";
  if (typeof input === "string") return "string";
  return "unknown";
}

export function isPlainObject(o: unknown): o is Record<string, unknown> {
  if (typeof o !== "object" || o === null || Array.isArray(o)) return false;
  const ctor = (o as { constructor?: unknown }).constructor;
  if (ctor === undefined) return true;
  if (typeof ctor !== "function") return true;
  const prot = (ctor as { prototype?: unknown }).prototype;
  if (typeof prot !== "object" || prot === null || Array.isArray(prot)) return false;
  return Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf");
}

type Merged = { valid: true; data: unknown } | { valid: false; mergeErrorPath: PropertyKey[] };

function mergeValues(a: unknown, b: unknown): Merged {
  if (a === b) return { valid: true, data: a };
  if (a instanceof Date && b instanceof Date && +a === +b) return { valid: true, data: a };
  if (isPlainObject(a) && isPlainObject(b)) {
    const bKeys = Object.keys(b);
    const sharedKeys = Object.keys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj: Record<string, unknown> = { ...a, ...b };
    for (const key of sharedKeys) {
      const shared = mergeValues(a[key], b[key]);
      if (!shared.valid) return { valid: false, mergeErrorPath: [key, ...shared.mergeErrorPath] };
      newObj[key] = shared.data;
    }
    return { valid: true, data: newObj };
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return { valid: false, mergeErrorPath: [] };
    const newArray: unknown[] = [];
    for (let index = 0; index < a.length; index++) {
      const shared = mergeValues(a[index], b[index]);
      if (!shared.valid) return { valid: false, mergeErrorPath: [index, ...shared.mergeErrorPath] };
      newArray.push(shared.data);
    }
    return { valid: true, data: newArray };
  }
  return { valid: false, mergeErrorPath: [] };
}

/**
 * zod's intersection result: the issues of both sides, an unrecognized key
 * only when both sides report it, then the merged value.
 */
export function intersect(
  issues: RawIssue[],
  left: unknown,
  leftIssues: RawIssue[],
  right: unknown,
  rightIssues: RawIssue[],
  input: unknown
): unknown {
  const from = issues.length;
  const unrecognized = new Map<PropertyKey, { l?: boolean; r?: boolean }>();
  let unrecognizedIssue: RawIssue | undefined;
  for (const issue of leftIssues) {
    if (issue.code === "unrecognized_keys" && Array.isArray(issue.keys)) {
      unrecognizedIssue ??= issue;
      for (const k of issue.keys as PropertyKey[]) {
        let entry = unrecognized.get(k);
        if (!entry) {
          entry = {};
          unrecognized.set(k, entry);
        }
        entry.l = true;
      }
    } else issues.push(issue);
  }
  for (const issue of rightIssues) {
    if (issue.code === "unrecognized_keys" && Array.isArray(issue.keys)) {
      for (const k of issue.keys as PropertyKey[]) {
        let entry = unrecognized.get(k);
        if (!entry) {
          entry = {};
          unrecognized.set(k, entry);
        }
        entry.r = true;
      }
    } else issues.push(issue);
  }
  const bothKeys = [...unrecognized].filter(([, f]) => f.l && f.r).map(([k]) => k);
  if (bothKeys.length && unrecognizedIssue) issues.push({ ...unrecognizedIssue, keys: bothKeys });
  if (aborted(issues, from)) return input;
  const merged = mergeValues(left, right);
  if (!merged.valid) {
    throw new Error(`Unmergable intersection. Error path: ${JSON.stringify(merged.mergeErrorPath)}`);
  }
  return merged.data;
}

/** The context a refinement rule receives: zod's `addIssue` and the value. */
export function refinementContext(
  issues: RawIssue[],
  value: unknown
): { value: unknown; addIssue(issue: string | Record<string, unknown>): void } {
  return {
    value,
    addIssue(issue) {
      if (typeof issue === "string") {
        issues.push({ message: issue, code: "custom", input: value, inst: undefined });
        return;
      }
      const next: RawIssue = {
        ...issue,
        code: typeof issue.code === "string" ? issue.code : "custom",
        input: issue.input !== undefined ? issue.input : value,
        inst: typeof issue.inst === "function" ? (issue.inst as RawIssue["inst"]) : undefined,
        continue: issue.fatal ? false : (typeof issue.continue === "boolean" ? issue.continue : true)
      };
      issues.push(next);
    }
  };
}

/** The error a failed compiled parse throws. Its message equals zod's. */
export class SchemaCheckError extends Error {
  readonly issues: SchemaIssue[];

  constructor(issues: SchemaIssue[]) {
    super(
      JSON.stringify(issues, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value), 2)
    );
    this.name = "SchemaCheckError";
    this.issues = issues;
  }

  /** The same shape as zod's `flatten()`. */
  flatten(): { formErrors: string[]; fieldErrors: Record<string, string[]> } {
    const fieldErrors: Record<string, string[]> = {};
    const formErrors: string[] = [];
    for (const issue of this.issues) {
      if (issue.path.length > 0) {
        const key = String(issue.path[0]);
        if (!Object.hasOwn(fieldErrors, key)) {
          Object.defineProperty(fieldErrors, key, {
            value: [] as string[],
            enumerable: true,
            writable: true,
            configurable: true
          });
        }
        fieldErrors[key]?.push(issue.message);
      } else formErrors.push(issue.message);
    }
    return { formErrors, fieldErrors };
  }
}

export function isSchemaCheckError(error: unknown): error is SchemaCheckError {
  return error instanceof SchemaCheckError;
}

export type SafeParseResult<Out> =
  | { success: true; data: Out; error?: undefined }
  | { success: false; data?: undefined; error: SchemaCheckError };

/**
 * The parse surface of a compiled schema: what the callers of the zod schema
 * use, and the Standard Schema interface that tRPC reads for `.input` and
 * `.output`.
 */
export interface SchemaCheck<In, Out> {
  parse(value: unknown): Out;
  safeParse(value: unknown): SafeParseResult<Out>;
  parseAsync(value: unknown): Promise<Out>;
  safeParseAsync(value: unknown): Promise<SafeParseResult<Out>>;
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: "nodetool";
    validate(value: unknown): { value: Out; issues?: undefined } | { issues: SchemaIssue[] };
    readonly types?: { readonly input: In; readonly output: Out };
  };
}

/** Wrap a generated check function in the parse surface. */
export function schemaCheck<In, Out>(run: (value: unknown, issues: RawIssue[]) => unknown): SchemaCheck<In, Out> {
  const safeParse = (value: unknown): SafeParseResult<Out> => {
    const issues: RawIssue[] = [];
    const data = run(value, issues);
    if (issues.length === 0) return { success: true, data: data as Out };
    return { success: false, error: new SchemaCheckError(issues.map(finalizeIssue)) };
  };
  const parse = (value: unknown): Out => {
    const result = safeParse(value);
    if (!result.success) throw result.error;
    return result.data;
  };
  return {
    parse,
    safeParse,
    parseAsync: async (value) => parse(value),
    safeParseAsync: async (value) => safeParse(value),
    "~standard": {
      version: 1,
      vendor: "nodetool",
      validate(value) {
        const result = safeParse(value);
        return result.success ? { value: result.data } : { issues: result.error.issues };
      }
    }
  };
}
