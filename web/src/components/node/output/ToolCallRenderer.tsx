import React, { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import Prism from "../../../prismCore";
import "prismjs/components/prism-json";
import DOMPurify from "dompurify";
import type { Chunk } from "../../../stores/ApiTypes";
import { isObjectLike, isString } from "../../../utils/typePredicates";
import "./ToolCallRenderer.css";

type Props = {
  chunk: Chunk;
};

const stringifyArgs = (args: unknown): string => {
  try {
    return JSON.stringify(args ?? {}, null, 2);
  } catch {
    return String(args);
  }
};

const summarizeArgs = (args: unknown): string => {
  if (!args || !isObjectLike(args)) return "";
  const keys = Object.keys(args as Record<string, unknown>);
  if (keys.length === 0) return "()";
  if (keys.length <= 3) return `(${keys.join(", ")})`;
  return `(${keys.slice(0, 3).join(", ")}, +${keys.length - 3})`;
};

export const ToolCallRenderer: React.FC<Props> = memo(({ chunk }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const [open, setOpen] = useState(false);

  const meta = chunk.content_metadata ?? {};
  const toolName =
    isString(meta.tool_name)
      ? meta.tool_name
      : isString(chunk.content)
        ? chunk.content.split("(")[0] || "tool"
        : "tool";
  const toolCallId =
    isString(meta.tool_call_id) ? meta.tool_call_id : "";
  const args = "args" in meta ? meta.args : undefined;

  const argsJson = useMemo(() => stringifyArgs(args), [args]);
  const highlightedArgs = useMemo(() => {
    try {
      const html = Prism.highlight(argsJson, Prism.languages.json, "json");
      return DOMPurify.sanitize(html);
    } catch {
      return DOMPurify.sanitize(argsJson);
    }
  }, [argsJson]);

  return (
    <div className="tool-call nt-web-tool-call-renderer-ef1e6e-tool-call-styles">
      <div
        className="header"
        onClick={() => setOpen((v) => !v)}
        role="button"
        aria-expanded={open}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
      >
        <span className="badge">{t("i18n-next37.toolCallRenderer.tool")}</span>
        <span className="name">{toolName}</span>
        {!open && (
          <span style={{ color: theme.vars.palette.grey[400] }}>
            {summarizeArgs(args)}
          </span>
        )}
        {toolCallId && (
          <span className="id" title={toolCallId}>
            {toolCallId.length > 12 ? `${toolCallId.slice(0, 8)}…` : toolCallId}
          </span>
        )}
        <span className={`caret${open ? " open" : ""}`}>›</span>
      </div>
      {open && (
        <pre
          className="args"
          dangerouslySetInnerHTML={{ __html: highlightedArgs }}
        />
      )}
    </div>
  );
});

ToolCallRenderer.displayName = "ToolCallRenderer";
