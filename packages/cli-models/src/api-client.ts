import { z } from "zod";
import { ollamaModelsOutput, unifiedModel } from "@nodetool-ai/protocol/api-schemas/models.js";
import { createRpcClient } from "@nodetool-ai/cli-common/rpc-client";

const modelsOutput = z.array(unifiedModel);
const recommendedOutput = z.array(unifiedModel.extend({
  modality: z.enum(["language", "image", "tts", "asr", "video", "music", "audio_to_audio"]).optional(),
  task: z.enum(["text_generation", "embedding", "text_to_image", "image_to_image", "text_to_video", "image_to_video", "video_to_video"]).optional(),
  supported_systems: z.array(z.enum(["darwin", "linux", "windows"])).optional()
}));

/** Input of `models.huggingfaceSearch`. */
export interface HuggingfaceSearchInput {
  query?: string;
  type?: string;
}

/** Input of `models.recommended`. */
export interface RecommendedInput {
  check_servers?: boolean;
}

type ModelRecord = z.infer<typeof unifiedModel>;
type OllamaRecord = z.infer<typeof ollamaModelsOutput>[number];
type RecommendedRecord = z.infer<typeof recommendedOutput>[number];

export interface ApiClient {
  models: {
    all: { query: () => Promise<ModelRecord[]> };
    ollama: { query: () => Promise<OllamaRecord[]> };
    huggingfaceSearch: {
      query: (input: HuggingfaceSearchInput) => Promise<ModelRecord[]>;
    };
    huggingfaceList: { query: () => Promise<ModelRecord[]> };
    recommended: {
      query: (input: RecommendedInput) => Promise<RecommendedRecord[]>;
    };
  };
}

/** Validate remote model records without importing the server application. */
export function createApiClient(apiUrl: string): ApiClient {
  const client = createRpcClient(apiUrl);
  const list =
    (path: string) =>
    async (): Promise<ModelRecord[]> =>
      modelsOutput.parse(await client.query(path));
  return {
    models: {
      all: { query: list("models.all") },
      ollama: {
        query: async (): Promise<OllamaRecord[]> =>
          ollamaModelsOutput.parse(await client.query("models.ollama"))
      },
      huggingfaceSearch: {
        query: async (input): Promise<ModelRecord[]> =>
          modelsOutput.parse(await client.query("models.huggingfaceSearch", input))
      },
      huggingfaceList: { query: list("models.huggingfaceList") },
      recommended: {
        query: async (input): Promise<RecommendedRecord[]> =>
          recommendedOutput.parse(await client.query("models.recommended", input))
      }
    }
  };
}
