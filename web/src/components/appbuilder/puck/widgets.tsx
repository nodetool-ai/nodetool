/** @jsxImportSource @emotion/react */
import React from "react";
import { useTranslation } from "react-i18next";
import { parseChoiceCardOptions, type ChoiceCardOption } from "@nodetool-ai/app-runtime";
export type { ChoiceCardOption } from "@nodetool-ai/app-runtime";
import type { Theme } from "@mui/material/styles";
import type { SystemStyleObject } from "@mui/system";
import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

import {
  Text,
  TextInput,
  NumberField,
  Slider,
  SelectField,
  LabeledSwitch,
  EditorButton,
  AlertBanner,
  Checkbox,
  CollapsibleSection,
  TabGroup,
  Label,
  Box,
  FlexColumn,
  FlexRow,
  Card,
  DataTable,
  Divider,
  ProgressBar,
  MagicGenerationFill,
  Caption,
  SectionHeader,
  FormGroup,
  Radio,
  RadioSet,
  BORDER_RADIUS,
  MOTION,
  SPACING,
  SPACING_PX,
  TYPOGRAPHY,
  AudioPlayback,
  ResponsiveImage,
  VideoPlayer
} from "../../ui_primitives";
import { AppEvent } from "../types";
import { PHONE_WIDTH_QUERY } from "../appThemes";
import { useWidgetRuntime, WidgetBindingMode } from "./useWidgetRuntime";
import { useBindingRef, useBindingValue } from "../runtime/AppRuntimeContext";
import TemplateTextInput from "./TemplateTextInput";
import { useResolvedMediaUri } from "../../../hooks/useResolvedMediaUri";
import { downloadResolvedMedia } from "../../../editor_host/storyboard/shotMediaDownload";
import {
  isNumber,
  isObjectLike,
  isString
} from "../../../utils/typePredicates";

const REMARK_PLUGINS: Options["remarkPlugins"] = [remarkGfm];

/** Vertical stack styling for a Puck slot's drop zone (spaces its children).
 * `minWidth: 0` lets a zone shrink inside a grid track instead of letting its
 * content blow the track out (the editor canvas is narrow). */
const slotStack: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: `${SPACING_PX.xxl}px`,
  width: "100%",
  minWidth: 0
};

/**
 * A Puck slot — a render function that accepts drop-zone styling props. Call it
 * as a function, never as `<Slot />`: Puck builds a new function whenever the
 * parent re-renders, and a new element type remounts the slot and drops focus.
 */
type SlotComponent = (props?: {
  style?: React.CSSProperties;
  className?: string;
}) => React.ReactNode;

const str = (v: unknown): string =>
  isString(v) ? v : v == null ? "" : String(v);
const numOr = (v: unknown, fallback: number): number =>
  isNumber(v) && Number.isFinite(v) ? v : fallback;

export const resolveImageSrc = (value: unknown): string | null => {
  if (isString(value)) {
    if (value.length === 0) return null;
    if (/^[a-f0-9]{32}$/i.test(value)) return `asset://${value}`;
    if (value.trimStart().startsWith("{")) {
      try {
        const parsed = JSON.parse(value);
        if (isObjectLike(parsed)) {
          const candidate =
            parsed.uri ??
            parsed.url ??
            (isString(parsed.asset_id) ? `asset://${parsed.asset_id}` : undefined) ??
            parsed.data;
          if (isString(candidate) && candidate.length > 0) return candidate;
        }
      } catch {
        return value;
      }
    }
    return value;
  }
  if (value && isObjectLike(value)) {
    const obj = value as Record<string, unknown>;
    const candidate =
      obj.uri ??
      obj.url ??
      (isString(obj.asset_id) ? `asset://${obj.asset_id}` : undefined) ??
      obj.data;
    if (isString(candidate) && candidate.length > 0) return candidate;
  }
  return null;
};

/** Resolve a playable media source from a string, MediaRef, or data payload. */
const resolveMediaSrc = (value: unknown, mime: string): string | null => {
  const src = resolveImageSrc(value);
  if (!src) return null;
  // Raw base64 payloads (no scheme) become a data URI so <audio>/<video> play them.
  if (/^[A-Za-z0-9+/]+=*$/.test(src) && src.length > 256) {
    return `data:${mime};base64,${src}`;
  }
  return src;
};

/** Common props Puck injects plus our binding/event props. */
interface WidgetCommon {
  id: string;
  binding?: string;
  events?: AppEvent[];
  /**
   * The widget's `format` template, already interpolated by `withConditions`.
   * Display widgets render it instead of the raw bound value.
   */
  formattedValue?: string;
  /** Set by `withConditions` when the widget's `disabledWhen` holds. */
  disabled?: boolean;
}

const useBinding = (props: WidgetCommon, mode: WidgetBindingMode) =>
  useWidgetRuntime({
    id: props.id,
    bindingMode: mode,
    binding: props.binding,
    events: props.events
  });

// ── Display widgets ─────────────────────────────────────────────────────────

/** A bound output holds one value or an accumulated list of streamed items —
 * normalize so display widgets can render each item as its own part. */
const asItems = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value == null ? [] : [value];

/** Height of an empty media slot in a running app, before anything was made. */
const IDLE_PLACEHOLDER_PX = 96;

/**
 * An empty media slot. The builder canvas keeps the author's full height so the
 * layout can be judged. A running app shows a short dashed strip until the
 * operation that fills it starts, then the full-height frame draws the shared
 * generation fill so the page does not jump when the result lands.
 */
const MediaPlaceholder: React.FC<{
  height: number;
  text: string;
  designMode?: boolean;
  producing?: boolean;
}> = ({ height, text, designMode, producing }) => {
  const { t } = useTranslation();
  const full = designMode || producing;
  return (
    <FlexColumn
      align="center"
      justify="center"
      fullWidth
      role={producing ? "status" : undefined}
      sx={{
        height: full ? height : Math.min(height, IDLE_PLACEHOLDER_PX),
        border: "1px dashed",
        borderColor: "divider",
        borderRadius: BORDER_RADIUS.md,
        position: "relative",
        bgcolor: producing ? "action.hover" : "transparent",
        color: "text.secondary",
        transition: `height ${MOTION.normal}, ${MOTION.background}`,
        ...(producing && { borderStyle: "solid" })
      }}
    >
      {producing && <MagicGenerationFill borderRadius={BORDER_RADIUS.md} />}
      <Caption color="secondary" sx={{ position: "relative" }}>
        {producing ? t("i18n-next53.appBuilder.status.generating") : text}
      </Caption>
    </FlexColumn>
  );
};

const MediaDownloadButton: React.FC<{
  src: string;
  filename: string;
}> = React.memo(({ src, filename }) => {
  const { t } = useTranslation();
  const href = useResolvedMediaUri(src);
  if (!href) return null;

  return (
    <EditorButton
      href={href}
      download={filename}
      size="small"
      variant="text"
      density="compact"
      aria-label={t("i18n-next53.appBuilder.media.download", { filename })}
      onClick={(event) => {
        event.preventDefault();
        void downloadResolvedMedia(href, filename);
      }}
    >
      {t("i18n-next53.appBuilder.actions.download")}
    </EditorButton>
  );
});
MediaDownloadButton.displayName = "MediaDownloadButton";

