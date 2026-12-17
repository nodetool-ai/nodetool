import { z } from "zod";
import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import { tagAsServer } from "@nodetool-ai/nodes-utils";
import {
  loadMediaRefBytes,
  type MediaRefValue,
  type ProcessingContext
} from "@nodetool-ai/runtime";

interface SdCppGeneratedImage {
  bytes: Uint8Array;
  mimeType: string;
}

interface SdCppGenerateImageParams {
  endpoint: string;
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  seed: number;
  count: number;
  sampler?: string;
  scheduler?: string;
  initImage?: Uint8Array;
  maskImage?: Uint8Array;
  referenceImages?: Uint8Array[];
  strength: number;
  parameters: Record<string, unknown>;
  timeoutSeconds: number;
  signal?: AbortSignal;
}

interface SdCppGenerateImageResult {
  jobId: string;
  outputFormat: "png" | "jpeg" | "webp";
  images: SdCppGeneratedImage[];
}

interface SdCppNodeProvider {
  generateImage(params: SdCppGenerateImageParams): Promise<SdCppGenerateImageResult>;
}

const imageResult = z.object({
  output_format: z.enum(["png", "jpeg", "webp"]),
  images: z.array(z.object({ b64_json: z.string().min(1) })).min(1)
});
const jobSchema = z.object({
  status: z.enum(["queued", "generating", "completed", "failed", "cancelled"]),
  result: imageResult.nullish(),
  error: z.object({ message: z.string() }).nullish()
});

function abortError(cause?: unknown): Error {
  const err = new Error("The operation was aborted", { cause });
  err.name = "AbortError";
  return err;
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(abortError(signal.reason));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError(signal.reason));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function fallbackRequest<T>(
  url: URL,
  signal: AbortSignal,
  schema: z.ZodType<T>,
  body?: Record<string, unknown>
): Promise<T> {
  const options: RequestInit = {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal
  };
  if (body) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(url, options);
  if (!response.ok) {
    throw new Error(
      `stable-diffusion.cpp HTTP ${response.status}: ${(await response.text()).slice(0, 1000)}`
    );
  }
  return schema.parse(await response.json());
}

/**
 * Direct HTTP fallback used only when a caller invokes `process()` without a
 * `ProcessingContext.getProvider` resolver (for example in unit tests that mock
 * global `fetch` directly). Production runs go through the
 * `stable_diffusion_cpp` provider.
 */
async function generateImageFallback(
  params: SdCppGenerateImageParams
): Promise<SdCppGenerateImageResult> {
  const endpoint = new URL(params.endpoint);
  endpoint.pathname = `${endpoint.pathname.replace(/\/$/, "")}/`;
  const timeoutSignal = AbortSignal.timeout(params.timeoutSeconds * 1000);
  const signal = params.signal
    ? AbortSignal.any([params.signal, timeoutSignal])
    : timeoutSignal;
  signal.throwIfAborted();

  const sampleParams: Record<string, unknown> = {
    sample_steps: params.steps,
    guidance: { txt_cfg: params.cfgScale }
  };
  if (params.sampler) {
    sampleParams.sample_method = params.sampler;
  }
  if (params.scheduler) {
    sampleParams.scheduler = params.scheduler;
  }

  const body: Record<string, unknown> = {
    prompt: params.prompt,
    negative_prompt: params.negativePrompt,
    width: params.width,
    height: params.height,
    seed: params.seed,
    batch_count: params.count,
    strength: params.strength,
    sample_params: sampleParams,
    output_format: "png",
    ...params.parameters
  };
  if (params.initImage) {
    body.init_image = Buffer.from(params.initImage).toString("base64");
  }
  if (params.maskImage) {
    body.mask_image = Buffer.from(params.maskImage).toString("base64");
  }
  if (params.referenceImages && params.referenceImages.length > 0) {
    body.ref_images = params.referenceImages.map((img) =>
      Buffer.from(img).toString("base64")
    );
  }

  let jobId: string | undefined;
  try {
    const submitted = await fallbackRequest(
      new URL("sdcpp/v1/img_gen", endpoint),
      signal,
      z.object({ id: z.string().min(1) }),
      body
    );
    jobId = submitted.id;
    const jobUrl = new URL(
      `sdcpp/v1/jobs/${encodeURIComponent(jobId)}`,
      endpoint
    );
    for (;;) {
      const job = await fallbackRequest(jobUrl, signal, jobSchema);
      if (job.status === "completed") {
        const result = imageResult.parse(job.result);
        const mimeType = `image/${result.output_format}`;
        return {
          jobId,
          outputFormat: result.output_format,
          images: result.images.map((image) => ({
            bytes: new Uint8Array(Buffer.from(image.b64_json, "base64")),
            mimeType
          }))
        };
      }
      if (job.status === "failed" || job.status === "cancelled") {
        throw new Error(
          job.error?.message ?? `stable-diffusion.cpp job ${job.status}`
        );
      }
      await sleepWithSignal(500, signal);
    }
  } catch (error) {
    if (signal.aborted && jobId) {
      try {
        await fallbackRequest(
          new URL(
            `sdcpp/v1/jobs/${encodeURIComponent(jobId)}/cancel`,
            endpoint
          ),
          AbortSignal.timeout(5000),
          jobSchema,
          {}
        );
      } catch (cancelError) {
        throw new AggregateError(
          [error, cancelError],
          "stable-diffusion.cpp generation stopped but job cancellation failed"
        );
      }
    }
    throw error;
  }
}

