import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { z } from "zod";
import { externalMcpAccessFor, type ExternalMcpAccess } from "../external-mcp-access.js";
import { recordGenerationReceiptAsync } from "../generation-receipt.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { fetchWithRetry, sleep } from "./http-transport.js";
import { sniffImageMime } from "./image-mime.js";
import { safeFetch } from "./safe-url.js";
import type {
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  Message,
  ProviderStreamItem,
  ReferenceToVideoInputs,
  ReferenceToVideoParams,
  TextToImageParams,
  TextToVideoParams,
  VideoModel
} from "./types.js";

const server = "kling_ai";
const tasks = {
  text_to_image: "text_to_image",
  image_to_image: "image_to_image",
  text_to_video: "text_to_video",
  image_to_video: "image_to_video",
  omni_ref_video: "reference_to_video",
  motion_control: "reference_to_video"
} as const;
type Tool = keyof typeof tasks;
type Params = TextToImageParams | ImageToImageParams | TextToVideoParams | ImageToVideoParams;
const spec = z.object({
  model: z.string().min(1),
  arguments: z
    .array(
      z.object({
        name: z.string(),
        required: z.boolean().optional(),
        default: z.string().optional(),
        allowedValues: z.array(z.string()).optional()
      })
    )
    .default([]),
  inputs: z.array(z.object({ name: z.string(), required: z.boolean().optional() })).default([])
});
type Spec = z.infer<typeof spec>;
const identity = z.object({
  availableModels: z.record(z.string(), z.object({ models: z.array(spec) }))
});
const object = z.record(z.string(), z.unknown());

// Kling spells GPT Image 2 differently for editing. Keep the wire ID on the spec.
function modelId(tool: Tool, id: string): string {
  if (tool === "motion_control") return "motion-" + id;
  return id === "gpt-image2" ? "gpt-image-2" : id;
}

function generationArgs(model: Spec, params: Params) {
  const values: Record<string, string | number | null | undefined> = {
    prompt: [params.prompt, params.negativePrompt && "Avoid: " + params.negativePrompt]
      .filter(Boolean)
      .join("\n"),
    aspect_ratio: "aspectRatio" in params ? params.aspectRatio : undefined,
    resolution: params.resolution,
    img_resolution: params.resolution,
    imageCount: 1,
    image_count: 1,
    duration: "durationSeconds" in params ? params.durationSeconds : undefined,
    motionDirection: "motion_direction"
  };
  return model.arguments.flatMap(({ name, required, default: fallback, allowedValues }) => {
    let value = values[name];
    if (value == null || value === "auto" || (value === "" && name !== "prompt")) {
      if (!required) return [];
      value = fallback ?? (name === "img_resolution" ? allowedValues?.[0] : undefined);
    }
    if (value == null) throw new Error("Kling requires " + name);
    if (allowedValues?.length) {
      const match = allowedValues.find((v) => v.toLowerCase() === String(value).toLowerCase());
      if (!match)
        throw new Error("Unsupported Kling " + name + ". Choose " + allowedValues.join(", "));
      value = match;
    }
    return [{ name, value: String(value) }];
  });
}

async function invoke(
  api: ExternalMcpAccess,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
) {
  signal?.throwIfAborted();
  const reply = await api.call(server, name, args, signal);
  if (reply.isError)
    throw new Error(
      "Kling MCP rejected " + name + ". Check the connected account and its credits."
    );
  const data = object.parse(reply.structured ?? JSON.parse(reply.text));
  if (data.error || data.success === false) throw new Error("Kling MCP failed at " + name);
  return object.parse(data.data ?? data);
}