const mediaFilename = (
  filename: string | undefined,
  kind: "image" | "audio" | "video",
  index: number,
  total: number
): string => {
  const fallback = {
    image: "image.png",
    audio: "audio.mp3",
    video: "video.mp4"
  }[kind];
  if (!filename || total === 1) return filename || fallback;
  const dot = filename.lastIndexOf(".");
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const extension = dot > 0 ? filename.slice(dot) : "";
  return `${stem}-${index + 1}${extension}`;
};

/**
 * A bound media value carries an `asset://` locator, which fetches nowhere —
 * every media leaf resolves its source to the asset's own `get_url` first.
 * Anything else (data:, blob:, http:, package://) passes through unchanged.
 *
 * All three are memoized: a widget bound to a streaming output re-renders once
 * per emitted item, and without this every item already on screen re-renders
 * with it.
 */
const ImageItem: React.FC<{
  src: string;
  fit?: string;
  height: number;
  /** A CSS aspect ratio such as "9 / 16". It replaces the fixed height. */
  aspectRatio?: string;
  caption?: string;
  /** A fixed width in px, for a frame beside other content. */
  width?: number;
  download?: boolean;
  filename?: string;
}> = React.memo(({ src, fit, height, aspectRatio, caption, width, download = true, filename }) => (
  <FlexColumn gap={SPACING.xs} align="flex-start" fullWidth={!width} sx={width ? { width } : undefined}>
    <ResponsiveImage
      locator={src}
      alt={caption ?? ""}
      fit={fit === "cover" ? "cover" : "contain"}
      borderRadius={BORDER_RADIUS.md}
      sx={
        aspectRatio
          ? { width: "100%", height: "auto", aspectRatio, border: "1px solid", borderColor: "divider" }
          : { height }
      }
    />
    {caption ? (
      <Caption color="secondary" sx={{ fontVariantNumeric: "tabular-nums" }}>
        {caption}
      </Caption>
    ) : null}
    {download ? (
      <MediaDownloadButton
        src={src}
        filename={filename ?? "image.png"}
      />
    ) : null}
  </FlexColumn>
));
ImageItem.displayName = "ImageItem";

const AudioItem: React.FC<{
  src: string;
  download?: boolean;
  filename?: string;
}> = React.memo(({ src, download = true, filename }) => (
  <FlexColumn gap={SPACING.xs} align="flex-start" fullWidth>
    <AudioPlayback locator={src} />
    {download ? (
      <MediaDownloadButton
        src={src}
        filename={filename ?? "audio.mp3"}
      />
    ) : null}
  </FlexColumn>
));
AudioItem.displayName = "AudioItem";

const VideoItem: React.FC<{
  src: string;
  height: number;
  download?: boolean;
  filename?: string;
}> = React.memo(({ src, height, download = true, filename }) => (
  <FlexColumn gap={SPACING.xs} align="flex-start" fullWidth>
    {/* `VideoPlayer` fills its container, so the widget's height cap becomes the
        container's height rather than a max on the element. */}
    <Box
      sx={{
        width: "100%",
        height,
        borderRadius: BORDER_RADIUS.md,
        overflow: "hidden"
      }}
    >
      <VideoPlayer locator={src} label={filename ?? "Video"} />
    </Box>
    {download ? (
      <MediaDownloadButton
        src={src}
        filename={filename ?? "video.mp4"}
      />
    ) : null}
  </FlexColumn>
));
VideoItem.displayName = "VideoItem";

export const MarkdownBlock: React.FC<{ text: string }> = React.memo(
  ({ text }) => (
    <Box className="appbuilder-markdown" sx={{ width: "100%" }}>
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>{text}</ReactMarkdown>
    </Box>
  )
);
MarkdownBlock.displayName = "MarkdownBlock";

const JsonBlock: React.FC<{ value: unknown }> = ({ value }) => {
  let formatted: string;
  try {
    formatted = value === undefined ? "" : JSON.stringify(value, null, 2);
  } catch {
    formatted = String(value);
  }
  return (
    <Box
      component="pre"
      sx={{
        m: 0,
        width: "100%",
        overflow: "auto",
        fontFamily: "var(--fontFamily2, monospace)",
        fontSize: "var(--fontSizeSmaller)",
        backgroundColor: "action.hover",
        borderRadius: BORDER_RADIUS.md,
        p: SPACING.md
      }}
    >
      {formatted}
    </Box>
  );
};

export const HeadingWidget: React.FC<
  WidgetCommon & {
    text?: string;
    level?: string;
    /** A muted line directly under the heading, such as a step introduction. */
    subtitle?: string;
  }
> = (props) => {
  const { value } = useBinding(props, "read");
  const text =
    props.formattedValue ?? (value != null ? str(value) : (props.text ?? ""));
  const level = props.level ?? "1";
  const size = level === "1" ? "giant" : "big";
  const heading = (
    <Text size={size} weight={600}>
      {text}
    </Text>
  );
  if (!props.subtitle) return heading;
  return (
    <FlexColumn gap={SPACING.xs} fullWidth>
      {heading}
      <Text color="secondary" sx={{ maxWidth: "62ch" }}>
        {props.subtitle}
      </Text>
    </FlexColumn>
  );
};

/** "muted" is secondary body text, such as a step introduction. "hint" is the
 * small secondary line under a field. */
type TextTone = "default" | "muted" | "hint";

export const TextWidget: React.FC<WidgetCommon & { text?: string; tone?: TextTone }> = (
  props
) => {
  const { value } = useBinding(props, "read");
  const text =
    props.formattedValue ?? (value != null ? str(value) : (props.text ?? ""));
  const tone = props.tone ?? "default";
  return (
    <Text
      data-focus-id={`app-widget-${props.id}`}
      size={tone === "hint" ? "small" : "normal"}
      color={tone === "default" ? undefined : "secondary"}
      sx={{ whiteSpace: "pre-wrap", ...(tone === "muted" && { maxWidth: "62ch" }) }}
    >
      {text}
    </Text>
  );
};

export const MarkdownWidget: React.FC<WidgetCommon & { text?: string }> = (
  props
) => {
  const { value } = useBinding(props, "read");
  const parts = props.formattedValue
    ? [props.formattedValue]
    : value != null
      ? asItems(value).map(str)
      : [props.text ?? ""];
  if (parts.length <= 1) {
    return <MarkdownBlock text={parts[0] ?? ""} />;
  }
  return (
    <FlexColumn gap={SPACING.md} fullWidth>
      {parts.map((text, index) => (
        <MarkdownBlock key={index} text={text} />
      ))}
    </FlexColumn>
  );
};

