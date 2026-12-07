/**
 * The commands the sidecar answers on `/ws`: `set_mode` and the tier 1
 * generation commands (sidecar.md section 2). Each body is the shared
 * handler of `@nodetool-ai/generation-services`, called the way
 * `packages/websocket/src/session/commands.ts` calls it, with the daemon
 * store in place of the Drizzle one. Every other command answers that it
 * needs a NodeTool server.
 */
import {
  attachGeneration,
  cancelGenerationsByRequestIds,
  lookupGenerations,
  parseAttachGenerationData,
  parseGenerateMediaData,
  parseGenerateTextData,
  parseTranscribeAudioData,
  requestIdsOf,
  type DirectGenerationService
} from "@nodetool-ai/generation-services";
import type { RpcErrorPayload, WebSocketMode } from "@nodetool-ai/protocol";
import { isSdkV1RetryableError } from "@nodetool-ai/protocol/api-schemas/sdk-v1.js";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

/** The answer to a command the sidecar does not serve. */
export const NEEDS_SERVER_MESSAGE = "This needs a NodeTool server.";

/** The commands of tier 1, besides `set_mode`. */
export const TIER1_COMMANDS = [
  "generate_media",
  "lookup_generations",
  "cancel_generation",
  "attach_generation",
  "generate_text",
  "transcribe_audio"
] as const;

/** What the commands of one connection need from its host. */
export interface Tier1CommandDeps {
  store: ProcessingContextModelInterfaces;
  /** The daemon's owner: the one user of the sidecar. */
  userId: string;
  /** The direct generation handlers of this connection. */
  generations: DirectGenerationService;
  /** Provider and model a command that names neither falls back to. */
  defaults: { provider: string; model: string };
  send(message: Record<string, unknown>): Promise<void>;
  setMode(mode: WebSocketMode): void;
  logError(message: string, error: unknown): void;
}

interface CommandContext {
  command: string;
  data: Record<string, unknown>;
  requestId: string | undefined;
}

type CommandHandler = (ctx: CommandContext) => Promise<Record<string, unknown> | null>;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * The command surface of one connection. `generate_media` runs detached, so
 * a `cancel_generation` for it is read while it runs.
 */
export class Tier1Commands {
  /** `generate_media` calls still running on this connection, by request id. */
  private readonly mediaGenerations = new Map<string, AbortController>();
  /** Detached RPCs that have not answered yet. */
  private readonly detached = new Set<Promise<void>>();

  constructor(private readonly deps: Tier1CommandDeps) {}

  /** Resolves once every detached RPC of this connection has sent its reply. */
  async settled(): Promise<void> {
    while (this.detached.size > 0) {
      await Promise.allSettled([...this.detached]);
    }
  }

  /**
   * Answer one command. Returns the reply frame, or null when the handler
   * sent its own `rpc_response`.
   */
  async handle(
    command: string,
    data: Record<string, unknown>,
    requestId?: string
  ): Promise<Record<string, unknown> | null> {
    const handler = Object.hasOwn(this.handlers, command) ? this.handlers[command] : undefined;
    if (handler) return handler({ command, data, requestId });
    // An RPC client waits for the response of its request id.
    if (isNonEmptyString(requestId)) {
      const error: RpcErrorPayload = {
        code: "NOT_IMPLEMENTED",
        message: NEEDS_SERVER_MESSAGE,
        retryable: false,
        apiCode: null
      };
      await this.deps.send({ type: "rpc_response", request_id: requestId, command, error });
      return null;
    }
    return { error: NEEDS_SERVER_MESSAGE };
  }

  /** Send one `rpc_response` for `fn`, with the error mapping of the full server. */
  private async runRpc<TResult>(
    command: string,
    requestId: string | undefined,
    fn: () => Promise<TResult>
  ): Promise<Record<string, unknown> | null> {
    if (!isNonEmptyString(requestId)) {
      return { error: "request_id is required for RPC commands" };
    }
    try {
      const result = await fn();
      await this.deps.send({ type: "rpc_response", request_id: requestId, command, result });
    } catch (err) {
      const failure = err as { code?: string; message?: string; cause?: { apiCode?: string } };
      const code = failure.cause?.apiCode ?? failure.code ?? "INTERNAL_ERROR";
      const message = failure.message ?? String(err);
      const error: RpcErrorPayload = {
        code,
        message,
        retryable: isSdkV1RetryableError(code, message),
        apiCode: failure.cause?.apiCode ?? null
      };
      await this.deps.send({ type: "rpc_response", request_id: requestId, command, error });
    }
    return null;
  }

  private readonly handlers: Record<string, CommandHandler> = {
    set_mode: async ({ data }) => {
      const mode = data.mode;
      if (mode !== "binary" && mode !== "text") {
        return { error: "mode must be binary or text" };
      }
      this.deps.setMode(mode);
      return { message: `Mode set to ${mode}` };
    },

    lookup_generations: async ({ command, data, requestId }) => {
      const { store, userId } = this.deps;
      return this.runRpc(command, requestId, () =>
        lookupGenerations(store, userId, requestIdsOf(data))
      );
    },

    /** The timeline records what became of a take of a clip (generation-destination.ts). */
    attach_generation: async ({ command, data, requestId }) => {
      const { store, userId } = this.deps;
      return this.runRpc(command, requestId, () =>
        attachGeneration(store, userId, parseAttachGenerationData(data))
      );
    },

    generate_text: async ({ command, data, requestId }) => {
      const request = parseGenerateTextData(data, this.deps.defaults);
      return this.runRpc(command, requestId, () =>
        this.deps.generations.runDirectTextGeneration(request)
      );
    },

    generate_media: async ({ command, data, requestId }) => {
      if (!isNonEmptyString(requestId)) {
        return { error: "request_id is required for RPC commands" };
      }
      const controller = new AbortController();
      this.mediaGenerations.set(requestId, controller);
      const task: Promise<void> = this.runRpc(command, requestId, async () =>
        this.deps.generations.runDirectMediaGeneration({
          ...parseGenerateMediaData(data, this.deps.defaults),
          requestId,
          signal: controller.signal
        })
      )
        .then(() => undefined)
        .catch((err: unknown) => {
          this.deps.logError("generate_media reply failed", err);
        })
        .finally(() => {
          if (this.mediaGenerations.get(requestId) === controller) {
            this.mediaGenerations.delete(requestId);
          }
          this.detached.delete(task);
        });
      this.detached.add(task);
      return null;
    },

    cancel_generation: async ({ command, data, requestId }) => {
      const { store, userId } = this.deps;
      const ids = requestIdsOf(data, { distinct: true });
      return this.runRpc(command, requestId, async () => {
        const aborted: string[] = [];
        for (const id of ids) {
          const controller = this.mediaGenerations.get(id);
          if (controller) {
            controller.abort(new Error("Generation cancelled"));
            this.mediaGenerations.delete(id);
            aborted.push(id);
          }
        }
        const generations = await cancelGenerationsByRequestIds(store, userId, ids);
        return { aborted, generations };
      });
    },

    transcribe_audio: async ({ command, data, requestId }) => {
      const request = parseTranscribeAudioData(data, this.deps.defaults);
      return this.runRpc(command, requestId, () =>
        this.deps.generations.runDirectTranscription(request)
      );
    }
  };
}
