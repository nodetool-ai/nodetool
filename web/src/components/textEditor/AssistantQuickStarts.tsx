import type React from "react";
import { memo } from "react";
import { AutoAwesomeIcon, AutoFixHighIcon, DataObjectIcon, NotesIcon, ArticleOutlinedIcon, ChevronRightIcon } from "@nodetool-ai/ui/icons";
import { useTranslation } from "react-i18next";
import "./AssistantQuickStarts.css";

interface QuickStart {
  icon: React.ReactNode;
  label: string;
  prompt: string;
}

interface AssistantQuickStartsProps {
  propertyName: string;
  onQuickStart: (prompt: string) => void;
}

const buildQuickStarts = (
  propertyName: string,
  t: (key: string) => string
): QuickStart[] => {
  const target = `the "${propertyName}" value`;
  return [
    {
      icon: <AutoFixHighIcon />,
      label: t("i18n-next113.textEditor.draftPrompt"),
      prompt: `Draft ${target} from scratch. Ask me about the goal and audience if you need to, then write a clear, well-structured prompt.`
    },
    {
      icon: <DataObjectIcon />,
      label: t("i18n-next113.textEditor.addInputVariables"),
      prompt: `Rewrite ${target} to use {{ variable }} placeholders for the key inputs so it works as a reusable template.`
    },
    {
      icon: <NotesIcon />,
      label: t("i18n-next113.textEditor.makeConcise"),
      prompt: `Make ${target} more concise without losing any important instructions or constraints.`
    },
    {
      icon: <ArticleOutlinedIcon />,
      label: t("i18n-next113.textEditor.addSystemRoleSections"),
      prompt: `Restructure ${target} with a clear system role and labeled sections (context, task, constraints, output format).`
    }
  ];
};

const AssistantQuickStarts = ({
  propertyName,
  onQuickStart
}: AssistantQuickStartsProps) => {
  const { t } = useTranslation();
  const quickStarts = buildQuickStarts(propertyName, t);

  return (
    <div className="assistant-quick-starts">
      <div className="hero">
        <div className="hero-badge">
          <AutoAwesomeIcon />
        </div>
        <h3 className="hero-title">{t("i18n-next113.textEditor.writeWithAI")}</h3>
        <p className="hero-text">
          {t("i18n-next113.textEditor.describePrompt")}
        </p>
      </div>
      <span className="quick-label">{t("i18n-next113.textEditor.quickStarts")}</span>
      <div className="quick-list">
        {quickStarts.map((item) => (
          <button
            key={item.label}
            type="button"
            className="quick-item"
            onClick={() => onQuickStart(item.prompt)}
          >
            <span className="quick-icon">{item.icon}</span>
            <span className="quick-text">{item.label}</span>
            <span className="quick-arrow">
              <ChevronRightIcon />
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};

export default memo(AssistantQuickStarts);
