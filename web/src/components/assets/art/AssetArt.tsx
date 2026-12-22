/**
 * The picture of a file that is not a photo or a video.
 *
 * A 3D model shows the model, a text file shows its first lines, a table its
 * first cells, a canvas its board, a font its letters and a sound its shape.
 * A file that cannot be drawn shows a sheet with its type on it. The picture
 * is made when the tile is first on screen, and it fills its parent, so the
 * same art serves a large tile and a small list row.
 */
import { memo, type ReactElement, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import type { Asset } from "../../../stores/ApiTypes";
import { useHasBeenInView } from "../../../hooks/useHasBeenInView";
import { useIsDarkMode } from "../../../hooks/useIsDarkMode";
import {
  useAudioThumbnail,
  useStoredPicture
} from "../../../hooks/useVideoThumbnail";
import { drawCanvasPicture } from "../../creative_canvas/canvasPicture";
import { Box } from "../../ui_primitives";
import { TYPE_COLOR } from "../../workspace/tabTypeIdentity";
import { assetFileTypeLabel } from "../assetTypeLabels";
import type { AssetArtKind } from "./assetArtKind";
import FilePage, { TextPage } from "./FilePage";
import { MODEL_PICTURE_MAX_BYTES, drawModelPicture } from "./modelPicture";
import { readTextPreview } from "./textPreview";
import { WAVEFORM_BARS, readWaveform } from "./waveform";

/** Each kind keeps the colour it has on its tab and in the filter bar. */
const KIND_COLOR: Record<AssetArtKind, string> = {
  image: TYPE_COLOR.image,
  svg: TYPE_COLOR.svg,
  video: TYPE_COLOR.timeline,
  audio: TYPE_COLOR.audio,
  pdf: TYPE_COLOR.document,
  model: TYPE_COLOR.model3d,
  canvas: TYPE_COLOR.canvas,
  font: TYPE_COLOR.script,
  text: TYPE_COLOR.text,
  file: TYPE_COLOR["workspace-file"]
};

/** glTF is the only 3D format the renderer reads. */
const UNDRAWABLE_MODEL = /\.(obj|fbx|stl|ply|usdz)$/i;

/** A picture belongs to one version of its file, so it never goes stale. */
const artQuery = (asset: Asset, kind: string) => ({
  queryKey: ["asset-art", kind, asset.id, asset.updated_at],
  staleTime: Infinity,
  retry: false
});

interface ArtProps {
  asset: Asset;
  color: string;
  fallback: ReactElement;
}

const Picture = ({
  url,
  position = "center"
}: {
  url: string;
  position?: string;
}) => (
  <Box
    className="asset-art-picture"
    style={{ backgroundImage: `url("${url}")` }}
    sx={{
      position: "absolute",
      inset: 0,
      backgroundSize: "cover",
      backgroundPosition: position
    }}
  />
);

const ModelArt = ({ asset, fallback }: ArtProps) => {
  const stored = useStoredPicture(asset.thumb_url);
  const { data: drawn } = useQuery({
    ...artQuery(asset, "model"),
    queryFn: ({ signal }) => drawModelPicture(asset, signal),
    enabled:
      stored.failed &&
      !UNDRAWABLE_MODEL.test(asset.name) &&
      (asset.size ?? 0) <= MODEL_PICTURE_MAX_BYTES
  });
  const url = drawn ?? stored.url;
  return url ? <Picture url={url} /> : fallback;
};

const CanvasArt = ({ asset, fallback }: ArtProps) => {
  const dark = useIsDarkMode();
  const { queryKey, ...options } = artQuery(asset, "canvas");
  const { data } = useQuery({
    ...options,
    queryKey: [...queryKey, dark],
    queryFn: () => drawCanvasPicture(asset.id, { dark, aspect: 4 / 3 })
  });
  return data ? <Picture url={data} /> : fallback;
};

const PdfArt = ({ asset, fallback }: ArtProps) => {
  const { url } = useStoredPicture(asset.thumb_url);
  return url ? <Picture url={url} position="top" /> : fallback;
};

const TextArt = ({ asset, color, fallback }: ArtProps) => {
  const { data } = useQuery({
    ...artQuery(asset, "text"),
    queryFn: ({ signal }) => readTextPreview(asset, signal)
  });
  return data ? <TextPage preview={data} color={color} /> : fallback;
};

const FontArt = ({ asset, fallback }: ArtProps) => {
  const family = `asset-${asset.id}`;
  const { data: loaded = false } = useQuery({
    ...artQuery(asset, "font"),
    queryFn: async () => {
      const face = new FontFace(family, `url("${asset.get_url}")`);
      document.fonts.add(await face.load());
      return true;
    },
    enabled: Boolean(asset.get_url)
  });
  if (!loaded) {
    return fallback;
  }
  return (
    <ArtSvg>
      <g textAnchor="middle" style={{ fontFamily: `"${family}"` }}>
        <text x="50" y="42" fontSize="34" fill="var(--palette-text-primary)">
          Aa
        </text>
        <text x="50" y="58" fontSize="9" fill="var(--palette-text-secondary)">
          Bb Cc Dd 123
        </text>
      </g>
    </ArtSvg>
  );
};

const AudioArt = ({ asset, color, fallback }: ArtProps) => {
  const url = useAudioThumbnail(
    asset.thumb_url,
    // The server makes a waveform only for a file typed as audio.
    asset.offline || !asset.content_type.startsWith("audio/") ? null : asset.id
  );
  const { data: bars, isError } = useQuery({
    ...artQuery(asset, "audio"),
    queryKey: ["asset-art", "audio", asset.id, url],
    queryFn: ({ signal }) => readWaveform(url ?? "", signal),
    enabled: Boolean(url)
  });
  if (bars) {
    const step = 84 / WAVEFORM_BARS;
    return (
      <ArtSvg>
        {bars.map((level, index) => {
          const height = 1.4 + level * 42;
          return (
            <rect
              key={index}
              x={8 + index * step}
              y={36 - height / 2}
              width={step * 0.62}
              height={height}
              rx={step * 0.31}
              fill={color}
            />
          );
        })}
      </ArtSvg>
    );
  }
  // The server's own picture, when its pixels cannot be read.
  return url && isError ? <Picture url={url} /> : url ? null : fallback;
};

/** Art drawn in a 100 by 72 box, the shape of a tile above its name. */
const ArtSvg = ({ children }: { children: ReactNode }) => (
  <svg
    viewBox="0 0 100 72"
    preserveAspectRatio="xMidYMid meet"
    width="100%"
    height="100%"
    style={{ display: "block" }}
  >
    {children}
  </svg>
);

const ART: Partial<
  Record<AssetArtKind, (props: ArtProps) => ReactElement | null>
> = {
  model: ModelArt,
  canvas: CanvasArt,
  pdf: PdfArt,
  text: TextArt,
  font: FontArt,
  audio: AudioArt
};

interface AssetArtProps {
  asset: Asset;
  kind: AssetArtKind;
}

const AssetArt = ({ asset, kind }: AssetArtProps) => {
  const [ref, hasBeenInView] = useHasBeenInView();
  const color = KIND_COLOR[kind];
  const Art = ART[kind];
  // A canvas is stored as JSON, which is not what it is to the user.
  const label = kind === "canvas" ? kind : (assetFileTypeLabel(asset) ?? "");
  const fallback = <FilePage label={label} color={color} />;
  return (
    <Box
      ref={ref}
      className="asset-art"
      data-kind={kind}
      aria-hidden
      sx={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        background: `linear-gradient(160deg, color-mix(in srgb, ${color} 24%, var(--palette-background-paper)), color-mix(in srgb, ${color} 7%, var(--palette-background-paper)))`
      }}
    >
      {!hasBeenInView ? null : Art ? (
        <Art asset={asset} color={color} fallback={fallback} />
      ) : (
        fallback
      )}
    </Box>
  );
};

export default memo(
  AssetArt,
  (a, b) =>
    a.kind === b.kind &&
    a.asset.id === b.asset.id &&
    a.asset.name === b.asset.name &&
    a.asset.updated_at === b.asset.updated_at &&
    a.asset.thumb_url === b.asset.thumb_url &&
    a.asset.offline === b.asset.offline
);