async function upload(
  api: ExternalMcpAccess,
  bytes: Uint8Array,
  video: boolean,
  signal?: AbortSignal
) {
  const contentType = video ? "video/mp4" : sniffImageMime(bytes);
  if (!contentType || (!video && !["image/png", "image/jpeg"].includes(contentType)))
    throw new Error("Kling MCP needs a PNG or JPEG reference");
  if (video && Buffer.from(bytes.subarray(4, 8)).toString() !== "ftyp")
    throw new Error("Kling MCP needs an MP4 reference");
  const filename = "reference." + contentType.split("/")[1];
  const ticket = await invoke(
    api,
    "file_upload",
    { filename, contentType, size: bytes.length },
    signal
  );
  const body = new FormData();
  body.set("ticket", z.string().min(1).parse(ticket.ticket));
  body.set("file", new Blob([Uint8Array.from(bytes)], { type: contentType }), filename);
  const endpoint = z.string().parse(ticket.upload_url ?? ticket.uploadUrl);
  const result = await safeFetch(endpoint, { method: "POST", body, signal }, 0);
  if (!result.ok) throw new Error("Kling upload failed with HTTP " + result.status);
  const raw = object.parse(await result.json());
  const file = object.parse(raw.data ?? raw);
  return z
    .string()
    .regex(/^https:\/\//)
    .parse(file.url ?? file.file_url ?? file.fileUrl);
}

// Only inspect result containers. Input media and cover URLs are not outputs.
export function klingResult(data: unknown, video: boolean): string | undefined {
  if (Array.isArray(data)) {
    for (const item of data) {
      const url = klingResult(item, video);
      if (url) return url;
    }
    return;
  }
  const parsed = object.safeParse(data);
  if (!parsed.success) return;
  const row = parsed.data;
  const status = String(row.status ?? row.taskStatus ?? row.task_status ?? "").toLowerCase();
  if (["failed", "failure", "error", "canceled", "cancelled", "rejected"].includes(status))
    throw new Error("Kling generation " + status);
  if (["submitted", "running", "processing", "queued", "pending"].includes(status)) return;
  const url =
    row.url ?? (video ? (row.videoUrl ?? row.video_url) : (row.imageUrl ?? row.image_url));
  if (typeof url === "string" && url.startsWith("https://") && !(video && row.type === "image"))
    return url;
  for (const field of [
    "tasks",
    "task",
    "results",
    "result",
    "outputs",
    "output",
    "resources",
    "resource",
    "works",
    "task_result",
    video ? "videos" : "images",
    video ? "video" : "image"
  ]) {
    if (row[field] == null) continue;
    const found = klingResult(row[field], video);
    if (found) return found;
  }
  return undefined;
}

export class KlingMcpProvider extends BaseProvider {
  private readonly userId: string | undefined;
  private discovery?: Promise<z.infer<typeof identity>>;

  constructor(options: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.KLING_MCP);
    this.userId =
      typeof options._userId === "string" && options._userId.length > 0
        ? options._userId
        : undefined;
  }

  private access(): ExternalMcpAccess {
    const api = this.userId ? externalMcpAccessFor({ userId: this.userId }) : null;
    if (!api) throw new Error("Kling MCP requires a connected NodeTool session");
    return api;
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [...new Set(Object.values(tasks))];
  }
  async generateMessage(_args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<Message> {
    throw new Error("Kling MCP does not support chat");
  }
  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error("Kling MCP does not support chat");
  }

  private async models() {
    const api = this.access();
    if (!(await api.servers()).some((s) => s.id === server))
      throw new Error("Enable kling_ai in external MCP servers");
    this.discovery ??= invoke(api, "who_am_i", {})
      .then((x) => identity.parse(x))
      .catch((error: unknown) => {
        this.discovery = undefined;
        throw error;
      });
    return (await this.discovery).availableModels;
  }

  private async list(video: boolean) {
    const available = await this.models();
    const rows = new Map<string, VideoModel>();
    for (const tool of Object.keys(tasks) as Tool[]) {
      const task = tasks[tool];
      if (task.endsWith("video") !== video) continue;
      for (const entry of available[tool]?.models ?? []) {
        const id = modelId(tool, entry.model);
        const values = (key: string) => entry.arguments.find((a) => a.name === key)?.allowedValues;
        const row: VideoModel = rows.get(id) ?? {
          id,
          name: "Kling MCP · " + id,
          provider: PROVIDER_IDS.KLING_MCP,
          supportedTasks: [],
          resolutions: values(video ? "resolution" : "img_resolution"),
          aspectRatios: values("aspect_ratio")
        };
        if (video)
          row.durations ??= values("duration")
            ?.map(Number)
            .filter((n) => n > 0);
        if (tool === "image_to_video")
          row.endFrame = entry.inputs.some((i) => i.name === "tail_image") ? "optional" : "none";
        if (tool === "motion_control") row.inputs = { image: 1, video: 1, audio: 0 };
        row.supportedTasks?.push(task);
        rows.set(id, row);
      }
    }
    return [...rows.values()];
  }
  override getAvailableImageModels(): Promise<ImageModel[]> {
    return this.list(false);
  }
  override getAvailableVideoModels(): Promise<VideoModel[]> {
    return this.list(true);
  }

  private async generate(
    tool: Tool,
    p: Params,
    images: Uint8Array[] = [],
    videos: Uint8Array[] = []
  ) {
    const api = this.access();
    const entry = (await this.models())[tool]?.models.find(
      (m) => modelId(tool, m.model) === p.model.id
    );
    if (!entry) throw new Error("Kling MCP does not offer this model for " + tool);
    if (!p.prompt?.trim() && tool !== "image_to_video") throw new Error("Kling requires a prompt");
    const args = generationArgs(entry, p);
    const slots = entry.inputs;
    const refs = [
      ...images.map((bytes, i) => ({
        bytes,
        video: false,
        slot: slots.filter((x) =>
          /^(image$|image_|first_image|tail_image|subject_image_)/.test(x.name)
        )[i]
      })),
      ...videos.map((bytes, i) => ({
        bytes,
        video: true,
        slot: slots.filter((x) => x.name.startsWith("video"))[i]
      }))
    ];
    if (
      refs.some((r) => !r.slot) ||
      slots.some((s) => s.required && !refs.some((r) => r.slot === s))
    )
      throw new Error("Unsupported Kling reference count");
    const inputs = [];
    for (const r of refs) {
      inputs.push({
        name: r.slot.name,
        inputType: "URL",
        url: await upload(api, r.bytes, r.video, p.signal)
      });
    }
    const payload: Record<string, unknown> = { model: entry.model, arguments: args };
    if (inputs.length > 0) {
      payload.inputs = inputs;
    }
    // Submit once. A retry here could spend the user's credits twice.
    const job = await invoke(api, tool, payload, p.signal);
    const generationId = z
      .string()
      .min(1)
      .parse(job.generation_id ?? job.generationId);
    await recordGenerationReceiptAsync({ provider_request_id: generationId });
    const deadline = Date.now() + 1000 * (("timeoutSeconds" in p && p.timeoutSeconds) || 1800);
    while (Date.now() < deadline) {
      const state = await invoke(api, "query_tasks", { generationId }, p.signal);
      const url = klingResult(state, tasks[tool].endsWith("video"));
      if (url) {
        // The result is already billed, so transient CDN failures retry the download.
        const result = await fetchWithRetry(url, { signal: p.signal }, {
          fetchImpl: async (input, init) => {
            const response = await safeFetch(String(input), init);
            if (!response.ok) return response;
            return new Response(await response.arrayBuffer(), {
              status: response.status,
              headers: response.headers
            });
          }
        });
        if (!result.ok) throw new Error("Kling download failed with HTTP " + result.status);
        return new Uint8Array(await result.arrayBuffer());
      }
      await sleep(5000, p.signal);
    }
    throw new Error("Kling timeout. Check task " + generationId + " before retrying.");
  }
  override textToImage(p: TextToImageParams) {
    return this.generate("text_to_image", p);
  }
  override imageToImage(images: Uint8Array[], p: ImageToImageParams) {
    return this.generate("image_to_image", p, images);
  }
  override textToVideo(p: TextToVideoParams) {
    return this.generate("text_to_video", p);
  }
  override imageToVideo(image: Uint8Array, p: ImageToVideoParams) {
    return this.generate("image_to_video", p, p.endImage?.length ? [image, p.endImage] : [image]);
  }
  override referenceToVideo(refs: ReferenceToVideoInputs, p: ReferenceToVideoParams) {
    if (refs.audios?.length) throw new Error("Audio references are not supported by this adapter");
    const motion = p.model.id.startsWith("motion-");
    if (motion && (refs.images.length !== 1 || refs.videos.length !== 1))
      throw new Error("Motion Control requires one image and one MP4");
    return this.generate(motion ? "motion_control" : "omni_ref_video", p, refs.images, refs.videos);
  }
}