export const ImageWidget: React.FC<
  WidgetCommon & {
    fit?: string;
    height?: number;
    placeholder?: string;
    download?: boolean;
    filename?: string;
    aspectRatio?: string;
    caption?: string;
    width?: number;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value, designMode, producing } = useBinding(props, "read");
  const aspectRatio = props.aspectRatio || undefined;
  const width = isNumber(props.width) && props.width > 0 ? props.width : undefined;
  const sources = React.useMemo(
    () =>
      asItems(value)
        .map(resolveImageSrc)
        .filter((src): src is string => src !== null),
    [value]
  );
  const height = numOr(props.height, 240);
  if (sources.length === 0) {
    return (
      <MediaPlaceholder
        height={height}
        text={props.placeholder ?? t("i18n-next53.appBuilder.media.noImage")}
        designMode={designMode}
        producing={producing}
      />
    );
  }
  if (sources.length === 1) {
    return (
      <ImageItem
        src={sources[0]}
        fit={props.fit}
        height={height}
        aspectRatio={aspectRatio}
        caption={props.caption || undefined}
        width={width}
        download={props.download !== false}
        filename={mediaFilename(props.filename, "image", 0, sources.length)}
      />
    );
  }
  return (
    <Box
      sx={{
        width: "100%",
        display: "grid",
        gap: SPACING.sm,
        gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))"
      }}
    >
      {sources.map((src, index) => (
        <ImageItem
          key={index}
          src={src}
          fit={props.fit}
          height={height}
          aspectRatio={aspectRatio}
          download={props.download !== false}
          filename={mediaFilename(
            props.filename,
            "image",
            index,
            sources.length
          )}
        />
      ))}
    </Box>
  );
};

export const AudioWidget: React.FC<
  WidgetCommon & {
    placeholder?: string;
    download?: boolean;
    filename?: string;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value, designMode, producing } = useBinding(props, "read");
  const sources = React.useMemo(
    () =>
      asItems(value)
        .map((item) => resolveMediaSrc(item, "audio/mpeg"))
        .filter((src): src is string => src !== null),
    [value]
  );
  if (sources.length === 0) {
    return (
      <MediaPlaceholder
        height={56}
        text={props.placeholder ?? t("i18n-next53.appBuilder.media.noAudio")}
        designMode={designMode}
        producing={producing}
      />
    );
  }
  return (
    <FlexColumn gap={SPACING.sm} fullWidth>
      {sources.map((src, index) => (
        <AudioItem
          key={index}
          src={src}
          download={props.download !== false}
          filename={mediaFilename(
            props.filename,
            "audio",
            index,
            sources.length
          )}
        />
      ))}
    </FlexColumn>
  );
};

export const VideoWidget: React.FC<
  WidgetCommon & {
    height?: number;
    placeholder?: string;
    download?: boolean;
    filename?: string;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value, designMode, producing } = useBinding(props, "read");
  const sources = React.useMemo(
    () =>
      asItems(value)
        .map((item) => resolveMediaSrc(item, "video/mp4"))
        .filter((src): src is string => src !== null),
    [value]
  );
  const height = numOr(props.height, 320);
  if (sources.length === 0) {
    return (
      <MediaPlaceholder
        height={height}
        text={props.placeholder ?? t("i18n-next53.appBuilder.media.noVideo")}
        designMode={designMode}
        producing={producing}
      />
    );
  }
  return (
    <FlexColumn gap={SPACING.sm} fullWidth>
      {sources.map((src, index) => (
        <VideoItem
          key={index}
          src={src}
          height={height}
          download={props.download !== false}
          filename={mediaFilename(
            props.filename,
            "video",
            index,
            sources.length
          )}
        />
      ))}
    </FlexColumn>
  );
};

const mediaRefKind = (value: unknown): "image" | "audio" | "video" | null => {
  if (value && isObjectLike(value)) {
    const t = (value as { type?: unknown }).type;
    if (t === "image" || t === "audio" || t === "video") return t;
  }
  return null;
};

/** Render one untyped output item by its runtime shape. */
export const renderOutputItem = (
  item: unknown,
  key: number,
  options: {
    download?: boolean;
    filename?: string;
    total?: number;
  } = {}
): React.ReactNode => {
  switch (mediaRefKind(item)) {
    case "image": {
      const src = resolveImageSrc(item);
      return src ? (
        <ImageItem
          key={key}
          src={src}
          fit="contain"
          height={280}
          download={options.download !== false}
          filename={mediaFilename(
            options.filename,
            "image",
            key,
            options.total ?? 1
          )}
        />
      ) : null;
    }
    case "audio": {
      const src = resolveMediaSrc(item, "audio/mpeg");
      return src ? (
        <AudioItem
          key={key}
          src={src}
          download={options.download !== false}
          filename={mediaFilename(
            options.filename,
            "audio",
            key,
            options.total ?? 1
          )}
        />
      ) : null;
    }
    case "video": {
      const src = resolveMediaSrc(item, "video/mp4");
      return src ? (
        <VideoItem
          key={key}
          src={src}
          height={320}
          download={options.download !== false}
          filename={mediaFilename(
            options.filename,
            "video",
            key,
            options.total ?? 1
          )}
        />
      ) : null;
    }
    default:
      break;
  }
  if (item && isObjectLike(item)) {
    return <JsonBlock key={key} value={item} />;
  }
  return <MarkdownBlock key={key} text={str(item)} />;
};

/**
 * Display widget for untyped sinks (Preview, generic Output): the value's shape
 * is only known at runtime, so dispatch per item then — media refs render as
 * media, strings as markdown, other objects as JSON. An accumulated stream of
 * items renders as separate stacked parts.
 */
export const OutputWidget: React.FC<
  WidgetCommon & {
    placeholder?: string;
    download?: boolean;
    filename?: string;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value } = useBinding(props, "read");
  const items = props.formattedValue
    ? [props.formattedValue]
    : asItems(value).filter((item) => item != null && item !== "");
  if (items.length === 0) {
    return (
      <Caption color="secondary">
        {props.placeholder ?? t("i18n-next53.appBuilder.media.noResult")}
      </Caption>
    );
  }
  if (items.length === 1) {
    return (
      <>
        {renderOutputItem(items[0], 0, {
          download: props.download !== false,
          filename: props.filename,
          total: 1
        })}
      </>
    );
  }
  return (
    <FlexColumn gap={SPACING.md} fullWidth>
      {items.map((item, index) =>
        renderOutputItem(item, index, {
          download: props.download !== false,
          filename: props.filename,
          total: items.length
        })
      )}
    </FlexColumn>
  );
};

export const JsonWidget: React.FC<WidgetCommon> = (props) => {
  const { value } = useBinding(props, "read");
  return <JsonBlock value={value} />;
};

/**
 * Renders an array binding as rows: an array of objects becomes one column per
 * key (union of the rows' keys, in first-seen order), an array of primitives a
 * single "Value" column. Arrays are what an operation that emits N results —
 * or a streamed output the runtime accumulated — actually holds.
 */
