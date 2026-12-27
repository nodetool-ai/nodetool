/** One procedure call, shared by the Node client and the guest entry. */

import {
  ServiceModuleError,
  type AnyProcedure,
  type CallContext,
  type Caller,
  type LogFields,
  type LogLevel,
  type ModuleErrorData,
  type ModuleIssue
} from "./types.js";

/** Runs `body` in one transaction: commit when it resolves, roll back when it throws. */
export type TransactionRunner = <T>(body: () => Promise<T>) => Promise<T>;

export type CallLogger = (
  level: LogLevel,
  message: string,
  fields: LogFields | undefined
) => void;

export interface CallOptions {
  transaction?: TransactionRunner;
  log?: CallLogger;
  now?: () => number;
}

function dataOf(error: unknown): ModuleErrorData | undefined {
  if (typeof error !== "object" || error === null || !("data" in error)) return undefined;
  const { data } = error;
  if (typeof data !== "object" || data === null) return undefined;
  const { currentUpdatedAt, unknownFields, stored, sent, refs, key } = data as Record<string, unknown>;
  const out: ModuleErrorData = {};
  if (typeof currentUpdatedAt === "string") out.currentUpdatedAt = currentUpdatedAt;
  if (Array.isArray(unknownFields) && unknownFields.every((f) => typeof f === "string")) {
    out.unknownFields = unknownFields;
  }
  if (typeof stored === "number") out.stored = stored;
  if (typeof sent === "number") out.sent = sent;
  if (Array.isArray(refs) && refs.every((r) => typeof r === "string")) out.refs = refs;
  if (typeof key === "string") out.key = key;
  return Object.keys(out).length > 0 ? out : undefined;
}

function issuesOf(error: unknown): ModuleIssue[] | undefined {
  if (typeof error !== "object" || error === null || !("issues" in error)) {
    return undefined;
  }
  const { issues } = error;
  if (!Array.isArray(issues)) return undefined;
  return issues.map((issue: { path?: PropertyKey[]; message?: string; code?: string }) => ({
    path: issue.path ?? [],
    message: issue.message ?? "Invalid value",
    ...(issue.code !== undefined && { code: issue.code })
  }));
}

function refusal(error: unknown, code: "Invalid" | "Internal", message: string): ServiceModuleError {
  const issues = issuesOf(error);
  const data = dataOf(error);
  return new ServiceModuleError(
    {
      code,
      message,
      ...(issues !== undefined && { issues }),
      ...(data !== undefined && { data })
    },
    { cause: error }
  );
}

function check<T>(
  run: () => T,
  code: "Invalid" | "Internal",
  message: string
): T {
  try {
    return run();
  } catch (error) {
    throw refusal(error, code, message);
  }
}

async function checkInput<T>(run: () => T | Promise<T>, message: string): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw refusal(error, "Invalid", message);
  }
}

export function cancelled(): ServiceModuleError {
  return new ServiceModuleError({ code: "Cancelled", message: "The call was cancelled" });
}

/**
 * Checks the input unless `inputChecked`, opens the transaction when
 * declared, runs, checks the output.
 */
export async function runCall<Env>(
  name: string,
  procedure: AnyProcedure<Env>,
  input: unknown,
  call: {
    callId: string;
    caller: Caller;
    signal: AbortSignal;
    emit: (item: unknown) => void;
    /** Takes the work after the reply. Absent: runCall runs it before it returns. */
    afterReply?: (work: () => Promise<void>) => void;
  },
  env: Env,
  options: CallOptions,
  inputChecked = false
): Promise<unknown> {
  if (call.signal.aborted) throw cancelled();
  const inputCheck = procedure.input;
  let parsed: unknown;
  if (inputChecked || "trusted" in inputCheck) {
    parsed = input;
  } else {
    try {
      parsed = await checkInput(() => inputCheck.parse(input), `The input of ${name} is invalid`);
    } catch (error) {
      if (call.signal.aborted) throw cancelled();
      throw error;
    }
  }
  if (call.signal.aborted) throw cancelled();
  const itemCheck = procedure.item;
  const later: (() => Promise<void>)[] = [];
  let closed = false;
  const ctx: CallContext<unknown> = {
    callId: call.callId,
    caller: call.caller,
    signal: call.signal,
    emit(item) {
      if (procedure.shape !== "stream") {
        throw new Error(`${name} is a call procedure and cannot emit items`);
      }
      if (closed || call.signal.aborted) return;
      call.emit(
        itemCheck
          ? check(() => itemCheck.parse(item), "Internal", `An item of ${name} is invalid`)
          : item
      );
    },
    log: (level, message, fields) => options.log?.(level, message, fields),
    now: options.now ?? Date.now,
    afterReply: call.afterReply ?? ((work) => later.push(work))
  };
  const body = async () => {
    if (call.signal.aborted) throw cancelled();
    try {
      const value = await procedure.run(parsed, ctx, env);
      if (call.signal.aborted) throw cancelled();
      return value;
    } finally {
      closed = true;
    }
  };
  let result: unknown;
  try {
    if (procedure.transaction) {
      if (!options.transaction) {
        throw new Error(`${name} runs in a transaction, and the caller gave no runner`);
      }
      result = await options.transaction(body);
    } else {
      result = await body();
    }
  } catch (error) {
    if (call.signal.aborted) {
      throw error instanceof ServiceModuleError && error.code === "Cancelled"
        ? error
        : cancelled();
    }
    throw error;
  } finally {
    closed = true;
    await runAfterReply(later, (message) => options.log?.("warn", message, undefined));
  }
  const output = procedure.output;
  if ("trusted" in output) return result;
  return check(() => output.parse(result), "Internal", `The output of ${name} is invalid`);
}

/** Runs each piece of work in order. A failure is logged, and the next runs. */
export async function runAfterReply(
  work: readonly (() => Promise<void>)[],
  warn: (message: string) => void
): Promise<void> {
  for (const run of work) {
    try {
      await run();
    } catch (error) {
      warn(`work after the reply failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
