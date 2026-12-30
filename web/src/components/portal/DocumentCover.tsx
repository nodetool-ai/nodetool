/**
 * The picture that fills the top of a card on the Documents page.
 *
 * Most documents draw from what the project summary carries, through
 * `ProjectDocumentPreview`. A canvas and a text file are stored as assets, so
 * their picture is made here from the file. That work starts when the card is
 * first on screen, and a file that cannot be drawn shows its type.
 */

import { memo, useMemo, type ReactElement, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  Box,
  Caption,
  FlexColumn,
  FlexRow,
  Label,
  ResponsiveImage,
  SPACING,
  SPACING_PX
} from "../ui_primitives";
import { useIsDarkMode } from "../../hooks/useIsDarkMode";
import { useHasBeenInView } from "../../hooks/useHasBeenInView";
import ProjectDocumentPreview from "../projects/ProjectDocumentPreview";
import type { ProjectDocument } from "../projects/projectStatus";
import { TYPE_COLOR } from "../workspace/tabTypeIdentity";
import { readTextStart } from "../../utils/readTextStart";
import { asResolvedMediaUrl } from "../../utils/resolveMediaUri";
import { drawCanvasPicture } from "../creative_canvas/canvasPicture";

const TEXT_LINES = 12;
const PROSE_FILE = /\.(md|markdown|txt)$/i;

/** A drawn cover belongs to one version of its file, so it never goes stale. */
const coverQuery = (kind: string, id: string, updatedAt: string) => ({
  queryKey: ["document-cover", kind, id, updatedAt],
  staleTime: Infinity,
  retry: false
});

interface FileCoverProps {
  id: string;
  updatedAt: string;
  placeholder: ReactElement;
}

const DrawnCover = ({
  picture,
  placeholder
}: {
  picture: string | null | undefined;
  placeholder: ReactElement;
}) =>
  picture ? (
    <ResponsiveImage
      src={asResolvedMediaUrl(picture) ?? ""}
      alt=""
      fit="cover"
      sx={{ height: "100%" }}
    />
  ) : (
    placeholder
  );

const CanvasCover = ({ id, updatedAt, placeholder }: FileCoverProps) => {
  const dark = useIsDarkMode();
  const { queryKey, ...options } = coverQuery("canvas", id, updatedAt);
  const { data } = useQuery({
    ...options,
    queryKey: [...queryKey, dark],
    queryFn: () => drawCanvasPicture(id, { dark, aspect: 16 / 9 })
  });
  return <DrawnCover picture={data} placeholder={placeholder} />;
};

const TextCover = ({
  document,
  placeholder
}: {
  document: ProjectDocument;
  placeholder: ReactElement;
}) => {
  const { data: lines = [] } = useQuery({
    ...coverQuery("text", document.ref, document.updatedAt),
    queryFn: async ({ signal }) =>
      (await readTextStart({ id: document.ref }, signal))
        .split("\n")
        .map((line) => line.trimEnd())
        .filter(Boolean)
        .slice(0, TEXT_LINES)
  });
  if (lines.length === 0) {
    return placeholder;
  }
  if (!PROSE_FILE.test(document.name)) {
    return (
      <ProjectDocumentPreview
        document={{ ...document, preview: { kind: "code", lines } }}
        fill
      />
    );
  }
  return (
    <FlexColumn gap={SPACING.sm} sx={{ p: SPACING.lg }}>
      {lines.map((line, index) => {
        const heading = /^#{1,6}\s+(.*)$/.exec(line);
        const text = (heading?.[1] ?? line).replace(/\*\*|__|`/g, "");
        return heading ? (
          <Label key={index}>{text}</Label>
        ) : (
          <Caption key={index} color="secondary">
            {text}
          </Caption>
        );
      })}
    </FlexColumn>
  );
};

/** What a cover is drawn from: a summary's document, or a canvas file. */
export type CoverSource =
  | { type: "document"; document: ProjectDocument }
  | { type: "canvas"; id: string; updatedAt: string };

const coverOf = (source: CoverSource, placeholder: ReactElement): ReactNode => {
  switch (source.type) {
    case "document":
      return source.document.type === "text" ? (
        <TextCover document={source.document} placeholder={placeholder} />
      ) : (
        <ProjectDocumentPreview
          document={source.document}
          fill
          placeholder={placeholder}
        />
      );
    case "canvas":
      return (
        <CanvasCover
          id={source.id}
          updatedAt={source.updatedAt}
          placeholder={placeholder}
        />
      );
  }
};

interface DocumentCoverProps {
  source: CoverSource;
  /** The type's icon, shown large when there is no picture. */
  icon: ReactElement;
}

const DocumentCover = ({ source, icon }: DocumentCoverProps) => {
  const [ref, hasBeenInView] = useHasBeenInView();
  const color =
    TYPE_COLOR[source.type === "document" ? source.document.type : source.type];
  const placeholder = useMemo(
    () => (
      <FlexRow
        align="center"
        justify="center"
        fullHeight
        sx={{ color, "& svg": { fontSize: SPACING_PX.xxxl, "--nt-icon-size": `${SPACING_PX.xxxl}px` } }}
      >
        {icon}
      </FlexRow>
    ),
    [color, icon]
  );
  return (
    <Box
      ref={ref}
      aria-hidden
      sx={{
        aspectRatio: "16 / 9",
        overflow: "hidden",
        // A quiet wash of the type's colour behind anything transparent.
        background: `linear-gradient(135deg, color-mix(in srgb, ${color} 18%, var(--palette-background-default)), var(--palette-background-default))`,
        backgroundClip: "padding-box",
        borderBottom: "1px solid",
        borderColor: "divider"
      }}
    >
      {hasBeenInView ? coverOf(source, placeholder) : null}
    </Box>
  );
};

export default memo(DocumentCover);
