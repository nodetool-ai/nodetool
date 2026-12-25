/**
 * The shape of an audio clip, read from the waveform picture the server made,
 * so a tile can draw it sharp at any size and in the theme's colours.
 */

/** Bars in a tile's waveform. */
export const WAVEFORM_BARS = 40;
/** A column is part of the wave where a pixel is brighter than JPEG noise. */
const WAVE_BRIGHTNESS = 56;
/** A quieter clip than this is drawn as silence, not scaled up. */
const SILENCE = 0.02;

/**
 * Bar heights from 0 to 1. The loudest bar is 1, so a quiet recording is as
 * readable as a loud one.
 */
export const waveformBars = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  bars = WAVEFORM_BARS
): number[] => {
  const heights = Array.from({ length: bars }, (_, bar) => {
    const from = Math.floor((bar * width) / bars);
    const to = Math.max(from + 1, Math.floor(((bar + 1) * width) / bars));
    let total = 0;
    for (let x = from; x < to; x++) {
      let lit = 0;
      for (let y = 0; y < height; y++) {
        const i = (y * width + x) * 4;
        if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > WAVE_BRIGHTNESS) {
          lit++;
        }
      }
      total += lit / height;
    }
    return total / (to - from);
  });
  const loudest = Math.max(...heights);
  return loudest < SILENCE
    ? heights.map(() => 0)
    : heights.map((value) => value / loudest);
};

/** Read the bars from a stored waveform picture. */
export const readWaveform = async (
  url: string,
  signal: AbortSignal
): Promise<number[]> => {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Could not read the waveform (${response.status})`);
  }
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Canvas 2D is unavailable.");
    }
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return waveformBars(data, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
};
