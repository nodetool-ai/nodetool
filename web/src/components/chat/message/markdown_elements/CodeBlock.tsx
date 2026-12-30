import React, { useCallback, useMemo, memo } from "react";
import { useTranslation } from "react-i18next";
import Prism from "../../../../prismCore";
import "../../../../prismGlobal";
import DOMPurify from "dompurify";
import { CopyButton, FlexRow, SPACING, EditorButton } from "../../../ui_primitives";
import { useIsDarkMode } from "../../../../hooks/useIsDarkMode";
import {
  CodeThemeColors,
  oneDarkColors,
  oneLightColors
} from "./codeBlockColors";
import isEqual from "../../../../utils/isEqual";
import { isString } from "../../../../utils/typePredicates";
import "./CodeBlock.css";

export interface CodeBlockProps
  extends React.ComponentPropsWithoutRef<"code"> {
  node?: unknown;
  inline?: boolean;
  _isFromPre?: boolean;
  onInsert?: (text: string, language?: string) => void;
}

const codeThemeVars = (colors: CodeThemeColors): React.CSSProperties =>
  ({
    "--nt-code-bg": colors.background,
    "--nt-code-fg": colors.foreground,
    "--nt-code-comment": colors.comment,
    "--nt-code-keyword": colors.keyword,
    "--nt-code-tag": colors.tag,
    "--nt-code-string": colors.string,
    "--nt-code-number": colors.number,
    "--nt-code-function": colors.function,
    "--nt-code-url": colors.url
  }) as React.CSSProperties;

const darkContentStyle = codeThemeVars(oneDarkColors);
const lightContentStyle = codeThemeVars(oneLightColors);

/** Languages that may carry a whole SVG document as the block body. */
const SVG_BLOCK_LANGUAGES = new Set(["svg", "xml", "html", "plaintext"]);

/**
 * Returns the `<svg>…</svg>` document when the block body is an SVG,
 * after stripping a BOM, XML declaration, or SVG doctype. Returns null
 * when the block is not an SVG document.
 */
function extractSvgDocument(source: string): string | null {
  const trimmed = source.trim().replace(/^\uFEFF/, "");
  if (!trimmed) {
    return null;
  }
  const body = trimmed
    .replace(/^<\?xml\b[\s\S]*?\?>\s*/i, "")
    .replace(/^<!DOCTYPE\s+svg\b[\s\S]*?>\s*/i, "");
  if (!/^<svg(\s|>|\/)/i.test(body)) {
    return null;
  }
  return body;
}

function parseSvgLength(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || /[%a-z]/i.test(trimmed.replace(/px$/i, ""))) {
    return null;
  }
  const n = parseFloat(trimmed);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * ViewBox-only SVGs default to 300×150 as a replaced element, which clips
 * tall drawings. Pin width to the column and set aspect-ratio from the
 * document so the frame is as tall as the graphic.
 */
function sizeSvgToFrame(clean: string): string {
  if (typeof DOMParser === "undefined") {
    return clean;
  }
  const doc = new DOMParser().parseFromString(clean, "image/svg+xml");
  const svg = doc.documentElement;
  if (!svg || svg.localName.toLowerCase() !== "svg") {
    return clean;
  }
  if (svg.getElementsByTagName("parsererror").length > 0) {
    return clean;
  }

  let width = parseSvgLength(svg.getAttribute("width"));
  let height = parseSvgLength(svg.getAttribute("height"));
  const parts = svg.getAttribute("viewBox")?.trim().split(/[\s,]+/).filter(Boolean);
  if (parts && parts.length === 4) {
    const viewWidth = parseFloat(parts[2]);
    const viewHeight = parseFloat(parts[3]);
    if (viewWidth > 0 && viewHeight > 0 && !(width && height)) {
      width = viewWidth;
      height = viewHeight;
    }
  }
  if (!width || !height) {
    return clean;
  }

  svg.removeAttribute("width");
  svg.removeAttribute("height");
  const frameStyle = `width:100%;height:auto;aspect-ratio:${width} / ${height}`;
  const prior = svg.getAttribute("style")?.trim() ?? "";
  svg.setAttribute(
    "style",
    prior ? `${prior}${prior.endsWith(";") ? "" : ";"}${frameStyle}` : frameStyle
  );
  return new XMLSerializer().serializeToString(svg);
}

