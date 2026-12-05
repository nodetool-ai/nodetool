import { TYPE_FILTERS } from "../../utils/formatUtils";

const LABELS: Record<string, string> = {
  ...Object.fromEntries(TYPE_FILTERS.map(({ key, label }) => [key, label])),
  folder: "Folders"
};

/** Plural section-header label for an asset category, matching the filter menu. */
export const assetTypeLabel = (type: string): string =>
  LABELS[type] ?? type.charAt(0).toUpperCase() + type.slice(1);

const EXTENSION = /\.([a-z0-9]{1,5})$/i;

/**
 * Short file type for a list row: the name's extension, or else the MIME
 * subtype without its vendor tree, `x-` prefix and `+suffix`
 * (`image/svg+xml` is "svg"). Null when neither gives one.
 */
export const assetFileTypeLabel = (asset: {
  name?: string | null;
  content_type?: string | null;
}): string | null => {
  const extension = asset.name?.match(EXTENSION)?.[1];
  if (extension) {
    return extension.toLowerCase();
  }
  const subtype = asset.content_type?.split("/")[1];
  if (!subtype) {
    return null;
  }
  const short = subtype.split("+")[0].split(".").pop()?.replace(/^x-/, "");
  return short || null;
};
