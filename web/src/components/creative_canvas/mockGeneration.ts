/**
 * Simulated generation for the canvas prototype. Produces visibly different
 * stills from the inputs with canvas filters and light overlays, so the
 * interaction can be tested without a provider or any cost.
 */

import { getMediaUrl, loadImage, putMediaWithUrl } from "./mediaStore";
import type { GenerationInput, ReferenceRole } from "./types";

interface Variant {
  caption: string;
  filter: string;
  /** Light overlay: gradient direction in degrees and rgba stops. */
  light?: { angle: number; from: string; to: string; mode: GlobalCompositeOperation };
}

const LIGHTING: Variant[] = [
  {
    caption: "Warm key from the left, deep shadow side",
    filter: "contrast(1.1) saturate(1.1)",
    light: { angle: 0, from: "rgba(255,170,90,0.55)", to: "rgba(10,10,30,0.55)", mode: "soft-light" }
  },
  {
    caption: "Cool backlight with a bright rim",
    filter: "brightness(0.85) saturate(0.9) hue-rotate(-12deg)",
    light: { angle: 270, from: "rgba(120,190,255,0.6)", to: "rgba(0,0,20,0.6)", mode: "overlay" }
  },
  {
    caption: "Hard overhead light, short shadows",
    filter: "contrast(1.25) brightness(1.05)",
    light: { angle: 90, from: "rgba(255,255,235,0.5)", to: "rgba(0,0,0,0.5)", mode: "soft-light" }
  },
  {
    caption: "Low key, one practical source in green",
    filter: "brightness(0.7) contrast(1.3)",
    light: { angle: 200, from: "rgba(90,255,160,0.45)", to: "rgba(0,0,0,0.7)", mode: "overlay" }
  }
];

const GRADES: Variant[] = [
  { caption: "Teal and orange grade", filter: "saturate(1.3) contrast(1.1) hue-rotate(-8deg)" },
  { caption: "Bleach bypass, muted", filter: "saturate(0.45) contrast(1.35) brightness(1.05)" },
  { caption: "Faded film, lifted blacks", filter: "sepia(0.35) contrast(0.85) brightness(1.1)" },
  { caption: "Night, desaturated blue", filter: "brightness(0.65) saturate(0.6) hue-rotate(190deg)" }
];

const TAKES: Variant[] = [
  { caption: "Closer to the reference", filter: "contrast(1.05) saturate(1.05)" },
  {
    caption: "Pushed further, more drama",
    filter: "contrast(1.3) saturate(1.25)",
    light: { angle: 45, from: "rgba(255,200,120,0.35)", to: "rgba(0,0,40,0.5)", mode: "soft-light" }
  },
  { caption: "Softer and quieter", filter: "contrast(0.9) brightness(1.08) saturate(0.85)" },
  { caption: "Graphic, high contrast", filter: "grayscale(0.6) contrast(1.5)" }
];

const variantsFor = (prompt: string): Variant[] => {
  const lower = prompt.toLowerCase();
  if (/light|lit|shadow|sun|lamp/.test(lower)) {
    return LIGHTING;
  }
  if (/colou?r|grade|palette|mood|tone/.test(lower)) {
    return GRADES;
  }
  return TAKES;
};

const MAX_EDGE = 768;

const drawLight = (
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  light: NonNullable<Variant["light"]>
): void => {
  const rad = (light.angle * Math.PI) / 180;
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.max(w, h) / 2;
  const gradient = ctx.createLinearGradient(
    cx - Math.cos(rad) * r,
    cy - Math.sin(rad) * r,
    cx + Math.cos(rad) * r,
    cy + Math.sin(rad) * r
  );
  gradient.addColorStop(0, light.from);
  gradient.addColorStop(1, light.to);
  ctx.globalCompositeOperation = light.mode;
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = "source-over";
};

const toBlob = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Encoding failed"))),
      "image/jpeg",
      0.88
    );
  });

const wrapText = (
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] => {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) {
    lines.push(line);
  }
  return lines.slice(0, 6);
};

export interface MockResult {
  mediaKey: string;
  width: number;
  height: number;
  caption: string;
}

export interface ResolvedInput extends GenerationInput {
  mediaKey?: string;
  text?: string;
}

const pickBase = (inputs: ResolvedInput[]): ResolvedInput | undefined => {
  const priority: ReferenceRole[] = ["subject", "composition", "reference", "style", "lighting"];
  for (const role of priority) {
    const found = inputs.find((input) => input.role === role && input.mediaKey);
    if (found) {
      return found;
    }
  }
  return inputs.find((input) => input.mediaKey);
};

/** Render one simulated result for `index` of a request. */
export const renderMockResult = async (
  prompt: string,
  inputs: ResolvedInput[],
  index: number,
  mediaKey: string
): Promise<MockResult> => {
  const variants = variantsFor(prompt);
  const variant = variants[index % variants.length];
  const base = pickBase(inputs);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D is unavailable");
  }

  if (base?.mediaKey) {
    const url = await getMediaUrl(base.mediaKey);
    if (!url) {
      throw new Error("A reference image is missing");
    }
    const img = await loadImage(url);
    const scale = Math.min(1, MAX_EDGE / Math.max(img.width, img.height));
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    ctx.filter = variant.filter;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    ctx.filter = "none";

    // Other image inputs contribute as a soft blend: style and lighting roles.
    const blends = inputs.filter((input) => input.mediaKey && input !== base);
    for (const blend of blends) {
      const blendUrl = await getMediaUrl(blend.mediaKey as string);
      if (!blendUrl) {
        continue;
      }
      const blendImg = await loadImage(blendUrl);
      ctx.globalAlpha = blend.role === "lighting" ? 0.45 : 0.3;
      ctx.globalCompositeOperation = blend.role === "lighting" ? "soft-light" : "overlay";
      ctx.drawImage(blendImg, 0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    }
  } else {
    canvas.width = 640;
    canvas.height = 640;
    const hue = (index * 67 + prompt.length * 13) % 360;
    const gradient = ctx.createLinearGradient(0, 0, 640, 640);
    gradient.addColorStop(0, `hsl(${hue} 45% 35%)`);
    gradient.addColorStop(1, `hsl(${(hue + 60) % 360} 50% 15%)`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 640, 640);
    const text = inputs.find((input) => input.text)?.text ?? prompt;
    ctx.fillStyle = "rgba(255,255,255,0.88)";
    ctx.font = "500 30px Inter, sans-serif";
    wrapText(ctx, text, 520).forEach((line, i) => {
      ctx.fillText(line, 60, 120 + i * 44);
    });
  }

  if (variant.light) {
    drawLight(ctx, canvas.width, canvas.height, variant.light);
  }

  const blob = await toBlob(canvas);
  await putMediaWithUrl(mediaKey, blob);
  return {
    mediaKey,
    width: canvas.width,
    height: canvas.height,
    caption: variant.caption
  };
};

/** Simulated latency so results arrive independently and out of order. */
export const mockLatency = (): number => 900 + Math.random() * 2600;
