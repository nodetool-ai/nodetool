import React, { memo, useRef, useState, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import ReactMarkdown, { type Options } from "react-markdown";
import { createPortal } from "react-dom";
import DraggableNodeDocumentation from "../components/content/Help/DraggableNodeDocumentation";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import { CopyButton, Dialog, ToolbarIconButton, Box } from "../components/ui_primitives";
import { FullscreenIcon } from "@nodetool-ai/ui/icons";
import "../styles/markdown/github-markdown.css";
import "../styles/markdown/nodetool-markdown.css";
import "./MarkdownRenderer.css";

const REMARK_PLUGINS: Options["remarkPlugins"] = [remarkGfm];

interface MarkdownRendererProps {
  content: string;
  isReadme?: boolean;
  fillContainer?: boolean;
}

// Split out so hover/focus/fullscreen state doesn't re-run remark/rehype.
const MarkdownBody = memo(function MarkdownBody({
  content,
  rehypePlugins,
  components
}: {
  content: string;
  rehypePlugins: Options["rehypePlugins"];
  components: Options["components"];
}) {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={rehypePlugins}
      components={components}
    >
      {content || ""}
    </ReactMarkdown>
  );
});

const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
  isReadme,
  fillContainer = false
}) => {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const [selectedNodeType, setSelectedNodeType] = useState<string | null>(null);
  const documentationPosition = useMemo(() => ({ x: 0, y: 0 }), []);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);

  const handleClose = useCallback(() => {
    setSelectedNodeType(null);
  }, []);

  const handleEnterFullscreen = useCallback(() => {
    setIsFullscreen(true);
  }, []);

  const handleExitFullscreen = useCallback(() => {
    setIsFullscreen(false);
  }, []);

  const handleMouseEnter = useCallback(() => {
    setIsHovered(true);
  }, []);

  const handleMouseLeave = useCallback(() => {
    setIsHovered(false);
  }, []);

  const handleFocusCapture = useCallback((_e: React.FocusEvent<HTMLDivElement>) => {
    setIsFocused(true);
  }, []);

  const handleBlurCapture = useCallback((e: React.FocusEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null;
    if (!next || !e.currentTarget.contains(next)) {
      setIsFocused(false);
    }
  }, []);

  const handleWheelCapture = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (isFocused) {
      e.stopPropagation();
    }
  }, [isFocused]);

  const handleMouseDown = useCallback((e: React.MouseEvent) => e.stopPropagation(), []);
  const handlePointerDown = useCallback((e: React.PointerEvent) => e.stopPropagation(), []);

  const isExternalLink = (url: string) => {
    return /^https?:\/\//.test(url);
  };

  const memoizedDocumentation = useMemo(() => {
    if (!selectedNodeType) {
      return null;
    }
    return createPortal(
      <DraggableNodeDocumentation
        nodeType={selectedNodeType}
        position={documentationPosition}
        onClose={handleClose}
      />,
      document.body
    );
  }, [selectedNodeType, documentationPosition, handleClose]);

  // Only trusted content (README) gets rehypeRaw — raw HTML is an XSS vector for user-generated output.
  const rehypePlugins: Options["rehypePlugins"] = useMemo(
    () => (isReadme ? [rehypeRaw] : []),
    [isReadme]
  );

  const mainClassName = [
    "output",
    "markdown",
    "markdown-body",
    "nt-markdown-renderer",
    !isReadme ? "nt-markdown-renderer--inherit-font" : "",
    fillContainer ? "nt-markdown-renderer--fill nt-markdown-renderer--unconstrained" : "nt-markdown-renderer--constrained",
    isFocused ? "nt-markdown-renderer--scrollable nowheel" : ""
  ]
    .filter(Boolean)
    .join(" ");

  const fullscreenClassName = [
    "output",
    "markdown",
    "markdown-body",
    "nt-markdown-renderer",
    "nt-markdown-renderer--unconstrained",
    "nt-markdown-renderer-fullscreen",
    !isReadme ? "nt-markdown-renderer--inherit-font" : ""
  ]
    .filter(Boolean)
    .join(" ");

  const markdownComponents: Options["components"] = useMemo(
    () => ({
      a: ({ href, children }: { href?: string; children?: React.ReactNode }) => {
        if (isExternalLink(href || "")) {
          return <span>{children}</span>;
        }
        return <a href={href}>{children}</a>;
      }
    }),
    []
  );

  return (
    <>
      <div
        className={mainClassName}
        ref={containerRef}
        role="region"
        aria-label={t("i18n-next119.markdown.contentLabel")}
        tabIndex={0}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onFocusCapture={handleFocusCapture}
        onBlurCapture={handleBlurCapture}
        onWheelCapture={handleWheelCapture}
        onMouseDown={handleMouseDown}
        onPointerDown={handlePointerDown}
      >
        {(isHovered || Boolean(isReadme)) && (
          <div className="markdown-output-actions">
            <CopyButton value={content ?? ""} buttonSize="small" />
            <ToolbarIconButton
              className="fullscreen-button"
              tooltip={t("i18n-next119.markdown.enterFullscreen")}
              onClick={handleEnterFullscreen}
              size="small"
              icon={<FullscreenIcon fontSize="small" />}
              nodrag={false}
            />
          </div>
        )}
        <Box className={fillContainer ? "nt-markdown-renderer-body--fill" : undefined}>
          <MarkdownBody
            content={content}
            rehypePlugins={rehypePlugins}
            components={markdownComponents}
          />
        </Box>
      </div>

      <Dialog
        variant="fullscreen"
        open={isFullscreen}
        onClose={handleExitFullscreen}
        title={t("i18n-next119.markdown.title")}
        titleActions={
          <CopyButton
            value={content ?? ""}
            buttonSize="small"
            tooltipPlacement="bottom"
          />
        }
      >
        <Box className={fullscreenClassName}>
          <MarkdownBody
            content={content}
            rehypePlugins={rehypePlugins}
            components={markdownComponents}
          />
        </Box>
      </Dialog>
      {memoizedDocumentation}
    </>
  );
};

export default memo(MarkdownRenderer);
