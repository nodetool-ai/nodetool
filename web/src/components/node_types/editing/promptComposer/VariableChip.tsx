import React from "react";
import { useTranslation } from "react-i18next";

import { usePromptComposerContext } from "./promptComposerContext";
import "./VariableChip.css";

export const VariableChip: React.FC<{ expr: string }> = ({ expr }) => {
  const { t } = useTranslation();
  const { knownVariables, graphVariables } = usePromptComposerContext();
  // The leading identifier (before any filter) is the variable name.
  const name = expr.split("|")[0].trim();
  const isInput = knownVariables.has(name);
  const isGraphVariable = graphVariables.has(name);
  const known = isInput || isGraphVariable;
  const title = known
    ? isGraphVariable && !isInput
      ? t("i18n-next81.promptComposer.graphVariableTitle", { name })
      : t("i18n-next81.promptComposer.variableTitle", { name })
    : t("i18n-next81.promptComposer.missingInputTitle", { name });
  return (
    <span
      className="prompt-variable-chip nodrag"
      data-known={known ? "true" : undefined}
      contentEditable={false}
      title={title}
    >
      {expr}
    </span>
  );
};
