import { z } from "zod";
import {
  MODEL_SEARCH_KINDS,
  generateMediaDataSchema,
  type GenerateMediaRequest
} from "@nodetool-ai/protocol";
import { modelsListOutput } from "@nodetool-ai/protocol/api-schemas/models.js";
import type { GenerationPort, ModelsPort } from "@nodetool-ai/document-client/ports";
import type { Transport } from "./transport.js";

/** The app owns the socket, request correlation, cancellation RPC and reconnect. */
export interface GenerationConnection {
  rpcRequest(
    command: "generate_media",
    data: GenerateMediaRequest,
    timeoutMs: undefined,
    signal: AbortSignal
  ): Promise<object>;
  readonly estimate?: GenerationPort["estimate"];
}

const mediaResult = z.object({ asset_ids: z.array(z.string().min(1)) });
const modelKind = z.enum(MODEL_SEARCH_KINDS);

export function createGenerationPort(
  connection: GenerationConnection,
  lifetime: AbortSignal
): GenerationPort {
  const jobs = new Map<string, AbortController>();
  return {
    async estimate(request, signal) {
      const active = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
      active.throwIfAborted();
      const estimate = await connection.estimate?.(request, active);
      active.throwIfAborted();
      return estimate ?? null;
    },
    async start(request, signal) {
      const controller = new AbortController();
      const active = AbortSignal.any(
        signal
          ? [lifetime, controller.signal, signal]
          : [lifetime, controller.signal]
      );
      active.throwIfAborted();
      const { projectId, ...input } = request;
      const data = generateMediaDataSchema.parse({
        ...input,
        project_id: projectId
      });
      const id = crypto.randomUUID().replaceAll("-", "");
      const listeners = new Set<(value: number) => void>();
      // generate_media returns one reply. Only start and completion are observable.
      let progress: 0 | 1 | null = 0;
      const result = connection
        .rpcRequest("generate_media", data, undefined, active)
        .then((response) => {
          active.throwIfAborted();
          const { asset_ids } = mediaResult.parse(response);
          progress = 1;
          for (const listener of listeners) {
            listener(progress);
          }
          return asset_ids;
        })
        .finally(() => {
          if (progress === 0) {
            progress = null;
          }
          jobs.delete(id);
          listeners.clear();
        });
      jobs.set(id, controller);
      return {
        id,
        result,
        subscribe(listener) {
          if (!active.aborted && progress !== null) {
            if (progress === 0) {
              listeners.add(listener);
            }
            listener(progress);
          }
          return () => listeners.delete(listener);
        }
      };
    },
    async cancel(jobId) {
      jobs.get(jobId)?.abort();
    }
  };
}

export function createModelsPort(transport: Transport): ModelsPort {
  const choices = new Map<string, string>();
  return {
    async list(kind, signal) {
      const input = { kind: modelKind.parse(kind) };
      return transport.query(
        "models.availableForKind",
        input,
        modelsListOutput,
        signal
      );
    },
    defaultFor: (kind) => choices.get(kind),
    remember: (kind, model) => choices.set(kind, model)
  };
}
