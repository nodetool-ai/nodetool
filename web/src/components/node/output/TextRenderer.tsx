import React, { useMemo, useState, useCallback, memo } from "react";
import Actions from "./Actions";
import { MaybeMarkdown } from "./markdown";
import { outputClassName } from "./styles";
import { Collapse } from "../../ui_primitives";
import { ReasoningToggle } from "../../common/ReasoningToggle";
import "./TextRenderer.css";

type Props = {
  text: string;
  showActions?: boolean;
};

type Section = {
  type: "text" | "think";
  content: string;
  start: number;
  end: number;
};

const parseThinkSections = (input: string): Section[] => {
  if (!input) {
    return [];
  }
  const sections: Section[] = [];
  const regex =
    /<think>([\s\S]*?)<\/(?:redacted_thinking|think)>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    const start = match.index;
    const end = regex.lastIndex;
    const before = input.slice(lastIndex, start);
    if (before) {
      sections.push({
        type: "text",
        content: before,
        start: lastIndex,
        end: start
      });
    }
    sections.push({ type: "think", content: match[1] || "", start, end });
    lastIndex = end;
  }
  const tail = input.slice(lastIndex);
  if (tail) {
    sections.push({
      type: "text",
      content: tail,
      start: lastIndex,
      end: input.length
    });
  }
  if (sections.length === 0) {
    return [{ type: "text", content: input, start: 0, end: input.length }];
  }
  return sections;
};

const ThinkBlock: React.FC<{ content: string }> = memo(({ content }) => {
  const [open, setOpen] = useState(false);
  const handleToggle = useCallback(() => {
    setOpen((v) => !v);
  }, []);

  return (
    <div className="nt-text-think-block">
      <ReasoningToggle isOpen={open} onToggle={handleToggle} />
      <Collapse in={open} timeout="auto" unmountOnExit>
        <div className="reasoning-content nt-text-reasoning-content">
          <MaybeMarkdown text={content} />
        </div>
      </Collapse>
    </div>
  );
});

export const TextRenderer: React.FC<Props> = memo(({ text, showActions = true }) => {
  const sections = useMemo(() => parseThinkSections(text), [text]);
  if (!text) {
    return null;
  }
  return (
    <div className={outputClassName(showActions, "output value noscroll")}>
      {showActions && <Actions copyValue={text} />}
      {sections.map((s) =>
        s.type === "think" ? (
          <ThinkBlock
            key={`${s.type}-${s.start}-${s.end}`}
            content={s.content}
          />
        ) : (
          <MaybeMarkdown
            key={`${s.type}-${s.start}-${s.end}`}
            fillContainer={!showActions}
            text={s.content}
          />
        )
      )}
    </div>
  );
});

TextRenderer.displayName = "TextRenderer";
