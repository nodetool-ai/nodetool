import { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNodes } from "../../contexts/NodeContext";
import { CloseOutlinedIcon as CloseIcon } from "@nodetool-ai/ui/icons";
import { CountBadge, SPACING, Tooltip } from "../ui_primitives";
import { isImeComposing } from "../../utils/ime";
import "./EditableTitle.css";

interface EditableTitleProps {
  nodeId: string;
  title: string;
}

// Quiet entrance: fade only, so notes appear without drawing the eye.
// Match a single emoji: keycap (#/*/digit + optional VS16 + U+20E3), flag (two
// regional indicators), or a pictographic base plus any ZWJ sequence, skin-tone
// modifiers and variation selectors. Color-emoji glyphs ignore CSS `color`, so
// each match is wrapped to be desaturated (see .note-emoji).
const EMOJI =
  /[#*0-9]\uFE0F?\u20E3|\p{RI}\p{RI}|\p{Extended_Pictographic}(?:\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F)*/u;
const EMOJI_SPLIT = new RegExp(`(${EMOJI.source})`, "gu");

// A standalone digit keycap emoji (digit + keycap). These read as step indices
// in the example notes, so we promote them to a clean numbered badge. The #
// and * keycaps are not numbers and stay emoji.
const KEYCAP = /^[0-9]\uFE0F?\u20E3$/u;

// A neutral index, not an alert: the note's own muted colors.
const STEP_BADGE_SX = {
  mr: SPACING.sm,
  bgcolor: "grey.700",
  color: "grey.100"
} as const;

// Split the title into runs: keycap markers become crisp step badges, other
// emoji are desaturated so their native colors don't clash, and plain text is
// left untouched. Keeps notes legible and on-theme.
function renderTitleText(title: string, stepLabel: (step: number) => string) {
  return title
    .split(EMOJI_SPLIT)
    .filter((part) => part !== "")
    .map((part, i) => {
      if (KEYCAP.test(part)) {
        const step = Number(part.replace(/[\uFE0F\u20E3]/gu, ""));
        return (
          <CountBadge
            key={i}
            className="step-badge"
            count={step}
            showZero
            size="small"
            ariaLabel={stepLabel(step)}
            sx={STEP_BADGE_SX}
          />
        );
      }
      if (EMOJI.test(part)) {
        return (
          <span key={i} className="note-emoji">
            {part}
          </span>
        );
      }
      return <span key={i}>{part}</span>;
    });
}

const EditableTitle = memo(function EditableTitle({
  nodeId,
  title
}: EditableTitleProps) {
  const [isEditing, setIsEditing] = useState(false);
  const { t } = useTranslation();
  const updateNodeData = useNodes((state) => state.updateNodeData);
  const handleDoubleClick = useCallback(() => {
    setIsEditing(true);
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      e.currentTarget.style.height = "auto";
      e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`;

      if (e.key === "Enter" && !e.shiftKey && !isImeComposing(e)) {
        if (e.currentTarget.value !== title) {
          updateNodeData(nodeId, { title: e.currentTarget.value });
        }
        setIsEditing(false);
      } else if (e.key === "Escape") {
        setIsEditing(false);
      }
    },
    [nodeId, title, updateNodeData]
  );

  const handleInput = useCallback((e: React.FormEvent<HTMLTextAreaElement>) => {
    e.currentTarget.style.height = "auto";
    e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`;
  }, []);

  const handleRemoveTitle = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    updateNodeData(nodeId, { title: "" });
  }, [nodeId, updateNodeData]);

  const handleBlur = useCallback(
    (e: React.FocusEvent<HTMLTextAreaElement>) => {
      if (e.currentTarget.value !== title) {
        updateNodeData(nodeId, { title: e.currentTarget.value });
      }
      setIsEditing(false);
    },
    [nodeId, title, updateNodeData]
  );

  return (
    <div
      className="title-container nt-web-editable-title-4d9236-styles"
     
      onDoubleClick={handleDoubleClick}
    >
      {isEditing ? (
        <textarea
          defaultValue={title}
          autoFocus
          aria-label={t("i18n-next36.nodeEditor.editableTitle.noteText")}
          placeholder={t("i18n-next36.nodeEditor.editableTitle.addNotePlaceholder")}
          onKeyDown={handleKeyDown}
          onInput={handleInput}
          onBlur={handleBlur}
          style={{ overflow: "hidden", resize: "none" }}
        />
      ) : (
        <>
          <div className="title">
            {renderTitleText(title, (step) =>
              t("i18n-next36.nodeEditor.editableTitle.step", { step })
            )}
          </div>
          <Tooltip
            title={t("i18n-next36.nodeEditor.editableTitle.deleteNote")}
            describeChild
          >
            <button
              type="button"
              className="remove-title"
              onClick={handleRemoveTitle}
              aria-label={t("i18n-next36.nodeEditor.editableTitle.deleteNote")}
            >
              <CloseIcon className="icon" />
            </button>
          </Tooltip>
        </>
      )}
    </div>
  );
});

export default memo(EditableTitle, (prevProps, nextProps) => {
  return prevProps.nodeId === nextProps.nodeId && prevProps.title === nextProps.title;
});
