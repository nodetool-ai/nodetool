/**
 * StoryboardReviewPage
 *
 * A storyboard played read-only behind its review link (`/review/:token`).
 *
 * Opens without an account: the board arrives from the auth-exempt REST read,
 * and each picture from a URL the token scopes to one shot. It shows what
 * {@link StoryboardSlideshow} shows the owner, one shot at a time in board
 * order with a filmstrip and autoplay, without the store or any way to edit.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { ChevronLeftIcon, ChevronRightIcon } from "@nodetool-ai/ui/icons";

import {
  Box,
  Caption,
  EmptyState,
  FlexColumn,
  FlexRow,
  LabeledSwitch,
  LoadingSpinner,
  PageHeader,
  ResponsiveImage,
  ScrollArea,
  Text,
  ToolbarIconButton,
  Tooltip,
  VideoPlayer,
  BORDER_RADIUS,
  MOTION,
  SPACING
} from "../../components/ui_primitives";
import {
  publicShotMediaUrl,
  usePublicSharedStoryboard,
  type PublicSharedStoryboardShot
} from "../../serverState/useDocumentSharing";
import "./StoryboardReviewPage.css";

/** How long a still holds when its shot states no running time. */
const DEFAULT_HOLD_SECONDS = 3;

/** How far a finger has to travel sideways for a swipe to change the slide. */
const SWIPE_MIN_PX = 40;

const pageSx = {
  height: "100dvh",
  p: SPACING.lg,
  boxSizing: "border-box",
  minHeight: 0
} as const;

const stageSx = {
  position: "relative",
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  borderRadius: BORDER_RADIUS.lg,
  bgcolor: "c_overlay_subtle",
  overflow: "hidden",
  display: "grid",
  placeItems: "center"
} as const;

const mediaSx = {
  width: "100%",
  height: "100%",
  display: "grid",
  placeItems: "center"
} as const;

// The description takes the same height on every slide, so the stage above
// it keeps its size when the text length changes.
const descriptionSx = {
  textAlign: "center",
  maxWidth: "80ch",
  alignSelf: "center",
  flexShrink: 0,
  height: "3lh",
  overflowY: "auto"
} as const;

const thumbSx = {
  flex: "0 0 auto",
  width: "7rem",
  p: 0,
  border: "2px solid",
  borderColor: "transparent",
  borderRadius: BORDER_RADIUS.md,
  overflow: "hidden",
  cursor: "pointer",
  bgcolor: "c_overlay_subtle",
  transition: MOTION.border,
  "&[aria-current='true']": { borderColor: "primary.main" },
  "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" }
} as const;

const holdSeconds = (shot: PublicSharedStoryboardShot): number =>
  typeof shot.duration_seconds === "number" && shot.duration_seconds > 0
    ? shot.duration_seconds
    : DEFAULT_HOLD_SECONDS;

