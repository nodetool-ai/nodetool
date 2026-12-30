import { memo, useCallback, useMemo, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";

import { useTheme } from "@mui/material/styles";

import { Box, Card, Caption, FlexColumn, FlexRow, ResponsiveImage, SPACING, StatusPill, Tooltip, TruncatedText, selectableTileStyles } from "../ui_primitives";
import { relativeTime } from "../../utils/formatDateAndTime";
import { PROJECT_COLOR, PROJECT_GLYPH } from "./projectIdentity";
import {
  formatSpend,
  projectProgress,
  projectStatusLine,
  type ProjectDetail,
  type ProjectDocument
} from "./projectStatus";
import { TYPE_COLOR, TYPE_GLYPH } from "../workspace/tabTypeIdentity";
import ProjectFolderNotice from "./ProjectFolderNotice";
import ProjectLifecycleActions from "./ProjectLifecycleActions";
import "./ProjectCard.css";

const MEDIA_HEIGHT = 176;
const EMPTY_MEDIA_HEIGHT_XS = 72;

interface DocumentKindCount {
  type: ProjectDocument["type"];
  count: number;
}

/**
 * The project's documents counted by kind, in the order they first appear,
 * so a project of forty documents reads as a few glyphs instead of forty.
 */
const countByKind = (
  documents: readonly ProjectDocument[]
): DocumentKindCount[] => {
  const counts = new Map<ProjectDocument["type"], number>();
  for (const doc of documents) {
    counts.set(doc.type, (counts.get(doc.type) ?? 0) + 1);
  }
  return [...counts].map(([type, count]) => ({ type, count }));
};

const describeKinds = (
  kinds: readonly DocumentKindCount[],
  t: ReturnType<typeof useTranslation>["t"]
): string =>
  kinds
    .map(({ type, count }) =>
      t(`pass3_33.projects.documentKinds.${type}`, { count })
    )
    .join(" · ");

interface ProjectCardProps {
  detail: ProjectDetail;
  onOpen: (project: ProjectDetail["project"]) => void;
  /** A loose document was dropped on the card — move it into this project. */
  onDropDocument: (projectId: string, payload: string) => void;
}

/**
 * One project in the list: what it looks like, how far it has got, and what
 * it cost. Export, archive and delete sit behind the overflow button.
 */
const ProjectCard = ({ detail, onOpen, onDropDocument }: ProjectCardProps) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const [dropActive, setDropActive] = useState(false);
  const { project, documents, spend } = detail;
  const stills = documents.flatMap((doc) => doc.thumbnails).slice(0, 3);
  const progress = projectProgress(documents);
  const kinds = useMemo(() => countByKind(documents), [documents]);
  const statusLine = projectStatusLine(documents);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDropActive(false);
      onDropDocument(project.id, event.dataTransfer.getData("text/plain"));
    },
    [onDropDocument, project.id]
  );

  return (
    <Card
      component={FlexColumn}
      variant="outlined"
      padding="none"
      clickable
      onClick={() => onOpen(project)}
      aria-label={project.name}
      onDragOver={(event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={handleDrop}
      sx={{
        overflow: "hidden",
        ...selectableTileStyles(theme, { selected: dropActive })
      }}
    >
      <Box
        sx={{ height:
            stills.length === 0
              ? { xs: `${EMPTY_MEDIA_HEIGHT_XS}px`, sm: `${MEDIA_HEIGHT}px` }
              : `${MEDIA_HEIGHT}px`, borderBottom: `1px solid ${theme.vars.palette.divider}`, gridTemplateColumns: stills.length > 1 ? "2fr 1fr" : "1fr", gridTemplateRows: stills.length > 2 ? "1fr 1fr" : "1fr" }} className="nt-web-project-card-12e6be-sx-1"
      >
        {stills.map((still, index) => (
          <ResponsiveImage
            key={still.asset_id ?? still.uri ?? index}
            locator={still}
            preferThumbnail
            alt=""
            fit="cover"
            sx={{ gridRow: index === 0 && stills.length > 2 ? "span 2" : undefined }} className="nt-web-project-card-12e6be-sx-2"
          />
        ))}
        {stills.length === 0 && (
          <FlexColumn
            align="center"
            justify="center"
            gap={SPACING.sm}
            fullHeight
          >
            {kinds.length > 0 && (
              <FlexRow
                gap={SPACING.lg}
                aria-hidden
                sx={{ display: { xs: "none", sm: "flex" } }}
              >
                {kinds.map(({ type }) => (
                  <Box
                    key={type}
                    component="span"
                    sx={{ color: TYPE_COLOR[type] }} className="nt-web-project-card-12e6be-sx-3"
                  >
                    {TYPE_GLYPH[type]}
                  </Box>
                ))}
              </FlexRow>
            )}
            <Caption color="muted">
              {documents.length === 0
                ? t("pass3_33.projects.card.empty.noDocuments")
                : t("pass3_33.projects.card.empty.noStills")}
            </Caption>
          </FlexColumn>
        )}
      </Box>

      <FlexColumn
        gap={SPACING.sm}
        sx={{ px: { xs: SPACING.lg, sm: SPACING.xl }, pt: SPACING.lg, pb: { xs: SPACING.lg, sm: SPACING.xl } }} className="nt-web-project-card-12e6be-sx-4"
      >
        <FlexRow align="center" gap={SPACING.md} className="nt-web-project-card-12e6be-sx-5">
          <Box
            component="span"
            aria-hidden
            sx={{ color: PROJECT_COLOR }} className="nt-web-project-card-12e6be-sx-6"
          >
            {PROJECT_GLYPH}
          </Box>
          <TruncatedText
            className="nt-web-project-card-12e6be-sx-7"
          >
            {project.name}
          </TruncatedText>
          {progress && (
            <StatusPill
              tone={progress.done ? "done" : "neutral"}
              className="nt-web-project-card-12e6be-sx-8"
            >
              {progress.label}
            </StatusPill>
          )}
          <ProjectLifecycleActions project={project} layout="menu" />
        </FlexRow>
        <TruncatedText
          showTooltip
          className="nt-web-project-card-12e6be-sx-9"
        >
          {statusLine}
        </TruncatedText>
        <ProjectFolderNotice project={project} compact />
        <FlexRow
          align="center"
          gap={SPACING.md}
          className="nt-web-project-card-12e6be-sx-10"
        >
          {kinds.length > 0 && (
            <Tooltip title={describeKinds(kinds, t)}>
              <FlexRow
                align="center"
                gap={SPACING.md}
                aria-label={describeKinds(kinds, t)}
                className="nt-web-project-card-12e6be-sx-11"
              >
                {kinds.map(({ type, count }) => (
                  <FlexRow
                    key={type}
                    component="span"
                    align="center"
                    gap={SPACING.xs}
                    aria-hidden
                    className="nt-web-project-card-12e6be-sx-8"
                  >
                    <Box
                      component="span"
                      sx={{ color: TYPE_COLOR[type] }} className="nt-web-project-card-12e6be-sx-6"
                    >
                      {TYPE_GLYPH[type]}
                    </Box>
                    {count > 1 && (
                      <Caption component="span" color="secondary">
                        {count}
                      </Caption>
                    )}
                  </FlexRow>
                ))}
              </FlexRow>
            </Tooltip>
          )}
          <Box className="nt-web-project-card-12e6be-sx-4" />
          <Tooltip title={t("pass3_33.projects.card.providerSpendTooltip")}>
            <Box
              component="span"
              className="nt-web-project-card-12e6be-sx-12"
            >
              {formatSpend(spend)}
            </Box>
          </Tooltip>
          <Caption color="muted" className="nt-web-project-card-12e6be-sx-13">
            {relativeTime(project.updatedAt)}
          </Caption>
        </FlexRow>
      </FlexColumn>
    </Card>
  );
};

export default memo(ProjectCard);
