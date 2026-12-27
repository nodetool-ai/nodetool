import { useAssetStore } from "../stores/AssetStore";
import { assetLocator } from "./mediaRef";
import { resolveMediaUri } from "./resolveMediaUri";

/** How much of a text file a preview needs. */
const TEXT_CHARS = 2_000;

/**
 * The start of a text file. The rest of a large file is not downloaded. A
 * caller that holds only the id leaves `get_url` out.
 */
export const readTextStart = async (
  { id, get_url }: { id: string; get_url?: string | null },
  signal: AbortSignal
): Promise<string> => {
  const fileUrl = get_url ?? (await useAssetStore.getState().get(id)).get_url;
  const url = await resolveMediaUri(fileUrl ?? assetLocator(id));
  if (!url) {
    throw new Error("The text file has no URL.");
  }
  const response = await fetch(url, { signal, cache: "no-cache" });
  if (!response.ok) {
    throw new Error(`Could not read the text file (${response.status})`);
  }
  const reader = response.body?.getReader();
  if (!reader) {
    return (await response.text()).slice(0, TEXT_CHARS);
  }
  const decoder = new TextDecoder();
  let text = "";
  while (text.length < TEXT_CHARS) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return text.slice(0, TEXT_CHARS);
};
