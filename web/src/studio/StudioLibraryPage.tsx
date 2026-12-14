/** @jsxImportSource @emotion/react */
/**
 * Studio Library (`/studio/library`): a unified, searchable, filterable gallery
 * of the user's Studio videos, images, storyboard/script plans, and uploads.
 */

import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useTheme } from "@mui/material/styles";
import AttachFileRoundedIcon from "@mui/icons-material/AttachFileRounded";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import MovieRoundedIcon from "@mui/icons-material/MovieRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import RecordVoiceOverRoundedIcon from "@mui/icons-material/RecordVoiceOverRounded";
import TheatersRoundedIcon from "@mui/icons-material/TheatersRounded";
import { isSystemEntityMetadata, type ImageRef } from "@nodetool-ai/protocol";
import {
  AlertBanner,
  BORDER_RADIUS,
  Box,
  Chip,
  Dialog,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  MOTION,
  ResponsiveImage,
  SearchInput,
  SPACING,
  Text,
  VideoPlayer
} from "../components/ui_primitives";
import { trpcClient } from "../trpc/client";
import { resolveMediaUri } from "../utils/resolveMediaUri";
import StudioShell from "./StudioShell";
import { useStudioProjects } from "./useStudioProjects";
import type { StudioDocument } from "./groupLinkedProjects";

type LibraryFilter = "all" | "video" | "image" | "plan" | "upload";

interface MediaPreview {
  kind: "image" | "video";
  assetId: string;
  title: string;
  previewUrl: string;
}

interface LibraryTile {
  key: string;
  type: Exclude<LibraryFilter, "all">;
  title: string;
  tag: string;
  meta: string;
  updatedAt: string;
  assetLocator?: string | ImageRef;
  isVideoAsset?: boolean;
  placeholderIcon?: "timeline" | "storyboard" | "script";
  onOpen: () => void;
}

const ASSET_PAGE_SIZE = 24;

const FILTERS: ReadonlyArray<{ id: LibraryFilter; label: string }> = [
  { id: "all", label: "Everything" },
  { id: "video", label: "Videos" },
  { id: "image", label: "Images" },
  { id: "plan", label: "Plans" },
  { id: "upload", label: "Uploads" }
];

const documentRoute = (document: StudioDocument): string =>
  `/studio/${document.kind}/${document.id}`;

function triggerDownload(url: string, filename: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.target = "_blank";
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    document.body.removeChild(link);
  }
}

