import { memo } from "react";
import { useTranslation } from "react-i18next";
import { Chip, StatusBar } from "../ui_primitives";
import { LockIcon } from "@nodetool-ai/ui/icons";
import "./EditorStatusBar.css";

interface EditorStatusBarProps {
  text: string;
  readOnly?: boolean;
  /** Number of template variables detected in the document. */
  varCount?: number;
  /** Active editor language label (e.g. "Plain Text"). */
  languageLabel?: string;
  /** Current cursor position (1-based). Shown when available. */
  cursor?: { line: number; column: number } | null;
  /** Indent size in spaces, shown as "Spaces: n". */
  indentSize?: number;
  /** Character encoding label. */
  encoding?: string;
}

const EditorStatusBar = ({
  text,
  readOnly = false,
  varCount,
  languageLabel,
  cursor,
  indentSize = 2,
  encoding = "UTF-8"
}: EditorStatusBarProps) => {
  const { t, i18n } = useTranslation("translation", { keyPrefix: "screen_scripts_text" });
  const numberFormat = new Intl.NumberFormat(i18n.resolvedLanguage);

  const wordCount = text.trim() === "" ? 0 : text.trim().split(/\s+/).length;
  const charCount = text.length;
  const lineCount = text === "" ? 1 : text.split("\n").length;

  return (
    <StatusBar
      className="editor-status-bar nt-web-editor-status-bar-dce05c-sx-1 nt-web-editor-status-bar-dce05c-styles"
     
     
    >
      <div className="stats">
        <div className="stat-item">
          <span className="label">{t("textEditor.words")}</span>
          <span className="value">{numberFormat.format(wordCount)}</span>
        </div>
        <span className="stat-dot" />
        <div className="stat-item">
          <span className="label">{t("textEditor.characters")}</span>
          <span className="value">{numberFormat.format(charCount)}</span>
        </div>
        <span className="stat-dot" />
        <div className="stat-item">
          <span className="label">{t("textEditor.lines")}</span>
          <span className="value">{numberFormat.format(lineCount)}</span>
        </div>
        {varCount !== undefined && (
          <>
            <span className="stat-dot" />
            <div className="stat-item">
              <span className="label">{t("textEditor.variablesShort")}</span>
              <span className="value">{numberFormat.format(varCount)}</span>
            </div>
          </>
        )}
      </div>
      <div className="status-info">
        {readOnly && (
          <Chip
            compact
            color="warning"
            icon={<LockIcon />}
            label={t("textEditor.readOnly")}
          />
        )}
        {cursor && (
          <span className="info-item">
            {t("textEditor.cursorPosition", {
              line: numberFormat.format(cursor.line),
              column: numberFormat.format(cursor.column)
            })}
          </span>
        )}
        {languageLabel && <span className="info-item">{languageLabel}</span>}
        <span className="info-item">
          {t("textEditor.spaces", { count: indentSize })}
        </span>
        <span className="info-item">{encoding}</span>
      </div>
    </StatusBar>
  );
};

export default memo(EditorStatusBar);
