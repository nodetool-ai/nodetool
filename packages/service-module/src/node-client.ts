/** The server's client of a module: a direct function call with typed values. */

import { runCall, type CallOptions } from "./run-call.js";
import type { AnyProcedure, Caller, Procedure, ServiceModule } from "./types.js";

export interface NodeClientOptions extends CallOptions {
  /**
   * The caller checked the input with the same schema, for example a tRPC
   * `.input`, so the client does not check it again (D6). The guest entry
   * always checks.
   */
  inputChecked?: boolean;
}

export interface ClientCallOptions {
  signal?: AbortSignal;
  callId?: string;
}

export interface ResultStream<Item, O> extends AsyncIterable<Item> {
  readonly result: Promise<O>;
}

type ClientFunction<P> =
  P extends Procedure<infer I, infer O, infer Item, infer _Env>
    ? P["shape"] extends "stream"
      ? (input: I, caller: Caller, options?: ClientCallOptions) => ResultStream<Item, O>
      : (input: I, caller: Caller, options?: ClientCallOptions) => Promise<O>
    : never;

export type NodeClient<P> = { [K in keyof P]: ClientFunction<P[K]> };

function stream<Item, O>(
  start: (emit: (item: Item) => void) => Promise<O>
): ResultStream<Item, O> {
  const queue: { item: Item }[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  const result = start((item) => {
    queue.push({ item });
    wake?.();
  }).finally(() => {
    done = true;
    wake?.();
  });
  // The iterator rethrows the failure. This keeps an unread result from being unhandled.
  result.catch(() => undefined);
  return {
    result,
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const entry = queue.shift();
        if (entry !== undefined) {
          yield entry.item;
          continue;
        }
        if (done) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = null;
      }
      await result;
    }
  };
}

/**
 * One function per procedure. A module with a `transaction` procedure needs
 * `options.transaction`, for example `withTransaction` of `@nodetool-ai/models`.
 */
export function createNodeClient<Env, P extends Record<string, AnyProcedure<Env>>>(
  module: ServiceModule<Env, P>,
  env: Env,
  options: NodeClientOptions = {}
): NodeClient<P> {
  const { inputChecked = false, ...callOptions } = options;
  const client: Record<string, unknown> = {};
  for (const [name, procedure] of Object.entries(module.procedures)) {
    if (procedure.transaction && !options.transaction) {
      throw new Error(
        `${module.name}.${name} runs in a transaction. Pass a transaction runner.`
      );
    }
    const call = (
      input: unknown,
      caller: Caller,
      emit: (item: unknown) => void,
      perCall: ClientCallOptions = {}
    ) =>
      runCall(
        `${module.name}.${name}`,
        procedure,
        input,
        {
          callId: perCall.callId ?? crypto.randomUUID(),
          caller,
          signal: perCall.signal ?? new AbortController().signal,
          emit
        },
        env,
        callOptions,
        inputChecked
      );
    client[name] =
      procedure.shape === "stream"
        ? (input: unknown, caller: Caller, perCall?: ClientCallOptions) =>
            stream((emit) => call(input, caller, emit, perCall))
        : (input: unknown, caller: Caller, perCall?: ClientCallOptions) =>
            call(input, caller, () => undefined, perCall);
  }
  // SAFETY: the loop adds one function of the mapped type per procedure.
  return client as NodeClient<P>;
}
