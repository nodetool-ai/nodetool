/**
 * ImagineArt Provider — exposes ImagineArt image and video generation
 * through the standard {@link BaseProvider} interface so its models work
 * from NodeTool's generic image and video generation nodes, and surfaces
 * the `IMAGINE_API_KEY` secret in Settings → API Keys.
 *
 *   - textToImage → POST /v1/image/generate (`imagineart-2.0`)
 *   - textToVideo → POST /v1/video/generate (`happy-wan`)
 *
 * Wire spec (https://docs.imagine.art/api/generations):
 *  - Auth: `Authorization: Bearer <api_key>`.
 *  - Submit returns 202 with a generation id in `data.id`; poll
 *    `GET /v1/generations/{id}/status` until `data.status` is
 *    `completed` or `failed`.
 *  - Completed image results carry signed, temporary URLs in
 *    `data.images`; video results in `data.videos`. The bytes are
 *    downloaded right away through the shared result downloader.
 *  - The request body is `{ model, input }`, and `input` may only carry
 *    the fields the model lists; unknown fields are rejected.
 */

import { createLogger } from "@nodetool-ai/config";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import {
  BaseProvider,
  type ProviderCapability
} from "./base-provider.js";
import { recordGenerationReceiptAsync } from "../generation-receipt.js";
import { downloadResultMedia } from "./result-download.js";
import type {
  ImageModel,
  Message,
  ProviderStreamItem,
  TextToImageParams,
  TextToVideoParams,
  VideoModel
} from "./types.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.imagineart");

const IMAGINEART_API_BASE = "https://api.imagine.art/v1";

const IMAGE_MODEL = "imagineart-2.0";
const VIDEO_MODEL = "happy-wan";

const IMAGE_ASPECT_RATIOS = [
  "1:1",
  "9:16",
  "16:9",
  "4:3",
  "3:4",
  "2:3",
  "3:2",
  "21:9",
  "4:5",
  "5:4"
];

const VIDEO_ASPECT_RATIOS = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"];
const VIDEO_RESOLUTIONS = ["480P", "720P", "1080P"];

const POLL_INTERVAL_MS = 3000;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

interface ImagineArtGeneration {
  id?: string;
  status?: string;
  images?: Array<{ url?: string }>;
  videos?: Array<{ url?: string }>;
}

interface ImagineArtEnvelope {
  data?: ImagineArtGeneration;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class ImagineArtProvider extends BaseProvider {
  private readonly apiKey: string;

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_image", "text_to_video"];
  }

  static override requiredSecrets(): string[] {
    return ["IMAGINE_API_KEY"];
  }

  constructor(secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.IMAGINEART);
    this.apiKey = (secrets["IMAGINE_API_KEY"] as string) ?? "";
  }

  override getContainerEnv(): Record<string, string> {
    return { IMAGINE_API_KEY: this.apiKey };
  }

  private requireApiKey(): string {
    if (!this.apiKey || !this.apiKey.trim()) {
      throw new Error("IMAGINE_API_KEY is not configured");
    }
    return this.apiKey;
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("imagineart does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error("imagineart does not support chat generation");
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    if (!this.apiKey) return [];
    return [
      {
        id: IMAGE_MODEL,
        name: "ImagineArt 2.0",
        provider: PROVIDER_IDS.IMAGINEART,
        supportedTasks: ["text_to_image"],
        aspectRatios: IMAGE_ASPECT_RATIOS
      }
    ];
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    if (!this.apiKey) return [];
    return [
      {
        id: VIDEO_MODEL,
        name: "Happy Wan",
        provider: PROVIDER_IDS.IMAGINEART,
        supportedTasks: ["text_to_video"],
        aspectRatios: VIDEO_ASPECT_RATIOS,
        resolutions: VIDEO_RESOLUTIONS
      }
    ];
  }

  private async request(
    path: string,
    init: { method: "GET" | "POST"; body?: Record<string, unknown> },
    signal?: AbortSignal
  ): Promise<ImagineArtGeneration> {
    const requestInit: RequestInit = {
      method: init.method,
      headers: {
        Authorization: `Bearer ${this.requireApiKey()}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      }
    };
    if (init.body) requestInit.body = JSON.stringify(init.body);
    if (signal) requestInit.signal = signal;
    const response = await fetch(`${IMAGINEART_API_BASE}${path}`, requestInit);
    if (!response.ok) {
      throw new Error(
        `ImagineArt API error (${response.status}): ${await response.text()}`
      );
    }
    const envelope = (await response.json()) as ImagineArtEnvelope;
    if (!envelope.data) {
      throw new Error(
        `ImagineArt returned no generation: ${JSON.stringify(envelope)}`
      );
    }
    return envelope.data;
  }

  /**
   * Submit one generation and poll until it completes, then download the
   * first output. `kind` selects the submit endpoint and which output
   * list the completed generation carries.
   */
  private async generate(
    kind: "image" | "video",
    model: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs: number = DEFAULT_TIMEOUT_MS
  ): Promise<Uint8Array> {
    const submitted = await this.request(
      `/${kind}/generate`,
      { method: "POST", body: { model, input } },
      signal
    );
    if (!submitted.id) {
      throw new Error(
        `ImagineArt submit returned no generation id: ${JSON.stringify(submitted)}`
      );
    }
    await recordGenerationReceiptAsync({
      provider_request_id: submitted.id
    });
    // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log, not asserted.
    log.debug("ImagineArt generation submitted", { model, kind });

    const deadline = Date.now() + timeoutMs;
    while (true) {
      const generation = await this.request(
        `/generations/${encodeURIComponent(submitted.id)}/status`,
        { method: "GET" },
        signal
      );
      if (generation.status === "completed") {
        const outputs = kind === "image" ? generation.images : generation.videos;
        const url = outputs?.[0]?.url;
        if (!url) {
          throw new Error(
            `ImagineArt ${model} completed without an output URL`
          );
        }
        return downloadResultMedia(url, { label: "ImagineArt", signal });
      }
      if (generation.status === "failed") {
        throw new Error(
          `ImagineArt generation failed: ${JSON.stringify(generation)}`
        );
      }
      if (Date.now() + POLL_INTERVAL_MS > deadline) {
        throw new Error(`ImagineArt generation timed out after ${timeoutMs}ms`);
      }
      await sleep(POLL_INTERVAL_MS, signal);
    }
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    const input: Record<string, unknown> = { prompt: params.prompt };
    if (params.aspectRatio && IMAGE_ASPECT_RATIOS.includes(params.aspectRatio)) {
      input.aspect_ratio = params.aspectRatio;
    }
    return this.generate("image", IMAGE_MODEL, input, params.signal);
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    const input: Record<string, unknown> = { prompt: params.prompt };
    if (params.aspectRatio && VIDEO_ASPECT_RATIOS.includes(params.aspectRatio)) {
      input.aspect_ratio = params.aspectRatio;
    }
    if (params.resolution && VIDEO_RESOLUTIONS.includes(params.resolution)) {
      input.resolution = params.resolution;
    }
    if (
      typeof params.durationSeconds === "number" &&
      Number.isFinite(params.durationSeconds)
    ) {
      input.duration = Math.min(
        45,
        Math.max(2, Math.round(params.durationSeconds))
      );
    }
    const timeoutMs = params.timeoutSeconds
      ? params.timeoutSeconds * 1000
      : DEFAULT_TIMEOUT_MS;
    return this.generate("video", VIDEO_MODEL, input, params.signal, timeoutMs);
  }
}