export const TableWidget: React.FC<
  WidgetCommon & {
    label?: string;
    placeholder?: string;
    maxHeight?: number;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value } = useBinding(props, "read");
  // Memoized because the column/row derivation below depends on it, and that
  // stringifies every cell.
  const items = React.useMemo(
    () => asItems(value).filter((item) => item != null),
    [value]
  );

  const { columns, rows } = React.useMemo(() => {
    const objectRows = items.filter(
      (item): item is Record<string, unknown> =>
        typeof item === "object" && item !== null && !Array.isArray(item)
    );
    if (objectRows.length === items.length && objectRows.length > 0) {
      const keys: string[] = [];
      for (const row of objectRows) {
        for (const key of Object.keys(row)) {
          if (!keys.includes(key)) keys.push(key);
        }
      }
      return {
        columns: keys.map((key) => ({ key, label: key })),
        rows: objectRows.map((row) =>
          Object.fromEntries(
            keys.map((key) => [
              key,
              isObjectLike(row[key])
                ? JSON.stringify(row[key])
                : str(row[key])
            ])
          )
        )
      };
    }
    return {
      columns: [{ key: "value", label: props.label || t("i18n-next53.appBuilder.fields.value") }],
      rows: items.map((item) => ({
        value: typeof item === "object" ? JSON.stringify(item) : str(item)
      }))
    };
  }, [items, props.label]);

  if (rows.length === 0) {
    return (
      <Caption color="secondary">{props.placeholder ?? t("i18n-next53.appBuilder.media.noRows")}</Caption>
    );
  }
  return (
    <FlexColumn gap={SPACING.xs} fullWidth>
      {props.label ? <Caption color="secondary">{props.label}</Caption> : null}
      <DataTable
        compact
        striped
        stickyHeader={Boolean(props.maxHeight)}
        maxHeight={props.maxHeight}
        columns={columns}
        rows={rows}
        containerSx={{ borderRadius: BORDER_RADIUS.md }}
      />
    </FlexColumn>
  );
};

export const ProgressWidget: React.FC<WidgetCommon & { label?: string }> = (
  props
) => {
  const {
    value,
    runnerState,
    progress,
    boundToRunProgress,
    activity,
    designMode
  } = useBinding(props, "read");
  const isRunning = runnerState === "running";
  // A widget bound to a numeric output shows that; otherwise the run's own
  // progress, which the runtime reports as a 0..1 fraction. An `exec#progress`
  // binding reads that same fraction, so it is scaled too.
  const runPercent = progress != null ? progress * 100 : NaN;
  const bound = boundToRunProgress ? runPercent : numOr(value, runPercent);
  const hasValue = Number.isFinite(bound);
  // Progress belongs to a run in flight: show it only while the run is active,
  // and let it disappear the moment the run finishes. A widget bound to a
  // numeric output keeps that value after completion (only the runtime's own
  // progress field is cleared), so visibility hangs off the run state, not the
  // value. Keep it visible in the editor so the widget can be laid out.
  if (!designMode && !isRunning) return null;
  // An agent run reports what it is doing; without it the app shows a spinner
  // and nothing else. The label the run reports wins over the static one.
  const caption = (isRunning && activity) || props.label;
  return (
    <FlexColumn gap={SPACING.micro} fullWidth>
      {caption ? <Caption color="secondary">{caption}</Caption> : null}
      <ProgressBar
        value={hasValue ? bound : 0}
        progressVariant={
          !hasValue && isRunning ? "indeterminate" : "determinate"
        }
        showValue={hasValue}
      />
    </FlexColumn>
  );
};

/**
 * A bound value shown as a message: an error output, a validation string, a
 * status line. Renders nothing when the binding is empty, so pairing it with an
 * error output gives an alert that appears only when the run fails.
 */
export const AlertWidget: React.FC<
  WidgetCommon & {
    text?: string;
    severity?: string;
    title?: string;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value, designMode } = useBinding(props, "read");
  const text =
    props.formattedValue ?? (value != null ? str(value) : (props.text ?? ""));
  if (!text && !designMode) return null;
  const severity = (props.severity ?? "info") as
    | "info"
    | "success"
    | "warning"
    | "error";
  return (
    <AlertBanner
      severity={severity}
      variant="outlined"
      title={props.title || undefined}
      sx={{ width: "100%" }}
    >
      {text || t("i18n-next53.appBuilder.status.alert")}
    </AlertBanner>
  );
};

export const CodeBlockWidget: React.FC<
  WidgetCommon & {
    text?: string;
    language?: string;
    maxHeight?: number;
  }
> = (props) => {
  const { value } = useBinding(props, "read");
  const parts = props.formattedValue
    ? [props.formattedValue]
    : value != null
      ? asItems(value).map((item) =>
          isObjectLike(item)
            ? JSON.stringify(item, null, 2)
            : str(item)
        )
      : [props.text ?? ""];
  const text = parts.join("\n");
  return (
    <FlexColumn gap={SPACING.xs} fullWidth>
      {props.language ? (
        <Caption color="secondary">{props.language}</Caption>
      ) : null}
      <Box
        component="pre"
        sx={{
          m: 0,
          width: "100%",
          overflow: "auto",
          maxHeight: props.maxHeight || undefined,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          fontFamily: "var(--fontFamily2, monospace)",
          fontSize: "var(--fontSizeSmaller)",
          backgroundColor: "action.hover",
          borderRadius: BORDER_RADIUS.md,
          p: SPACING.md
        }}
      >
        {text}
      </Box>
    </FlexColumn>
  );
};

/**
 * An array binding as items. Table's sibling: Table wants rows with columns,
 * this wants a value whose parts have no shared shape — a list of strings, a
 * stream of results.
 */
export const ListWidget: React.FC<
  WidgetCommon & {
    label?: string;
    ordered?: boolean;
    placeholder?: string;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value } = useBinding(props, "read");
  const items = (
    props.formattedValue ? [props.formattedValue] : asItems(value)
  ).filter((item) => item != null && item !== "");
  if (items.length === 0) {
    return (
      <Caption color="secondary">{props.placeholder ?? t("i18n-next53.appBuilder.media.noItems")}</Caption>
    );
  }
  return (
    <FlexColumn gap={SPACING.xs} fullWidth>
      {props.label ? <Caption color="secondary">{props.label}</Caption> : null}
      <Box
        component={props.ordered ? "ol" : "ul"}
        sx={{
          m: 0,
          pl: SPACING.xl,
          display: "flex",
          flexDirection: "column",
          gap: SPACING.xs
        }}
      >
        {items.map((item, index) => (
          <Box component="li" key={index}>
            <Text size="normal" sx={{ whiteSpace: "pre-wrap" }}>
              {typeof item === "object" ? JSON.stringify(item) : str(item)}
            </Text>
          </Box>
        ))}
      </Box>
    </FlexColumn>
  );
};

/** Row padding, plus a top rule on every row after the first. */
const rowDividerSx = (index: number): SystemStyleObject<Theme> => {
  const sx: SystemStyleObject<Theme> = {
    py: SPACING.sm,
    borderColor: "divider"
  };
  if (index > 0) sx.borderTop = "1px solid";
  return sx;
};

/**
 * An object binding as label/value rows — the shape a single-result operation
 * that emits a record has. A non-object value renders as one row.
 */
export const KeyValueWidget: React.FC<
  WidgetCommon & {
    label?: string;
    placeholder?: string;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value } = useBinding(props, "read");
  const entries =
    value && isObjectLike(value) && !Array.isArray(value)
      ? Object.entries(value as Record<string, unknown>)
      : value == null || value === ""
        ? []
        : [["value", value] as [string, unknown]];
  if (entries.length === 0) {
    return (
      <Caption color="secondary">
        {props.placeholder ?? t("i18n-next53.appBuilder.media.noValues")}
      </Caption>
    );
  }
  return (
    <FlexColumn gap={SPACING.xs} fullWidth>
      {props.label ? <Caption color="secondary">{props.label}</Caption> : null}
      <FlexColumn gap={0} fullWidth>
        {entries.map(([key, entry], index) => (
          <FlexRow
            key={key}
            gap={SPACING.md}
            justify="space-between"
            align="flex-start"
            fullWidth
            sx={rowDividerSx(index)}
          >
            <Caption color="secondary">{key}</Caption>
            <Text
              size="normal"
              sx={{ textAlign: "right", wordBreak: "break-word" }}
            >
              {isObjectLike(entry)
                ? JSON.stringify(entry)
                : str(entry)}
            </Text>
          </FlexRow>
        ))}
      </FlexColumn>
    </FlexColumn>
  );
};