const StoryboardReviewPageInner: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { token } = useParams<{ token: string }>();
  const { data: board, isLoading, isError } = usePublicSharedStoryboard(token);
  const numberFormat = useMemo(
    () => new Intl.NumberFormat(i18n.language),
    [i18n.language]
  );
  const shots = useMemo(() => board?.shots ?? [], [board]);
  const captionOf = useCallback(
    (shot: PublicSharedStoryboardShot): string =>
      t("screens4_21.storyboardSlideshow.slideCaption", {
        scene: numberFormat.format(shot.scene),
        shot: numberFormat.format(shot.shot)
      }),
    [t, numberFormat]
  );

  const [index, setIndex] = useState(0);
  const [autoplay, setAutoplay] = useState(true);
  // What the playing clip reported as its length, for the shot it belongs to.
  const [clipSeconds, setClipSeconds] = useState<{
    shotId: string;
    seconds: number;
  } | null>(null);
  const slide: PublicSharedStoryboardShot | undefined = shots[index];
  const atEnd = index >= shots.length - 1;

  const step = useCallback(
    (delta: number) => {
      setIndex((current) =>
        Math.min(Math.max(current + delta, 0), Math.max(shots.length - 1, 0))
      );
    },
    [shots.length]
  );

  const seconds = slide
    ? clipSeconds?.shotId === slide.id
      ? clipSeconds.seconds
      : holdSeconds(slide)
    : DEFAULT_HOLD_SECONDS;

  // Autoplay stops on the last shot rather than looping, so the end of the
  // story reads as the end.
  useEffect(() => {
    if (!autoplay || atEnd || !slide) {
      return;
    }
    const timer = window.setTimeout(() => step(1), seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [autoplay, atEnd, slide, seconds, step]);

  const activeThumbRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    // `scrollIntoView` is absent under jsdom.
    activeThumbRef.current?.scrollIntoView?.({
      block: "nearest",
      inline: "center",
      behavior: "smooth"
    });
  }, [index]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey) {
        return;
      }
      // A focused video or slider uses the arrows to seek.
      // SAFETY: keydown on the document fires for DOM elements, never a bare EventTarget.
      if ((event.target as HTMLElement).closest("video, input, [role=slider]")) {
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        step(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        step(1);
      }
    },
    [step]
  );

  const handleDuration = useCallback(
    (duration: number) => {
      if (slide && Number.isFinite(duration) && duration > 0) {
        setClipSeconds({ shotId: slide.id, seconds: duration });
      }
    },
    [slide]
  );

  // A sideways swipe on the stage pages like the arrows. A mostly vertical
  // drag is a scroll, not a swipe.
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const handleTouchStart = useCallback((event: React.TouchEvent) => {
    const touch = event.touches[0];
    // SAFETY: touchstart fires on DOM elements, never a bare EventTarget.
    const onControl = (event.target as HTMLElement).closest(
      "input, [role=slider]"
    );
    swipeStart.current =
      event.touches.length === 1 && touch && !onControl
        ? { x: touch.clientX, y: touch.clientY }
        : null;
  }, []);
  const handleTouchEnd = useCallback(
    (event: React.TouchEvent) => {
      const start = swipeStart.current;
      const touch = event.changedTouches[0];
      swipeStart.current = null;
      if (!start || !touch) {
        return;
      }
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy)) {
        return;
      }
      step(dx < 0 ? 1 : -1);
    },
    [step]
  );

  if (isLoading) {
    return (
      <FlexColumn align="center" justify="center" className="nt-web-storyboard-review-page-6da480-sx-1">
        <LoadingSpinner text={t("shareDocument.review.loading")} />
      </FlexColumn>
    );
  }

  if (isError || !board || !token) {
    return (
      <FlexColumn
        align="center"
        justify="center"
        className="nt-web-storyboard-review-page-6da480-sx-2"
      >
        <EmptyState
          variant="error"
          title={t("shareDocument.review.unavailableTitle")}
          description={t("shareDocument.review.unavailableDescription")}
        />
      </FlexColumn>
    );
  }

  const thumbAspect = (board.aspect_ratio || "16:9").replace(":", " / ");
  const caption = slide ? captionOf(slide) : "";

  return (
    <FlexColumn
      className="storyboard-review-page"
      gap={SPACING.md}
      sx={pageSx}
      onKeyDown={handleKeyDown}
    >
      <PageHeader
        variant="plain"
        title={board.name}
        subtitle={caption || undefined}
        truncateTitle
        className="nt-web-storyboard-review-page-6da480-sx-3"
        actions={
          <LabeledSwitch
            id="storyboard-review-autoplay"
            label={t("screens4_21.storyboardSlideshow.autoplay")}
            size="small"
            checked={autoplay}
            onChange={setAutoplay}
          />
        }
      />

      <FlexRow align="stretch" gap={SPACING.sm} className="nt-web-storyboard-review-page-6da480-sx-4">
        <FlexRow align="center">
          <ToolbarIconButton
            icon={<ChevronLeftIcon />}
            tooltip={t("screens4_21.storyboardSlideshow.previousShot")}
            ariaLabel={t("screens4_21.storyboardSlideshow.previousShot")}
            onClick={() => step(-1)}
            disabled={index <= 0}
          />
        </FlexRow>
        <Box
          sx={stageSx}
          data-testid="review-stage"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          {!slide ? (
            <Caption color="muted">
              {t("screens4_21.storyboardSlideshow.noShots")}
            </Caption>
          ) : slide.has_clip ? (
            <Box sx={mediaSx}>
              <VideoPlayer
                key={slide.id}
                src={publicShotMediaUrl(token, slide.id, "clip")}
                poster={
                  slide.has_still
                    ? publicShotMediaUrl(token, slide.id, "still")
                    : undefined
                }
                label={caption}
                autoplay={autoplay}
                onDurationChange={handleDuration}
              />
            </Box>
          ) : slide.has_still ? (
            <Box sx={mediaSx}>
              <ResponsiveImage
                key={slide.id}
                src={publicShotMediaUrl(token, slide.id, "still")}
                alt={t("screens4_21.storyboardSlideshow.stillAlt", { caption })}
                fit="contain"
                className="nt-web-storyboard-review-page-6da480-sx-5"
              />
            </Box>
          ) : (
            <Caption color="muted">
              {t("screens4_21.storyboardSlideshow.notRendered")}
            </Caption>
          )}
        </Box>
        <FlexRow align="center">
          <ToolbarIconButton
            icon={<ChevronRightIcon />}
            tooltip={t("screens4_21.storyboardSlideshow.nextShot")}
            ariaLabel={t("screens4_21.storyboardSlideshow.nextShot")}
            onClick={() => step(1)}
            disabled={atEnd}
          />
        </FlexRow>
      </FlexRow>

      {slide && (
        <Text size="small" sx={descriptionSx} aria-live="polite">
          {slide.action || t("screens4_21.storyboardSlideshow.noDescription")}
        </Text>
      )}

      <ScrollArea thin className="nt-web-storyboard-review-page-6da480-sx-6">
        <FlexRow
          gap={SPACING.sm}
          role="group"
          aria-label={t("screens4_21.storyboardSlideshow.shots")}
          className="nt-web-storyboard-review-page-6da480-sx-7"
        >
          {shots.map((shot, shotIndex) => {
            const active = shotIndex === index;
            const label = captionOf(shot);
            return (
              <Tooltip key={shot.id} title={label}>
                <Box
                  component="button"
                  type="button"
                  ref={active ? activeThumbRef : undefined}
                  aria-current={active ? "true" : undefined}
                  aria-label={label}
                  onClick={() => setIndex(shotIndex)}
                  sx={{ ...thumbSx, aspectRatio: thumbAspect }}
                >
                  {shot.has_still ? (
                    <ResponsiveImage
                      src={publicShotMediaUrl(token, shot.id, "still")}
                      alt=""
                      fit="cover"
                      loading="lazy"
                    />
                  ) : (
                    <Caption color="muted">
                      {numberFormat.format(shotIndex + 1)}
                    </Caption>
                  )}
                </Box>
              </Tooltip>
            );
          })}
        </FlexRow>
      </ScrollArea>
    </FlexColumn>
  );
};

export const StoryboardReviewPage = memo(StoryboardReviewPageInner);
StoryboardReviewPage.displayName = "StoryboardReviewPage";

export default StoryboardReviewPage;