const StudioLibraryPage = () => {
  const { i18n } = useTranslation();
  const theme = useTheme();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState<MediaPreview | null>(null);

  const {
    projects,
    previewByProjectKey = {},
    loading: projectsLoading
  } = useStudioProjects();

  const imagesQuery = useInfiniteQuery({
    queryKey: ["studio-library-images"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const input: Parameters<typeof trpcClient.assets.list.query>[0] = {
        content_type: "image",
        page_size: ASSET_PAGE_SIZE
      };
      if (pageParam) {
        input.cursor = pageParam;
      }
      return trpcClient.assets.list.query(input);
    },
    getNextPageParam: (lastPage) => lastPage.next || undefined,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: false
  });

  const videosQuery = useInfiniteQuery({
    queryKey: ["studio-library-videos"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const input: Parameters<typeof trpcClient.assets.list.query>[0] = {
        content_type: "video",
        page_size: ASSET_PAGE_SIZE
      };
      if (pageParam) {
        input.cursor = pageParam;
      }
      return trpcClient.assets.list.query(input);
    },
    getNextPageParam: (lastPage) => lastPage.next || undefined,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: false
  });

  const imageAssets = useMemo(() => {
    const seen = new Set<string>();
    const result = [];
    for (const page of imagesQuery.data?.pages ?? []) {
      for (const asset of page.assets ?? []) {
        if (!seen.has(asset.id) && !isSystemEntityMetadata(asset.metadata)) {
          seen.add(asset.id);
          result.push(asset);
        }
      }
    }
    return result;
  }, [imagesQuery.data?.pages]);

  const videoAssets = useMemo(() => {
    const seen = new Set<string>();
    const result = [];
    for (const page of videosQuery.data?.pages ?? []) {
      for (const asset of page.assets ?? []) {
        if (!seen.has(asset.id) && !isSystemEntityMetadata(asset.metadata)) {
          seen.add(asset.id);
          result.push(asset);
        }
      }
    }
    return result;
  }, [videosQuery.data?.pages]);

  const tiles = useMemo<LibraryTile[]>(() => {
    const formatDate = (iso: string) => {
      try {
        return new Date(iso).toLocaleDateString(i18n.language);
      } catch {
        return "";
      }
    };

    const projectTiles: LibraryTile[] = projects.map((project) => {
      const timeline = project.documents.find((d) => d.kind === "timeline");
      const storyboard = project.documents.find((d) => d.kind === "storyboard");
      const script = project.documents.find((d) => d.kind === "script");
      const primary = timeline ?? storyboard ?? script ?? project.documents[0];
      const isVideo = Boolean(timeline);
      const tag = timeline ? "Video" : storyboard ? "Plan" : "Script";
      const shotCount = storyboard?.shotCount;
      const kindMeta = timeline
        ? "Timeline cut"
        : storyboard
          ? shotCount && shotCount > 0
            ? `${shotCount} ${shotCount === 1 ? "shot" : "shots"}`
            : "Storyboard draft"
          : "Script";
      return {
        key: `project:${project.key}`,
        type: isVideo ? "video" : "plan",
        title: project.name,
        tag,
        meta: `${kindMeta} · ${formatDate(project.updatedAt)}`,
        updatedAt: project.updatedAt,
        assetLocator: previewByProjectKey[project.key],
        placeholderIcon: primary.kind,
        onOpen: () => navigate(documentRoute(primary))
      };
    });

    const imageTiles: LibraryTile[] = imageAssets.map((asset) => {
      const isGenerated = Boolean(asset.workflow_id || asset.metadata);
      const dateStr = asset.created_at ? formatDate(asset.created_at) : "";
      const title = asset.name || "Image";
      return {
        key: `asset:${asset.id}`,
        type: isGenerated ? "image" : "upload",
        title,
        tag: isGenerated ? "Image" : "Upload",
        meta: `${isGenerated ? "Image" : "Upload"}${dateStr ? ` · ${dateStr}` : ""}`,
        updatedAt: asset.created_at ?? "",
        assetLocator: `asset://${asset.id}`,
        onOpen: () =>
          setPreview({
            kind: "image",
            assetId: asset.id,
            title,
            previewUrl: asset.get_url ?? ""
          })
      };
    });

    const videoAssetTiles: LibraryTile[] = videoAssets.map((asset) => {
      const dateStr = asset.created_at ? formatDate(asset.created_at) : "";
      const title = asset.name || "Video clip";
      return {
        key: `video-asset:${asset.id}`,
        type: "video",
        title,
        tag: "Video",
        meta: `Video clip${dateStr ? ` · ${dateStr}` : ""}`,
        updatedAt: asset.created_at ?? "",
        assetLocator: undefined,
        isVideoAsset: true,
        placeholderIcon: "timeline",
        onOpen: () =>
          setPreview({
            kind: "video",
            assetId: asset.id,
            title,
            previewUrl: asset.get_url ?? ""
          })
      };
    });

    return [...projectTiles, ...imageTiles, ...videoAssetTiles].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    );
  }, [
    i18n.language,
    imageAssets,
    navigate,
    previewByProjectKey,
    projects,
    videoAssets
  ]);

  const shown = useMemo(() => {
    const query = search.trim().toLowerCase();
    return tiles.filter((tile) => {
      if (filter !== "all" && tile.type !== filter) {
        return false;
      }
      if (query && !tile.title.toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });
  }, [filter, search, tiles]);

  const imageFilterActive =
    filter === "all" || filter === "image" || filter === "upload";
  const videoFilterActive = filter === "all" || filter === "video";

  const isInitialLoading =
    shown.length === 0 &&
    !search.trim() &&
    (projectsLoading ||
      (imageFilterActive && imagesQuery.isPending) ||
      (videoFilterActive && videosQuery.isPending));

  const mediaError =
    (imageFilterActive && imagesQuery.isError) ||
    (videoFilterActive && videosQuery.isError);
  const mediaErrorOnly = shown.length === 0 && mediaError && !search.trim();

  const canLoadMore =
    (imageFilterActive && imagesQuery.hasNextPage) ||
    (videoFilterActive && videosQuery.hasNextPage);
  const loadingMore =
    imagesQuery.isFetchingNextPage || videosQuery.isFetchingNextPage;

  const handleLoadMore = useCallback(() => {
    if (imageFilterActive && imagesQuery.hasNextPage) {
      void imagesQuery.fetchNextPage();
    }
    if (videoFilterActive && videosQuery.hasNextPage) {
      void videosQuery.fetchNextPage();
    }
  }, [imageFilterActive, imagesQuery, videoFilterActive, videosQuery]);

  const handleDownloadPreview = useCallback(async () => {
    if (!preview) return;
    const resolved = await resolveMediaUri(`asset://${preview.assetId}`);
    if (!resolved) return;
    const ext = preview.kind === "video" ? "mp4" : "png";
    const filename = preview.title.includes(".")
      ? preview.title
      : `${preview.title}.${ext}`;
    triggerDownload(resolved, filename);
  }, [preview]);

  return (
    <StudioShell showBack={false}>
      <FlexColumn
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          px: SPACING.lg,
          py: SPACING.xl
        }}
      >
        <FlexColumn
          gap={SPACING.lg}
          sx={{ width: "100%", maxWidth: 960, mx: "auto" }}
        >
          <FlexRow align="center" justify="space-between" gap={SPACING.md} wrap>
            <Text size="big" weight={600}>
              Library
            </Text>
            <Box sx={{ width: { xs: "100%", sm: 240 } }}>
              <SearchInput
                size="small"
                value={search}
                onChange={setSearch}
                placeholder="Filter by name"
                showClear
              />
            </Box>
          </FlexRow>

          <FlexRow gap={SPACING.sm} wrap>
            {FILTERS.map((item) => {
              const active = filter === item.id;
              return (
                <Chip
                  key={item.id}
                  compact
                  clickable
                  label={item.label}
                  color={active ? "primary" : "default"}
                  variant={active ? "filled" : "outlined"}
                  onClick={() => setFilter(item.id)}
                />
              );
            })}
          </FlexRow>

          {mediaError && (
            <AlertBanner
              severity="error"
              action={
                <EditorButton
                  size="small"
                  variant="outlined"
                  onClick={() => {
                    if (imagesQuery.isError) void imagesQuery.refetch();
                    if (videosQuery.isError) void videosQuery.refetch();
                  }}
                >
                  Retry
                </EditorButton>
              }
            >
              Could not load images.
            </AlertBanner>
          )}

          {isInitialLoading ? (
            <LoadingSpinner />
          ) : shown.length > 0 ? (
            <>
              <Box
                sx={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
                  gap: SPACING.md
                }}
              >
                {shown.map((tile) => (
                  <Box
                    key={tile.key}
                    component="button"
                    type="button"
                    data-testid="studio-library-tile"
                    onClick={tile.onOpen}
                    sx={{
                      textAlign: "left",
                      p: 0,
                      backgroundColor: theme.vars.palette.background.paper,
                      border: `1px solid ${theme.vars.palette.divider}`,
                      borderRadius: BORDER_RADIUS.lg,
                      overflow: "hidden",
                      display: "flex",
                      flexDirection: "column",
                      cursor: "pointer",
                      color: "inherit",
                      transition: `border-color ${MOTION.normal}`,
                      "&:hover": {
                        borderColor: theme.vars.palette.primary.main,
                        "& .studio-tile-media": {
                          transform: "scale(1.03)"
                        }
                      },
                      "&:focus-visible": {
                        outline: `2px solid ${theme.vars.palette.primary.main}`,
                        outlineOffset: 2
                      }
                    }}
                  >
                    <Box
                      sx={{
                        position: "relative",
                        width: "100%",
                        aspectRatio: "4 / 3",
                        backgroundColor: theme.vars.palette.action.hover,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        overflow: "hidden"
                      }}
                    >
                      {tile.assetLocator ? (
                        <ResponsiveImage
                          className="studio-tile-media"
                          locator={tile.assetLocator}
                          alt={tile.title}
                          sx={{
                            width: "100%",
                            height: "100%",
                            objectFit: "cover",
                            transition: `transform ${MOTION.normal}`
                          }}
                        />
                      ) : (
                        <Box
                          sx={{
                            color: theme.vars.palette.text.secondary,
                            opacity: 0.65,
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center"
                          }}
                        >
                          {tile.isVideoAsset ? (
                            <PlayArrowRoundedIcon fontSize="large" />
                          ) : tile.placeholderIcon === "timeline" ? (
                            <MovieRoundedIcon fontSize="large" />
                          ) : tile.placeholderIcon === "script" ? (
                            <RecordVoiceOverRoundedIcon fontSize="large" />
                          ) : (
                            <TheatersRoundedIcon fontSize="large" />
                          )}
                        </Box>
                      )}

                      <Box
                        component="span"
                        sx={{
                          position: "absolute",
                          left: 8,
                          top: 8,
                          height: 20,
                          px: 1,
                          borderRadius: BORDER_RADIUS.pill,
                          backgroundColor:
                            theme.vars.palette.c_scrim ??
                            theme.vars.palette.common.black,
                          color: theme.vars.palette.common.white,
                          fontSize: theme.typography.caption.fontSize,
                          display: "inline-flex",
                          alignItems: "center"
                        }}
                      >
                        {tile.tag}
                      </Box>
                    </Box>

                    <FlexColumn
                      gap={0.25}
                      sx={{ px: SPACING.md, py: SPACING.sm, minWidth: 0 }}
                    >
                      <Text size="small" weight={500} truncate>
                        {tile.title}
                      </Text>
                      <Text size="smaller" color="secondary" truncate>
                        {tile.meta}
                      </Text>
                    </FlexColumn>
                  </Box>
                ))}
              </Box>

              {canLoadMore && (
                <FlexRow justify="center">
                  <EditorButton
                    size="small"
                    variant="outlined"
                    color="inherit"
                    loading={loadingMore}
                    onClick={handleLoadMore}
                    sx={{
                      borderColor: theme.vars.palette.divider,
                      color: theme.vars.palette.text.primary
                    }}
                  >
                    Load more images
                  </EditorButton>
                </FlexRow>
              )}
            </>
          ) : mediaErrorOnly ? null : (
            <EmptyState
              title={
                search.trim()
                  ? "No matches found."
                  : tiles.length > 0
                    ? "Nothing of this kind yet."
                    : "Nothing here yet."
              }
              description={
                search.trim()
                  ? "Try a different search term or clear the filter."
                  : tiles.length > 0
                    ? "Try another filter or make something new."
                    : "What you make and upload shows up here."
              }
              actionText={search.trim() ? "Clear search" : "Make something"}
              onAction={() => {
                if (search.trim()) {
                  setSearch("");
                } else {
                  navigate("/studio");
                }
              }}
            />
          )}
        </FlexColumn>
      </FlexColumn>

      <Dialog
        open={preview !== null}
        onClose={() => setPreview(null)}
        title={preview?.title ?? ""}
        maxWidth="md"
        actions={
          preview ? (
            <FlexRow gap={SPACING.sm} wrap>
              <EditorButton
                size="small"
                variant="outlined"
                color="inherit"
                startIcon={<DownloadRoundedIcon />}
                onClick={() => void handleDownloadPreview()}
                sx={{
                  borderColor: theme.vars.palette.divider,
                  color: theme.vars.palette.text.primary
                }}
              >
                Download
              </EditorButton>
              {preview.kind === "image" && (
                <>
                  <EditorButton
                    size="small"
                    variant="outlined"
                    color="inherit"
                    startIcon={<AttachFileRoundedIcon />}
                    onClick={() => {
                      const item = preview;
                      setPreview(null);
                      navigate("/studio", {
                        state: {
                          attachImage: {
                            assetId: item.assetId,
                            name: item.title,
                            previewUrl: item.previewUrl
                          }
                        }
                      });
                    }}
                    sx={{
                      borderColor: theme.vars.palette.divider,
                      color: theme.vars.palette.text.primary
                    }}
                  >
                    Use in Make
                  </EditorButton>
                  <EditorButton
                    size="small"
                    variant="contained"
                    startIcon={<MovieRoundedIcon />}
                    onClick={() => {
                      const item = preview;
                      setPreview(null);
                      navigate("/studio", {
                        state: {
                          attachImage: {
                            assetId: item.assetId,
                            name: item.title,
                            previewUrl: item.previewUrl,
                            autoAnimate: true
                          }
                        }
                      });
                    }}
                  >
                    Animate into video
                  </EditorButton>
                </>
              )}
            </FlexRow>
          ) : null
        }
      >
        {preview && (
          <Box
            sx={{
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
              maxHeight: "70vh",
              overflow: "hidden",
              borderRadius: BORDER_RADIUS.md
            }}
          >
            {preview.kind === "video" ? (
              <Box sx={{ width: "100%", maxHeight: "70vh" }}>
                <VideoPlayer
                  locator={`asset://${preview.assetId}`}
                  prominentPlay
                  label={preview.title}
                />
              </Box>
            ) : (
              <ResponsiveImage
                locator={`asset://${preview.assetId}`}
                alt={preview.title}
                sx={{
                  maxWidth: "100%",
                  maxHeight: "70vh",
                  objectFit: "contain",
                  borderRadius: BORDER_RADIUS.md
                }}
              />
            )}
          </Box>
        )}
      </Dialog>
    </StudioShell>
  );
};

export default StudioLibraryPage;