/** One number the app wants read at a glance, with its label and a caption. */
export const StatWidget: React.FC<
  WidgetCommon & {
    label?: string;
    caption?: string;
    placeholder?: string;
  }
> = (props) => {
  const { value } = useBinding(props, "read");
  const shown =
    props.formattedValue ?? (value != null && value !== "" ? str(value) : "");
  return (
    <FlexColumn gap={SPACING.micro} fullWidth>
      {props.label ? <Caption color="secondary">{props.label}</Caption> : null}
      <Text size="giant" weight={600}>
        {shown || props.placeholder || "—"}
      </Text>
      {props.caption ? (
        <Caption color="secondary">{props.caption}</Caption>
      ) : null}
    </FlexColumn>
  );
};

/**
 * Offers the bound value as a file instead of rendering it — the way to get a
 * generated document, audio track, or dataset out of an app.
 */
export const DownloadWidget: React.FC<
  WidgetCommon & {
    label?: string;
    filename?: string;
    placeholder?: string;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value, designMode } = useBinding(props, "read");
  const href = useResolvedMediaUri(resolveImageSrc(asItems(value)[0])) ?? null;
  if (!href && !designMode) {
    return (
      <Caption color="secondary">
        {props.placeholder ?? t("i18n-next53.appBuilder.media.nothingToDownload")}
      </Caption>
    );
  }
  return (
    <EditorButton
      size="medium"
      variant="outlined"
      density="normal"
      href={href ?? undefined}
      disabled={!href}
      // A cross-origin href ignores `download` and navigates instead; opening
      // in a new tab keeps the app's own page intact either way.
      target="_blank"
      rel="noopener"
      download={props.filename || ""}
    >
      {props.label ?? t("i18n-next53.appBuilder.actions.download")}
    </EditorButton>
  );
};

// ── Input widgets ───────────────────────────────────────────────────────────

export const TextInputWidget: React.FC<
  WidgetCommon & {
    label?: string;
    placeholder?: string;
    /** A short guide under the field. */
    hint?: string;
    multiline?: boolean;
    placeholderFieldsBinding?: string;
    cameraPresets?: boolean;
  }
> = (props) => {
  const { value, setValue, emit } = useBinding(props, "write");
  const fields = useBindingValue(
    useBindingRef(props.placeholderFieldsBinding, "read")
  );
  const onChange = (next: string) => {
    setValue(next);
    emit("change");
  };
  const onCommit = React.useCallback(() => emit("change", "commit"), [emit]);
  return (
    <TemplateTextInput
      {...props}
      highlightPlaceholders={Boolean(props.placeholderFieldsBinding)}
      value={str(value)}
      fields={
        Array.isArray(fields)
          ? [...new Set(fields.filter(isString).filter(Boolean))]
          : []
      }
      onChange={onChange}
      onCommit={onCommit}
    />
  );
};

export const NumberInputWidget: React.FC<
  WidgetCommon & {
    label?: string;
    min?: number;
    max?: number;
    step?: number;
  }
> = (props) => {
  const { value, setValue, emit } = useBinding(props, "write");
  return (
    <NumberField
      label={props.label ?? ""}
      value={value == null ? "" : String(value)}
      size="small"
      fullWidth
      min={numOr(props.min, 0)}
      max={numOr(props.max, 100)}
      step={numOr(props.step, 1)}
      onChange={(e) => {
        setValue(e.target.value === "" ? null : Number(e.target.value));
        emit("change");
      }}
      onBlur={() => emit("change", "commit")}
    />
  );
};

export const SliderWidget: React.FC<
  WidgetCommon & {
    label?: string;
    min?: number;
    max?: number;
    step?: number;
  }
> = (props) => {
  const { value, setValue, emit } = useBinding(props, "write");
  const min = numOr(props.min, 0);
  return (
    <FlexColumn gap={SPACING.micro} fullWidth>
      <Caption color="secondary">
        {props.label ?? ""}: {numOr(value, min)}
      </Caption>
      <Slider
        value={numOr(value, min)}
        min={min}
        max={numOr(props.max, 100)}
        step={numOr(props.step, 1)}
        valueLabelDisplay="auto"
        onChange={(_, v) => {
          setValue(Array.isArray(v) ? v[0] : v);
          emit("change");
        }}
        onChangeCommitted={(_, v) => {
          setValue(Array.isArray(v) ? v[0] : v);
          emit("change", "commit");
        }}
      />
    </FlexColumn>
  );
};

export const SwitchWidget: React.FC<WidgetCommon & { label?: string }> = (
  props
) => {
  const { value, setValue, emit } = useBinding(props, "write");
  return (
    <LabeledSwitch
      label={props.label ?? ""}
      checked={Boolean(value)}
      onChange={(checked) => {
        setValue(checked);
        emit("change");
      }}
    />
  );
};

/** The author's option list, tolerating both `["a"]` and `[{ value: "a" }]`. */
const optionValues = (options: unknown): string[] =>
  Array.isArray(options)
    ? options
        .map((o) =>
          isString(o) ? o : (o as { value?: unknown } | null)?.value
        )
        .filter((o): o is string => typeof o === "string" && o.length > 0)
    : [];

export const SelectWidget: React.FC<
  WidgetCommon & {
    label?: string;
    options?: { value: string }[];
  }
> = (props) => {
  const { value, setValue, emit } = useBinding(props, "write");
  const options = optionValues(props.options);
  return (
    <SelectField
      label={props.label ?? ""}
      value={str(value)}
      options={options.map((o) => ({ label: o, value: o }))}
      onChange={(v) => {
        setValue(v);
        emit("change");
      }}
    />
  );
};

export const RadioGroupWidget: React.FC<
  WidgetCommon & {
    label?: string;
    row?: boolean;
    options?: { value: string }[];
  }
> = (props) => {
  const { value, setValue, emit } = useBinding(props, "write");
  const options = optionValues(props.options);
  return (
    <FlexColumn gap={SPACING.micro} fullWidth>
      {props.label ? <Label>{props.label}</Label> : null}
      <RadioSet
        row={Boolean(props.row)}
        value={str(value)}
        onChange={(_event, next) => {
          setValue(next);
          emit("change");
        }}
      >
        {options.map((option) => (
          <Radio
            key={option}
            value={option}
            label={option}
            size="small"
            compact
          />
        ))}
      </RadioSet>
    </FlexColumn>
  );
};