function sanitizeSvgDocument(source: string): string | null {
  const extracted = extractSvgDocument(source);
  if (!extracted) {
    return null;
  }
  const clean = DOMPurify.sanitize(extracted, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["script", "foreignObject"],
    KEEP_CONTENT: false
  });
  if (!isString(clean) || !/<svg(\s|>|\/)/i.test(clean)) {
    return null;
  }
  return sizeSvgToFrame(clean);
}

export const CodeBlock: React.FC<CodeBlockProps> = memo(({
  node: _node,
  inline,
  className,
  children,
  _isFromPre,
  onInsert,
  ...props
}) => {
  const { t } = useTranslation();
  const codeContent = String(children).trimEnd();
  const match = /language-(\w+)/.exec(className || "");
  const isDarkMode = useIsDarkMode();
  const handleInsert = useCallback(() => {
    if (onInsert != null) {
      const language = match ? match[1] : undefined;
      onInsert(codeContent, language);
    }
  }, [onInsert, codeContent, match]);

  let renderAsBlock = false;

  if (inline === false) {
    // This is a Markdown fenced code block. ReactMarkdown sets inline:false.
    renderAsBlock = true;
  } else if (_isFromPre === true) {
    // Code block explicitly signaled by our custom PreRenderer
    renderAsBlock = true;
  } else if (inline === undefined && match != null) {
    // Standalone HTML <code> tag with a language class, not inside a <pre>
    // (e.g., <code class="language-js">...</code> in raw HTML)
    renderAsBlock = true;
  }
  // If inline === true (Markdown `inline code`), renderAsBlock remains false.

  // Prism grammar keys are lowercase; normalize so `language-JS` still
  // highlights. The header keeps displaying the original casing.
  const language = (match ? match[1] : "plaintext").toLowerCase();

  const svgMarkup = useMemo(() => {
    if (!renderAsBlock || !SVG_BLOCK_LANGUAGES.has(language)) {
      return null;
    }
    return sanitizeSvgDocument(codeContent);
  }, [renderAsBlock, language, codeContent]);

  const highlightedHtml = useMemo(() => {
    if (!renderAsBlock || svgMarkup) {
      return null;
    }
    const grammar = Prism.languages[language];
    if (!grammar) {
      return null;
    }
    try {
      return DOMPurify.sanitize(
        Prism.highlight(codeContent, grammar, language)
      );
    } catch {
      // Prism highlighting failed — fall back to plain text
      return null;
    }
  }, [renderAsBlock, svgMarkup, language, codeContent]);

  if (renderAsBlock) {
    return (
      <div className="code-block-container nt-web-code-block-da02cb-css-styles">
        <div className="code-block-header">
          <span className="code-block-language">{match ? match[1] : ""}</span>
          <FlexRow gap={SPACING.md} align="center">
            {onInsert != null && (
              <EditorButton variant="outlined" onClick={handleInsert}>
                {t("i18n-next108.codeBlock.insertIntoEditor")}
              </EditorButton>
            )}
            <CopyButton value={codeContent} />
          </FlexRow>
        </div>
        {svgMarkup ? (
          <div
            className="svg-preview nt-web-code-block-da02cb-svg-preview-styles"
           
            data-testid="svg-preview"
            dangerouslySetInnerHTML={{ __html: svgMarkup }}
          />
        ) : (
          <div
            {...props}
            className="code-block-content"
            style={{ ...(isDarkMode ? darkContentStyle : lightContentStyle), ...props.style }}
          >
            {highlightedHtml !== null ? (
              <code
                className={`language-${language}`}
                dangerouslySetInnerHTML={{ __html: highlightedHtml }}
              />
            ) : (
              <code className={`language-${language}`}>{codeContent}</code>
            )}
          </div>
        )}
      </div>
    );
  } else {
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  }
}, isEqual);

CodeBlock.displayName = "CodeBlock";