export class StableDiffusionCppGenerateNode extends BaseNode {
  static readonly nodeType = "lib.stable_diffusion_cpp.GenerateImage";
  static readonly title = "Generate Image (stable-diffusion.cpp)";
  static readonly description =
    "Generate images with a running stable-diffusion.cpp sd-server. Supports text-to-image, image-to-image, masks and reference images.\n    sdcpp, local, diffusion, gguf, image";
  static readonly autoSaveAsset = true;
  static readonly basicFields = ["endpoint", "prompt"];
  static readonly metadataOutputTypes = {
    output: "image",
    images: "list[image]"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [
    "prompt",
    "image",
    "mask",
    "reference_images"
  ];

  @prop({
    type: "str",
    default: "http://127.0.0.1:1234",
    title: "Server URL",
    description: "Address of sd-server. The model is loaded by the server."
  })
  declare endpoint: string;
  @prop({ type: "str", default: "", title: "Prompt", required: true })
  declare prompt: string;
  @prop({ type: "str", default: "", title: "Negative Prompt" })
  declare negative_prompt: string;
  @prop({ type: "int", default: 512, min: 64, title: "Width" })
  declare width: number;
  @prop({ type: "int", default: 512, min: 64, title: "Height" })
  declare height: number;
  @prop({ type: "int", default: 20, min: 1, title: "Steps" })
  declare steps: number;
  @prop({ type: "float", default: 7, min: 0, title: "CFG Scale" })
  declare cfg_scale: number;
  @prop({
    type: "int",
    default: -1,
    min: -1,
    title: "Seed",
    description: "Use -1 for a random seed."
  })
  declare seed: number;
  @prop({ type: "int", default: 1, min: 1, title: "Image Count" })
  declare count: number;
  @prop({
    type: "str",
    default: "",
    title: "Sampler",
    description: "Native sample_method name. Empty uses the server default."
  })
  declare sampler: string;
  @prop({
    type: "str",
    default: "",
    title: "Scheduler",
    description: "Native scheduler name. Empty uses the server default."
  })
  declare scheduler: string;
  @prop({ type: "image", default: null, title: "Input Image" })
  declare image: MediaRefValue | null;
  @prop({
    type: "image",
    default: null,
    title: "Mask",
    description: "Optional mask for image-to-image generation."
  })
  declare mask: MediaRefValue | null;
  @prop({ type: "list[image]", default: [], title: "Reference Images" })
  declare reference_images: MediaRefValue[];
  @prop({ type: "float", default: 0.75, min: 0, max: 1, title: "Strength" })
  declare strength: number;
  @prop({
    type: "dict[str, any]",
    default: {},
    title: "Advanced Parameters",
    description:
      "Native img_gen fields such as lora, hires and vae_tiling_params. These override generation controls, including sample_params. Connected media takes precedence."
  })
  declare parameters: Record<string, unknown>;
  @prop({
    type: "int",
    default: 600,
    min: 1,
    title: "Timeout",
    description:
      "Maximum seconds for submission and generation. Requests cancellation on timeout; sd-server can cancel queued jobs but cannot interrupt active generation."
  })
  declare timeout: number;

  async process(context?: ProcessingContext): Promise<Record<string, unknown>> {
    const endpoint = new URL(this.endpoint);
    if (
      !["http:", "https:"].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new Error(
        "Server URL must be HTTP or HTTPS without credentials, query or fragment"
      );
    }
    if (!this.prompt.trim()) {
      throw new Error("Prompt is required");
    }
    const timeoutSeconds = z.number().int().positive().parse(this.timeout);
    const steps = z.number().int().positive().parse(this.steps);
    const cfgScale = z.number().nonnegative().parse(this.cfg_scale);
    const width = z.number().int().min(64).parse(this.width);
    const height = z.number().int().min(64).parse(this.height);
    const seed = z.number().int().min(-1).parse(this.seed);
    const count = z.number().int().positive().parse(this.count);
    const strength = z.number().min(0).max(1).parse(this.strength);
    const parameters = z.record(z.string(), z.unknown()).parse(this.parameters);

    context?.signal?.throwIfAborted();

    const initImage = this.image
      ? await mediaBytes(this.image, context)
      : undefined;
    const maskImage = this.mask
      ? await mediaBytes(this.mask, context)
      : undefined;
    const referenceImages =
      this.reference_images.length > 0
        ? await Promise.all(
            this.reference_images.map((media) => mediaBytes(media, context))
          )
        : undefined;

    const params: SdCppGenerateImageParams = {
      endpoint: this.endpoint,
      prompt: this.prompt,
      negativePrompt: this.negative_prompt,
      width,
      height,
      steps,
      cfgScale,
      seed,
      count,
      sampler: this.sampler.trim() || undefined,
      scheduler: this.scheduler.trim() || undefined,
      initImage,
      maskImage,
      referenceImages,
      strength,
      parameters,
      timeoutSeconds,
      signal: context?.signal
    };

    let result: SdCppGenerateImageResult;
    if (context && typeof context.getProvider === "function") {
      const provider = (await context.getProvider(
        "stable_diffusion_cpp"
      )) as Partial<SdCppNodeProvider>;
      if (typeof provider.generateImage !== "function") {
        throw new Error(
          "The configured stable_diffusion_cpp provider does not support generateImage."
        );
      }
      result = await provider.generateImage(params);
    } else {
      result = await generateImageFallback(params);
    }

    const images = result.images.map((img) => ({
      type: "image",
      uri: "",
      data: Buffer.from(img.bytes).toString("base64"),
      mimeType: img.mimeType
    }));
    return { output: images[0], images };
  }
}

export const STABLE_DIFFUSION_CPP_NODES = tagAsServer([
  StableDiffusionCppGenerateNode
]);

async function mediaBytes(
  media: MediaRefValue,
  context?: ProcessingContext
): Promise<Uint8Array> {
  const bytes = await loadMediaRefBytes(media, context);
  if (!bytes?.length) {
    throw new Error("Could not load stable-diffusion.cpp input image");
  }
  return bytes;
}