export const ChoiceCardsWidget: React.FC<
  WidgetCommon & {
    label?: string;
    options?: ChoiceCardOption[];
    optionsBinding?: string;
    columns?: number;
    disabled?: boolean;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value, setValue, emit } = useBinding(props, "write");
  const selected = str(value);
  const { value: boundOptions } = useBinding({ id: `${props.id}-options`, binding: props.optionsBinding }, "read");
  const options = parseChoiceCardOptions(props.optionsBinding ? boundOptions : props.options);
  return (
    <FlexColumn gap={SPACING.sm} fullWidth>
      {props.label ? <Label>{props.label}</Label> : null}
      <Box
        role="radiogroup"
        aria-label={props.label || t("i18n-next53.appBuilder.fields.choices")}
        sx={{
          display: "grid",
          gridTemplateColumns: {
            xs: "minmax(0, 1fr)",
            sm:
              "repeat(" +
              Math.max(1, Math.floor(numOr(props.columns, 2))) +
              ", minmax(0, 1fr))"
          },
          gap: SPACING.sm
        }}
      >
        {options.map((option) => {
          const active = selected === option.value;
          const disabled = props.disabled || option.disabled;
          return (
            <Card
              key={option.value}
              variant="outlined"
              padding="none"
              // Card spreads an object sx, so these colors are CSS variables, not a theme callback.
              sx={{
                p: SPACING.lg,
                cursor: disabled ? "not-allowed" : "pointer",
                opacity: disabled ? 0.5 : 1,
                borderColor: active ? "primary.main" : "divider",
                bgcolor: active ? "rgba(var(--palette-primary-mainChannel) / 0.12)" : "action.hover",
                transition: MOTION.border,
                "&:hover": disabled || active ? {} : { borderColor: "rgba(var(--palette-primary-mainChannel) / 0.5)" },
                "&:focus-within": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 }
              }}
            >
              <Box
                role="radio"
                aria-label={option.title || option.value}
                aria-checked={active}
                aria-disabled={disabled || undefined}
                tabIndex={disabled ? -1 : 0}
                onClick={() => {
                  if (!props.disabled && !option.disabled) {
                    setValue(option.value);
                    emit("change");
                  }
                }}
                onKeyDown={(event) => {
                  if (
                    !props.disabled &&
                    !option.disabled &&
                    (event.key === "Enter" || event.key === " ")
                  ) {
                    event.preventDefault();
                    setValue(option.value);
                    emit("change");
                  }
                }}
                sx={{ width: "100%", outline: "none" }}
              >
                <FlexColumn gap={SPACING.xs} fullWidth>
                  {option.image ? (
                    <ResponsiveImage
                      locator={option.image}
                      preferThumbnail
                      alt=""
                      borderRadius={BORDER_RADIUS.sm}
                      sx={{
                        width: "100%",
                        aspectRatio: "16 / 9",
                        objectFit: "cover"
                      }}
                    />
                  ) : null}
                  <Text weight={600}>{option.title || option.value}</Text>
                  {option.description ? (
                    <Text size="small" color="secondary">{option.description}</Text>
                  ) : null}
                </FlexColumn>
              </Box>
            </Card>
          );
        })}
      </Box>
    </FlexColumn>
  );
};

export interface StepperStep {
  value: string;
  title: string;
  description?: string;
  disabled?: boolean;
  completed?: boolean;
}

/** Marker diameter, and the connector's thickness between two markers. */
const STEP_MARKER_PX = SPACING_PX.xxl;
const STEP_CONNECTOR_PX = SPACING_PX.micro;
/** Width one titled step needs, which decides when the rail drops titles. */
const STEP_MIN_WIDTH_PX = 150;

type StepState = "done" | "current" | "upcoming";

const StepMarker: React.FC<{ state: StepState; index: number }> = ({
  state,
  index
}) => (
  <Box
    aria-hidden
    sx={{
      width: STEP_MARKER_PX,
      height: STEP_MARKER_PX,
      flexShrink: 0,
      display: "grid",
      placeItems: "center",
      borderRadius: BORDER_RADIUS.circle,
      border: "1px solid",
      borderColor: state === "upcoming" ? "divider" : "primary.main",
      bgcolor: state === "current" ? "primary.main" : "transparent",
      color:
        state === "current"
          ? "primary.contrastText"
          : state === "done"
            ? "primary.main"
            : "text.secondary",
      fontSize: "var(--fontSizeSmall)",
      fontWeight: 600,
      lineHeight: 1,
      transition: `${MOTION.background}, ${MOTION.border}`
    }}
  >
    {state === "done" ? "✓" : index + 1}
  </Box>
);

/**
 * A numbered progress rail: done steps carry a check and a filled connector,
 * the current step a solid marker. Every reachable step is a button, so the
 * rail is also the way back to an earlier step. When the titles would not fit
 * on one line, only the current step keeps its title.
 */
export const StepperWidget: React.FC<
  WidgetCommon & {
    label?: string;
    steps?: StepperStep[];
    allowBack?: boolean;
    disabled?: boolean;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value, setValue, emit } = useBinding(props, "write");
  const steps = props.steps ?? [];
  const current = steps.findIndex((step) => step.value === str(value));
  const firstStep = steps[0]?.value;
  React.useEffect(() => {
    if (value == null && firstStep !== undefined && !props.disabled) setValue(firstStep);
  }, [props.disabled, setValue, firstStep, value]);
  const blocked = (index: number): boolean =>
    Boolean(
      props.disabled ||
        steps[index]?.disabled ||
        (index < current && props.allowBack === false)
    );
  const choose = (index: number) => {
    const step = steps[index];
    if (!step || blocked(index) || index === current) return;
    setValue(step.value);
    emit("change");
  };
  const currentStep = steps[current];
  return (
    <FlexColumn
      component="nav"
      aria-label={props.label || t("i18n-next53.appBuilder.fields.steps")}
      gap={SPACING.sm}
      fullWidth
      sx={{ containerType: "inline-size" }}
    >
      {props.label ? <Label>{props.label}</Label> : null}
      <Box
        component="ol"
        sx={{
          display: "flex",
          alignItems: "center",
          gap: `${SPACING_PX.sm}px`,
          listStyle: "none",
          m: 0,
          p: 0,
          width: "100%",
          // A title truncates rather than pushing the rail past the screen
          // edge on a phone.
          "& > li:not([aria-hidden])": { flexShrink: 1 },
          "& button": { maxWidth: "100%" },
          "& .step-title": {
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis"
          },
          // When the titles would not fit on one line, only the current step
          // keeps its title.
          [`@container (max-width: ${steps.length * STEP_MIN_WIDTH_PX}px)`]: {
            gap: `${SPACING_PX.micro}px`,
            "& > li[aria-hidden]": { minWidth: SPACING_PX.micro },
            "& button": { p: SPACING.micro },
            "& .step-title": { display: "none" },
            "& [aria-current=step] .step-title": { display: "inline" }
          }
        }}
      >
        {steps.map((step, index) => {
          // A step before the current one is done unless the author says otherwise.
          const state: StepState =
            index === current
              ? "current"
              : (step.completed ?? index < current)
                ? "done"
                : "upcoming";
          const title = step.title || step.value;
          return (
            <React.Fragment key={step.value}>
              {index > 0 ? (
                <Box
                  component="li"
                  aria-hidden
                  sx={{
                    flex: "1 1 0",
                    minWidth: SPACING_PX.lg,
                    height: STEP_CONNECTOR_PX,
                    borderRadius: BORDER_RADIUS.pill,
                    bgcolor: index <= current ? "primary.main" : "divider",
                    transition: MOTION.background
                  }}
                />
              ) : null}
              <Box component="li" sx={{ flex: "0 0 auto", minWidth: 0 }}>
                <Box
                  component="button"
                  type="button"
                  className="app-stepper-step"
                  disabled={blocked(index)}
                  aria-current={index === current ? "step" : undefined}
                  aria-label={t("i18n-next53.appBuilder.fields.stepAria", { index: index + 1, total: steps.length, title, status: state === "done" ? t("i18n-next53.appBuilder.status.doneSuffix") : "" })}
                  onClick={() => choose(index)}
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: `${SPACING_PX.sm}px`,
                    p: SPACING.xs,
                    m: 0,
                    border: 0,
                    borderRadius: BORDER_RADIUS.pill,
                    bgcolor: "transparent",
                    color: state === "upcoming" ? "text.secondary" : "text.primary",
                    font: "inherit",
                    cursor: index === current ? "default" : "pointer",
                    transition: MOTION.background,
                    "&:hover:not(:disabled)": {
                      bgcolor: index === current ? "transparent" : "action.hover"
                    },
                    "&:focus-visible": {
                      outline: "2px solid",
                      outlineColor: "primary.main",
                      outlineOffset: 2
                    },
                    "&:disabled": { cursor: "default", opacity: index === current ? 1 : 0.5 }
                  }}
                >
                  <StepMarker state={state} index={index} />
                  <Text
                    component="span"
                    className="step-title"
                    size="small"
                    weight={index === current ? 600 : 500}
                    color="inherit"
                    sx={{ whiteSpace: "nowrap" }}
                  >
                    {title}
                  </Text>
                </Box>
              </Box>
            </React.Fragment>
          );
        })}
      </Box>
      {currentStep?.description ? (
        <Caption color="secondary">{currentStep.description}</Caption>
      ) : null}
    </FlexColumn>
  );
};

