/**
 * The thumbnail of a 3D model.
 *
 * The server has no renderer, so the first browser that shows a model draws it
 * here and stores the picture. Every later listing gets it as `thumb_url`,
 * like the thumbnail of an image.
 */
import { trpcClient } from "../../../trpc/client";
import type { Asset } from "../../../stores/ApiTypes";

/** A larger model costs too much to download for a picture of it. */
export const MODEL_PICTURE_MAX_BYTES = 50 * 1024 * 1024;

/** The model is drawn larger than the picture, so a small one can be cropped. */
const RENDER_PX = 1024;
const PICTURE_PX = 512;
/**
 * The part of the picture the model fits in. A tile crops the top and bottom
 * for its name bar, so the model keeps clear of them.
 */
const FIT_WIDTH = 0.8;
const FIT_HEIGHT = 0.6;
/** Alpha below this is an antialiased edge or nothing. */
const SOLID_ALPHA = 24;

export interface ModelExtent {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Mean brightness of the model, 0 to 1. */
  brightness: number;
}

/** Where the model is in a transparent frame. Null when nothing was drawn. */
export const modelExtent = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number
): ModelExtent | null => {
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  let sum = 0;
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (pixels[i + 3] < SOLID_ALPHA) {
        continue;
      }
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
      sum += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
      count++;
    }
  }
  if (count === 0) {
    return null;
  }
  return {
    x: left,
    y: top,
    width: right - left + 1,
    height: bottom - top + 1,
    brightness: sum / count / 255
  };
};

/** The studio ground: light behind a dark model, dark behind a light one. */
const paintGround = (
  context: CanvasRenderingContext2D,
  brightness: number
): void => {
  const light = brightness < 0.3;
  const ground = context.createRadialGradient(
    PICTURE_PX / 2,
    PICTURE_PX * 0.42,
    0,
    PICTURE_PX / 2,
    PICTURE_PX / 2,
    PICTURE_PX * 0.72
  );
  ground.addColorStop(0, light ? "hsl(218 22% 82%)" : "hsl(220 16% 40%)");
  ground.addColorStop(1, light ? "hsl(220 16% 56%)" : "hsl(224 22% 13%)");
  context.fillStyle = ground;
  context.fillRect(0, 0, PICTURE_PX, PICTURE_PX);
};

const context2d = (size: number): CanvasRenderingContext2D => {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    throw new Error("Canvas 2D is unavailable.");
  }
  return context;
};

/** Crop to the model, light it from above, and stand it on the ground. */
const compose = (frame: CanvasImageSource): string => {
  const source = context2d(RENDER_PX);
  source.drawImage(frame, 0, 0, RENDER_PX, RENDER_PX);
  const extent = modelExtent(
    source.getImageData(0, 0, RENDER_PX, RENDER_PX).data,
    RENDER_PX,
    RENDER_PX
  );
  if (!extent) {
    throw new Error("The model has nothing to draw.");
  }
  const picture = context2d(PICTURE_PX);
  paintGround(picture, extent.brightness);
  const scale = Math.min(
    (PICTURE_PX * FIT_WIDTH) / extent.width,
    (PICTURE_PX * FIT_HEIGHT) / extent.height
  );
  const width = extent.width * scale;
  const height = extent.height * scale;
  picture.shadowColor = "rgb(0 0 0 / 0.45)";
  picture.shadowBlur = PICTURE_PX * 0.05;
  picture.shadowOffsetY = PICTURE_PX * 0.025;
  picture.imageSmoothingQuality = "high";
  picture.drawImage(
    source.canvas,
    extent.x,
    extent.y,
    extent.width,
    extent.height,
    (PICTURE_PX - width) / 2,
    (PICTURE_PX - height) / 2,
    width,
    height
  );
  return picture.canvas.toDataURL("image/webp", 0.9);
};

const draw = async (assetId: string): Promise<string> => {
  const [
    { DEFAULT_MODEL3D_STYLE, IDENTITY_MODEL3D_CAMERA_CHANNELS, makeClip },
    { drawModel3DClipFrames }
  ] = await Promise.all([
    import("@nodetool-ai/timeline"),
    import("@nodetool-ai/timeline-editor/components/Tracks/model3dClipFrames")
  ]);
  const [picture] = await drawModel3DClipFrames(
    makeClip({
      mediaType: "model3d",
      status: "generated",
      currentAssetId: assetId,
      model3dStyle: DEFAULT_MODEL3D_STYLE
    }),
    [{ timeSec: 0, anim: IDENTITY_MODEL3D_CAMERA_CHANNELS }],
    { width: RENDER_PX, height: RENDER_PX },
    compose
  );
  return picture;
};

type DrawnAsset = Pick<Asset, "id" | "content_type" | "updated_at">;

/**
 * Keep the picture on the server, for the next listing. The tile already
 * shows it. A model stored under a generic content type has no thumbnail.
 */
const store = async (asset: DrawnAsset, picture: string): Promise<void> => {
  if (!asset.updated_at || !asset.content_type.startsWith("model/")) {
    return;
  }
  try {
    await trpcClient.assets.storeThumbnail.mutate({
      id: asset.id,
      updated_at: asset.updated_at,
      image: picture.slice(picture.indexOf(",") + 1)
    });
  } catch {
    // Not stored: the next session draws it again.
  }
};

let queue: Promise<unknown> = Promise.resolve();

/**
 * Draw a model, one at a time, and store the picture. A tile that scrolled
 * away before its turn gives the turn up.
 */
export const drawModelPicture = (
  asset: DrawnAsset,
  signal: AbortSignal
): Promise<string> => {
  const run = queue.then(async () => {
    signal.throwIfAborted();
    const picture = await draw(asset.id);
    void store(asset, picture);
    return picture;
  });
  queue = run.catch(() => undefined);
  return run;
};
