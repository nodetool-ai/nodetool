import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import {
  encodeBase64,
  fetchExternalMedia,
  loadMediaRefBytes,
  type MediaRefValue,
  sniffImageMime,
  sniffVideoMimeOrNull
} from "@nodetool-ai/runtime/media-ref";
import { PixelDojo } from "./pixeldojo-client.js";

const ratios = ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3"];

async function source(api: PixelDojo, context: ProcessingContext, ref: MediaRefValue, video = false) {
  if (!ref) throw new Error("Connect a media asset");
  const bytes = await loadMediaRefBytes(ref, context, { allowLocalFile: false });
  if (!bytes) throw new Error("Connect a media asset");
  const mime = video ? sniffVideoMimeOrNull(bytes) : sniffImageMime(bytes);
  if (!mime || !["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime"].includes(mime)) {
    throw new Error("Use PNG, JPEG, WebP, MP4 or MOV");
  }
  if (bytes.byteLength > (video ? 200 : 50) * 1024 ** 2)
    throw new Error("PixelDojo input exceeds the upload limit");
  const ext = mime === "video/quicktime" ? "mov" : mime.split("/")[1];
  return api.upload(new File([new Uint8Array(bytes)], "source." + ext, { type: mime }));
}

async function generate(
  context: ProcessingContext,
  api: PixelDojo,
  model: string,
  args: Record<string, unknown>
) {
  const url = await api.run(model, args, { checkCancelled: () => context.signal.throwIfAborted() });
  const response = await fetchExternalMedia(url, { signal: context.signal });
  if (!response.ok) throw new Error("PixelDojo media download failed");
  const data = new Uint8Array(await response.arrayBuffer());
  const type = model.startsWith("p-image") ? "image" : "video";
  if (!(type === "image" ? sniffImageMime(data) : sniffVideoMimeOrNull(data))) {
    throw new Error("Unexpected PixelDojo media format");
  }
  return { output: { type, data: encodeBase64(data) } };
}

abstract class MediaNode extends BaseNode {
  static readonly requiredSettings = ["PIXELDOJO_API_KEY"];
  static readonly autoSaveAsset = true;
  static readonly effect = "external" as const;

  @prop({ type: "str", default: "", title: "Prompt" })
  declare prompt: string;

  async client(context: ProcessingContext) {
    context.signal.throwIfAborted();
    return new PixelDojo(await context.getSecretRequired("PIXELDOJO_API_KEY"));
  }
}

export class PixelDojoImageNode extends MediaNode {
  static readonly nodeType = "pixeldojo.image.Generate";
  static readonly title = "PixelDojo Image";
  static readonly description = "Generate an image or upload a reference to edit it. Uses credits.";
  static readonly metadataOutputTypes = { output: "image" };
  static readonly inlineFields = ["prompt", "aspect_ratio"];
  static readonly inputFields = ["image"];

  @prop({ type: "image", default: null, required: false, title: "Optional reference" })
  declare image?: MediaRefValue | null;

  @prop({ type: "str", default: "1:1", values: ratios })
  declare aspect_ratio: string;

  async process(context: ProcessingContext): ReturnType<typeof generate> {
    if (!this.prompt?.trim()) throw new Error("Enter an image prompt");
    const api = await this.client(context);
    const images =
      this.image?.uri || this.image?.data || this.image?.asset_id
        ? [await source(api, context, this.image)]
        : undefined;
    return generate(context, api, images ? "p-image-edit" : "p-image", {
      prompt: this.prompt,
      aspect_ratio: this.aspect_ratio,
      images
    });
  }
}

export class PixelDojoVideoNode extends MediaNode {
  static readonly nodeType = "pixeldojo.video.Generate";
  static readonly title = "PixelDojo Video";
  static readonly description = "Generate video from text or upload a starting frame. Uses credits.";
  static readonly metadataOutputTypes = { output: "video" };
  static readonly inlineFields = ["prompt", "aspect_ratio", "duration"];
  static readonly inputFields = ["image"];

  @prop({ type: "image", default: null, required: false, title: "Optional first frame" })
  declare image?: MediaRefValue | null;

  @prop({ type: "str", default: "16:9", values: ratios })
  declare aspect_ratio: string;

  @prop({ type: "int", default: 5, min: 1, max: 20, title: "Seconds" })
  declare duration: number;

  async process(context: ProcessingContext): ReturnType<typeof generate> {
    if (!this.prompt?.trim()) throw new Error("Enter a video prompt");
    const api = await this.client(context);
    const image =
      this.image?.uri || this.image?.data || this.image?.asset_id
        ? await source(api, context, this.image)
        : undefined;
    return generate(context, api, "p-video", {
      prompt: this.prompt,
      image,
      duration: this.duration,
      aspect_ratio: this.aspect_ratio
    });
  }
}

export class PixelDojoClipNode extends MediaNode {
  static readonly nodeType = "pixeldojo.video.Edit";
  static readonly title = "PixelDojo Clip";
  static readonly description = "Upload a clip to edit, extend or upscale it. Uses credits.";
  static readonly metadataOutputTypes = { output: "video" };
  static readonly inlineFields = ["prompt", "action", "seconds"];
  static readonly inputFields = ["video"];

  @prop({ type: "video", required: true, title: "Source clip" })
  declare video: MediaRefValue;

  @prop({ type: "str", default: "edit", values: ["edit", "extend", "1080p", "4k"] })
  declare action: string;

  @prop({ type: "int", default: 5, min: 2, max: 10, title: "Extension seconds" })
  declare seconds: number;

  async process(context: ProcessingContext): ReturnType<typeof generate> {
    const api = await this.client(context);
    if (!["edit", "extend", "1080p", "4k"].includes(this.action)) throw new Error("Choose a clip action");
    if (["edit", "extend"].includes(this.action) && !this.prompt?.trim()) throw new Error("Enter a prompt");
    const video = await source(api, context, this.video, true);
    if (this.action === "edit") return generate(context, api, "p-video-edit", { video, prompt: this.prompt });
    if (this.action === "extend")
      return generate(context, api, "grok-video-extend", {
        video_url: video,
        prompt: this.prompt,
        extension_duration: this.seconds
      });
    return generate(context, api, "p-video-upscale", { video, target: this.action });
  }
}

export const PIXELDOJO_NODES = [PixelDojoImageNode, PixelDojoVideoNode, PixelDojoClipNode] as const;