export const ApprovalWidget: React.FC<
  WidgetCommon & {
    label?: string;
    description?: string;
    approveLabel?: string;
    rejectLabel?: string;
    disabled?: boolean;
  }
> = (props) => {
  const { t } = useTranslation();
  const { value, setValue, emit } = useBinding(props, "write");
  const choose = (next: "approved" | "rejected") => {
    if (props.disabled) return;
    setValue(next);
    emit("change");
  };
  return (
    <Card
      variant="outlined"
      padding="none"
      sx={{ p: SPACING.lg, width: "100%" }}
    >
      <FlexColumn gap={SPACING.md} fullWidth>
        {props.label ? <Text component="h3" size="big" sx={{ color: "text.primary", m: 0 }}>{props.label}</Text> : null}
        {props.description ? (
          <Text size="normal" color="secondary" sx={{ maxWidth: "70ch" }}>{props.description}</Text>
        ) : null}
        <FlexRow gap={SPACING.sm} sx={{ flexWrap: "wrap" }}>
          <EditorButton
            aria-pressed={value === "approved"}
            variant={value === "approved" ? "outlined" : "contained"}
            size="medium"
            disabled={props.disabled}
            onClick={() => choose("approved")}
          >
            {props.approveLabel || t("i18n-next53.appBuilder.actions.approve")}
          </EditorButton>
          <EditorButton
            aria-pressed={value === "rejected"}
            variant="text"
            size="medium"
            disabled={props.disabled}
            onClick={() => choose("rejected")}
          >
            {props.rejectLabel || t("i18n-next53.appBuilder.actions.needsChanges")}
          </EditorButton>
        </FlexRow>
      </FlexColumn>
    </Card>
  );
};

/**
 * Writes the checked options as an array, so it binds to a list-typed input
 * rather than to a scalar one.
 */
export const CheckboxGroupWidget: React.FC<
  WidgetCommon & {
    label?: string;
    row?: boolean;
    options?: { value: string }[];
  }
> = (props) => {
  const { value, setValue, emit } = useBinding(props, "write");
  const options = optionValues(props.options);
  const selected = Array.isArray(value) ? value.map(str) : [];
  const toggle = (option: string, checked: boolean) => {
    // Rebuild from the option order rather than appending, so the written
    // array reads the same way the control does.
    const next = options.filter((o) =>
      o === option ? checked : selected.includes(o)
    );
    setValue(next);
    emit("change");
  };
  return (
    <FlexColumn gap={SPACING.micro} fullWidth>
      {props.label ? <Label>{props.label}</Label> : null}
      <FormGroup row={Boolean(props.row)}>
        {options.map((option) => (
          <Checkbox
            key={option}
            label={option}
            size="small"
            compact
            checked={selected.includes(option)}
            onChange={(_event, checked) => toggle(option, checked)}
          />
        ))}
      </FormGroup>
    </FlexColumn>
  );
};

export const DateInputWidget: React.FC<
  WidgetCommon & {
    label?: string;
    withTime?: boolean;
  }
> = (props) => {
  const { value, setValue, emit } = useBinding(props, "write");
  return (
    <TextInput
      label={props.label ?? ""}
      type={props.withTime ? "datetime-local" : "date"}
      value={str(value)}
      size="small"
      fullWidth
      InputLabelProps={{ shrink: true }}
      onChange={(e) => {
        setValue(e.target.value === "" ? null : e.target.value);
        emit("change");
      }}
      onBlur={() => emit("change", "commit")}
    />
  );
};

// ── Action widget ───────────────────────────────────────────────────────────

export const ButtonWidget: React.FC<
  WidgetCommon & {
    label?: string;
    variant?: string;
    color?: string;
    /** False sizes the button to its label, as Back and Next do. */
    fullWidth?: boolean;
    /** Where a natural-width button sits in its row. */
    align?: "start" | "end";
  }
> = (props) => {
  const { t } = useTranslation();
  const { emit, designMode, runnerState } = useBinding(props, "none");
  const isRunning = runnerState === "running";
  const runsOnClick = (props.events ?? []).some(
    (event) =>
      event.trigger === "click" && (!event.kind || event.kind === "run")
  );
  // A mixed-action button stays disabled while busy when any click event runs
  // the operation. Cancel-only and non-run buttons remain operable.
  const showRunning = isRunning && runsOnClick && !designMode;
  const fullWidth = props.fullWidth !== false;
  const button = (
    <EditorButton
      data-focus-id={`app-widget-${props.id}`}
      variant={
        (props.variant as "contained" | "outlined" | "text") ?? "contained"
      }
      color={(props.color as "primary" | "secondary" | "warning") ?? "primary"}
      density="normal"
      size="medium"
      fullWidth={fullWidth}
      disabled={Boolean(props.disabled)}
      loading={showRunning}
      onClick={() => emit("click")}
      sx={{
        fontSize: TYPOGRAPHY.sans.body.fontSize,
        fontWeight: 600,
        height: "auto",
        py: SPACING.sm,
        // A step-navigation button is compact, like the stepper above it.
        ...(!fullWidth && { px: SPACING.lg, py: SPACING.xs, fontSize: "var(--fontSizeSmall)" }),
        // Keep the run state vivid rather than dimmed-out while it works.
        ...(showRunning && { "&.Mui-disabled": { opacity: 1 } })
      }}
    >
      {showRunning ? t("i18n-next53.appBuilder.status.running") : (props.label ?? t("i18n-next53.appBuilder.actions.button"))}
    </EditorButton>
  );
  if (fullWidth) return button;
  return (
    <FlexRow fullWidth justify={props.align === "end" ? "flex-end" : "flex-start"}>
      {button}
    </FlexRow>
  );
};

