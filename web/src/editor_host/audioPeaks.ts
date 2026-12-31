import { restFetch } from "../lib/rest-fetch";
import { isObjectLike } from "../utils/typePredicates";

interface AudioPeaks {
  peaks: number[];
  duration_ms: number;
}

export async function loadAudioPeaks(id: string, count: number, signal?: AbortSignal): Promise<AudioPeaks> {
  const response = await restFetch(
    `/api/assets/${encodeURIComponent(id)}/peaks?count=${count}`,
    { signal }
  );
  if (!response.ok) {
    throw new Error(`Could not load audio peaks (${response.status}).`);
  }
  const body: unknown = await response.json();
  if (!isObjectLike(body) || !Array.isArray(body.peaks) ||
      !body.peaks.every(Number.isFinite) || typeof body.duration_ms !== "number" ||
      !Number.isFinite(body.duration_ms)) {
    throw new Error("Invalid audio peaks response.");
  }
  return { peaks: body.peaks, duration_ms: body.duration_ms };
}
