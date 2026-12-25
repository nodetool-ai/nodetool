/** What a tile draws for a file. */
import { assetTabType } from "../../workspace/assetTabType";
import { isSpreadsheetAsset } from "../../../utils/assetLanguage";

export type AssetArtKind =
  | "image"
  | "svg"
  | "video"
  | "audio"
  | "pdf"
  | "model"
  | "canvas"
  | "font"
  | "text"
  | "file";

interface AssetLike {
  name?: string | null;
  content_type?: string | null;
}

/** Media a file name gives away when its content type does not. */
const EXTENSION_KIND: ReadonlyArray<[RegExp, AssetArtKind]> = [
  [/\.(png|jpe?g|webp|gif|avif|bmp)$/, "image"],
  [/\.(mp4|mov|webm|m4v|mkv)$/, "video"],
  [/\.(mp3|wav|ogg|flac|m4a|aac|opus)$/, "audio"],
  [/\.pdf$/, "pdf"],
  [/\.(ttf|otf|woff2?)$/, "font"]
];

/**
 * The kind of a file, from its content type, or from its name when the type
 * is empty or generic: imports store `application/octet-stream`, and older
 * rows hold a bare `video` or `document`.
 */
export const assetArtKind = (asset: AssetLike): AssetArtKind => {
  const type = (asset.content_type ?? "").toLowerCase();
  const tab = assetTabType(asset);
  switch (tab) {
    case "canvas":
    case "svg":
    case "image":
    case "audio":
      return tab;
    case "model3d":
      return "model";
  }
  const top = type.split("/")[0];
  if (top === "image" || top === "video" || top === "audio" || top === "font") {
    return top;
  }
  if (top === "model") {
    return "model";
  }
  if (type.includes("pdf")) {
    return "pdf";
  }
  const name = (asset.name ?? "").toLowerCase();
  const byName = EXTENSION_KIND.find(([pattern]) => pattern.test(name));
  if (byName) {
    return byName[1];
  }
  return tab === "text" && !isSpreadsheetAsset(asset) ? "text" : "file";
};
