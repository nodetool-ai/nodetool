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
  const { currentUpdatedAt, unknownFields } = data as Record<string, unknown>;
  const out: ModuleErrorData = {};
  if (typeof currentUpdatedAt === "string") out.currentUpdatedAt = currentUpdatedAt;
  if (Array.isArray(unknownFields) && unknownFields.every((f) => typeof f === "string")) {
    out.unknownFields = unknownFields;
  }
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

function check<T>(
  run: () => T,
  code: "Invalid" | "Internal",
  message: string
): T {
  try {
    return run();
  } catch (error) {
    const issues = issuesOf(error);
    const data = dataOf(error);
    throw new ServiceModuleError(
      {
        code,
        message,
        ...(issues !== undefined && { issues }),
        ...(data !== undefined && { data })
      },
      { cause: error }
    );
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
  },
  env: Env,
  options: CallOptions,
  inputChecked = false
): Promise<unknown> {
  const inputCheck = procedure.input;
  const parsed =
    inputChecked || "trusted" in inputCheck
      ? input
      : check(() => inputCheck.parse(input), "Invalid", `The input of ${name} is invalid`);
  if (call.signal.aborted) throw cancelled();
  const itemCheck = procedure.item;
  const ctx: CallContext<unknown> = {
    callId: call.callId,
    caller: call.caller,
    signal: call.signal,
    emit(item) {
      if (procedure.shape !== "stream") {
        throw new Error(`${name} is a call procedure and cannot emit items`);
      }
      if (call.signal.aborted) return;
      call.emit(
        itemCheck
          ? check(() => itemCheck.parse(item), "Internal", `An item of ${name} is invalid`)
          : item
      );
    },
    log: (level, message, fields) => options.log?.(level, message, fields),
    now: options.now ?? Date.now
  };
  const body = () => procedure.run(parsed, ctx, env);
  let result: unknown;
  if (procedure.transaction) {
    if (!options.transaction) {
      throw new Error(`${name} runs in a transaction, and the caller gave no runner`);
    }
    result = await options.transaction(body);
  } else {
    result = await body();
  }
  const output = procedure.output;
  if ("trusted" in output) return result;
  return check(() => output.parse(result), "Internal", `The output of ${name} is invalid`);
}
