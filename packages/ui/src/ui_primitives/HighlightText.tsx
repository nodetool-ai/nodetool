import { memo, useMemo } from "react";
import { joinClassNames } from "./Box.js";

export interface HighlightTextProps {
  text: string;
  query: string | null;
  className?: string;
  matchStyle?: "primary" | "underline";
  isBulletList?: boolean;
}

interface TextPart {
  text: string;
  match: boolean;
}

const EMPTY_PARTS: TextPart[] = [];

/**
 * Tokenize text by splitting on the query string
 * Returns an array of text parts with match indicators
 */
const tokenize = (text: string, query: string | null): TextPart[] => {
  if (!query || query.trim() === "") {
    return [{ text, match: false }];
  }

  try {
    const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(${escapedQuery})`, "gi");

    const parts = text.split(re).filter(Boolean);

    return parts.map((part) => {
      const matches = re.test(part);
      // Reset lastIndex — the /g regex is reused across parts and keeps state.
      re.lastIndex = 0;
      return {
        text: part,
        match: matches
      };
    });
  } catch (error) {
    console.warn("Tokenize error:", error);
    return [{ text, match: false }];
  }
};

/**
 * Format text as bullet list if needed
 */
const formatBulletList = (text: string): string[] =>
  text.split("\n").filter((line) => line.trim());

/**
 * HighlightText component that safely highlights matching text
 * Uses React components instead of dangerouslySetInnerHTML
 */
export const HighlightText = memo<HighlightTextProps>(
  ({ text, query, className, matchStyle = "primary", isBulletList = false }) => {
    const parts = useMemo(
      () => (isBulletList ? EMPTY_PARTS : tokenize(text, query)),
      [text, query, isBulletList]
    );

    const lines = useMemo(
      () =>
        isBulletList
          ? formatBulletList(text).map((line) => ({
              line,
              parts: tokenize(line, query)
            }))
          : null,
      [text, query, isBulletList]
    );

    if (lines) {
      return (
        <ul
          className={joinClassNames(
            "nt-highlight-text nt-highlight-text--list",
            `nt-highlight-text--${matchStyle}`,
            className
          )}
        >
          {lines.map(({ line, parts: lineParts }, lineIndex) => (
            <li key={`${line}-${lineIndex}`}>
              {lineParts.map((part, partIndex) =>
                part.match ? (
                  <span
                    key={`${lineIndex}-${partIndex}-${part.text}`}
                    className="nt-highlight-text__match highlight-match"
                  >
                    {part.text}
                  </span>
                ) : (
                  <span key={`${lineIndex}-${partIndex}-${part.text}`}>
                    {part.text}
                  </span>
                )
              )}
            </li>
          ))}
        </ul>
      );
    }

    return (
      <span
        className={joinClassNames(
          "nt-highlight-text",
          `nt-highlight-text--${matchStyle}`,
          className
        )}
      >
        {parts.map((part, index) =>
          part.match ? (
            <span
              key={`${index}-${part.text}`}
              className="nt-highlight-text__match highlight-match"
            >
              {part.text}
            </span>
          ) : (
            <span key={`${index}-${part.text}`}>{part.text}</span>
          )
        )}
      </span>
    );
  }
);

HighlightText.displayName = "HighlightText";