// ── Layout widgets ──────────────────────────────────────────────────────────

/**
 * "panel" is the default framed section. "card" is a small raised card for one
 * item, such as an image and its caption. "plain" draws no frame, for a row of
 * cards or a group of fields.
 */
type ContainerVariant = "panel" | "card" | "plain";

/** Lays the slot's children in a grid of at most `columns` per row. Each
 * column stays at least 120px wide, so a narrow app wraps to fewer columns. */
const gridStack = (columns: number): React.CSSProperties => ({
  display: "grid",
  gridTemplateColumns: `repeat(auto-fit, minmax(max(120px, calc((100% - ${(columns - 1) * SPACING_PX.lg}px) / ${columns})), 1fr))`,
  gap: `${SPACING_PX.lg}px`,
  width: "100%",
  minWidth: 0
});

export const ContainerWidget: React.FC<{
  /** Puck's component id; the conditional wrapper passes it through. */
  id?: string;
  title?: string;
  variant?: ContainerVariant;
  columns?: number;
  content?: SlotComponent;
}> = ({ title, variant = "panel", columns, content: Content }) => {
  const count = Math.max(1, Math.floor(numOr(columns, 1)));
  const slot = Content ? (
    Content({ style: count > 1 ? gridStack(count) : variant === "card" ? { ...slotStack, gap: `${SPACING_PX.md}px` } : slotStack })
  ) : null;
  if (variant === "plain") {
    return (
      <FlexColumn gap={SPACING.md} fullWidth sx={{ minWidth: 0 }}>
        {title ? <Text size="small" color="secondary">{title}</Text> : null}
        {slot}
      </FlexColumn>
    );
  }
  if (variant === "card") {
    return (
      <Card
        variant="outlined"
        padding="none"
        sx={{ width: "100%", p: SPACING.lg, borderRadius: BORDER_RADIUS.md, bgcolor: "action.hover" }}
      >
        <FlexColumn gap={SPACING.md} fullWidth>
          {title ? <Text size="small" color="secondary">{title}</Text> : null}
          {slot}
        </FlexColumn>
      </Card>
    );
  }
  return (
    <Card
      variant="outlined"
      padding="none"
      sx={{
        width: "100%",
        p: SPACING.xl,
        borderRadius: BORDER_RADIUS.md,
        [PHONE_WIDTH_QUERY]: { p: SPACING.lg }
      }}
    >
      {title ? (
        <SectionHeader
          title={title}
          size="small"
          uppercase
          sx={{ mb: SPACING.lg }}
        />
      ) : null}
      {slot}
    </Card>
  );
};

/**
 * "equal" splits the width in half. "main-aside" gives the left slot the free
 * width and sizes the right slot to its content, as fields beside their
 * example frames.
 */
type ColumnsLayout = "equal" | "main-aside";

export const ColumnsWidget: React.FC<{
  /** Puck's component id; the conditional wrapper passes it through. */
  id?: string;
  gap?: number;
  layout?: ColumnsLayout;
  left?: SlotComponent;
  right?: SlotComponent;
}> = ({ gap, layout = "equal", left: Left, right: Right }) => (
  // Container query, not an MUI breakpoint: viewport breakpoints read the
  // window, so the narrow editor canvas would still lay out two columns and
  // overflow. Querying the app root container keeps the editor preview and
  // the published app on the exact same layout at the same width.
  <Box
    sx={{
      display: "grid",
      gridTemplateColumns: "1fr",
      alignItems: "start",
      "@container (min-width: 700px)": {
        gridTemplateColumns: layout === "main-aside" ? "minmax(0, 1fr) auto" : "1fr 1fr"
      },
      gap: `${numOr(gap, SPACING_PX.xl)}px`,
      width: "100%"
    }}
  >
    {Left ? Left({ style: slotStack }) : null}
    {Right
      ? Right({
          style:
            layout === "main-aside"
              ? { display: "flex", flexDirection: "row", flexWrap: "wrap", gap: `${SPACING_PX.md}px`, minWidth: 0 }
              : slotStack
        })
      : null}
  </Box>
);

export const DividerWidget: React.FC = () => (
  <Box sx={{ width: "100%", py: SPACING.xs }}>
    <Divider />
  </Box>
);

export const SpacerWidget: React.FC<{ height?: number }> = ({ height }) => (
  <Box sx={{ width: "100%", height: numOr(height, SPACING_PX.xl) }} />
);

/**
 * Three fixed slots, because Puck fields are declared statically. A tab with a
 * blank label is dropped, so an app that wants two tabs just leaves the third
 * label empty.
 */
export const TabsWidget: React.FC<{
  tab1Label?: string;
  tab2Label?: string;
  tab3Label?: string;
  tab1?: SlotComponent;
  tab2?: SlotComponent;
  tab3?: SlotComponent;
}> = ({ tab1Label, tab2Label, tab3Label, tab1, tab2, tab3 }) => {
  const { t } = useTranslation();
  const panes = [
    { value: "tab1", label: tab1Label, Slot: tab1 },
    { value: "tab2", label: tab2Label, Slot: tab2 },
    { value: "tab3", label: tab3Label, Slot: tab3 }
  ].filter((pane) => (pane.label ?? "").trim().length > 0);
  const [active, setActive] = React.useState("tab1");
  // The author can empty a label at any time; fall back rather than render
  // a tab strip with nothing selected.
  const current = panes.some((pane) => pane.value === active)
    ? active
    : panes[0]?.value;

  if (panes.length === 0) {
    return <Caption color="secondary">{t("i18n-next53.appBuilder.layout.nameTab")}</Caption>;
  }
  return (
    <FlexColumn gap={SPACING.lg} fullWidth>
      <TabGroup
        size="small"
        value={current ?? "tab1"}
        onChange={setActive}
        tabs={panes.map((pane) => ({
          value: pane.value,
          label: pane.label ?? pane.value
        }))}
      />
      {panes.map(({ value, Slot }) =>
        // Slots stay mounted so a widget's view state and any run it started
        // survive switching tabs; only the inactive ones are hidden.
        Slot ? (
          <Box
            key={value}
            hidden={value !== current}
            sx={{
              width: "100%",
              ...(value !== current && { display: "none" })
            }}
          >
            {Slot({ style: slotStack })}
          </Box>
        ) : null
      )}
    </FlexColumn>
  );
};

export const AccordionWidget: React.FC<{
  /** Puck's component id; the conditional wrapper passes it through. */
  id?: string;
  title?: string;
  defaultOpen?: boolean;
  content?: SlotComponent;
}> = ({ title, defaultOpen, content: Content }) => {
  const { t } = useTranslation();
  return (
    <CollapsibleSection
      title={title || t("i18n-next53.appBuilder.layout.section")}
      defaultOpen={defaultOpen !== false}
      compact
    >
      {Content ? Content({ style: slotStack }) : null}
    </CollapsibleSection>
  );
};
