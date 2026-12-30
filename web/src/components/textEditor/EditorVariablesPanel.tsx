import type React from "react";
import { useTranslation } from "react-i18next";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { AddOutlinedIcon as AddIcon, DataObjectIcon } from "@nodetool-ai/ui/icons";
import {
  Tooltip,
  InlineEditableText,
  activateOnKey,
  EditorButton
} from "../ui_primitives";
import type { TemplateVariable, VariableSyntax } from "./templateVariables";
import "./EditorVariablesPanel.css";

interface EditorVariablesPanelProps {
  variables: TemplateVariable[];
  /** Preview values keyed by variable name (not persisted to the graph). */
  values: Record<string, string>;
  onSetValue: (name: string, value: string) => void;
  /** Insert a `{{ name }}` token into the editor at the cursor. */
  onInsert: (name: string, syntax: VariableSyntax) => void;
  /**
   * Changes to this number pop open the inline "add variable" input — wired to
   * the toolbar's "Insert var" button.
   */
  addSignal: number;
  readOnly?: boolean;
}

const EditorVariablesPanel = ({
  variables,
  values,
  onSetValue,
  onInsert,
  addSignal,
  readOnly = false
}: EditorVariablesPanelProps) => {
  const { t } = useTranslation();
  const [editingName, setEditingName] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const unboundCount = useMemo(
    () => variables.filter((v) => !(values[v.name] ?? "").trim()).length,
    [variables, values]
  );

  // "Insert var" toolbar button bumps addSignal — open the inline add input.
  useEffect(() => {
    if (addSignal > 0 && !readOnly) {
      setAddOpen(true);
    }
  }, [addSignal, readOnly]);

  const beginEdit = useCallback((name: string) => {
    setEditingName(name);
  }, []);

  const stopEditing = useCallback((editing: boolean) => {
    if (!editing) {
      setEditingName(null);
    }
  }, []);

  const handleChipClick = useCallback(
    (
      e: React.MouseEvent | React.KeyboardEvent,
      name: string,
      syntax: VariableSyntax
    ) => {
      if (e.metaKey || e.ctrlKey) {
        onInsert(name, syntax);
        return;
      }
      if (!readOnly) {
        beginEdit(name);
      }
    },
    [onInsert, beginEdit, readOnly]
  );

  const commitAdd = useCallback(
    (name: string) => {
      onInsert(name, "double");
    },
    [onInsert]
  );

  const closeAdd = useCallback((editing: boolean) => {
    if (!editing) {
      setAddOpen(false);
    }
  }, []);

  const sanitizeVariableName = useCallback(
    (raw: string) => raw.replace(/[^\w]/g, ""),
    []
  );

  return (
    <div className="editor-variables-panel">
      <div className="variables-head">
        <div className="variables-title">
          <DataObjectIcon />
          <span>{t("i18n-next35.textEditor.variablesLabel")}</span>
          <span className="count">{variables.length}</span>
          {unboundCount > 0 && (
            <span className="unbound">
              {t("i18n-next35.textEditor.unbound", { count: unboundCount })}
            </span>
          )}
        </div>
        <span className="variables-hint">
          {t("i18n-next35.textEditor.insertHint")}
        </span>
      </div>
      <div className="variables-chips">
        {variables.map((variable) => {
          const value = values[variable.name] ?? "";
          const isUnset = !value.trim();
          const isEditing = editingName === variable.name;
          return (
            <Tooltip
              key={variable.name}
              title={t("i18n-next35.textEditor.variableTooltip", {
                name: variable.name
              })}
            >
              <div
                className={`variable-chip ${isUnset && !isEditing ? "unset" : ""}`}
                role="button"
                tabIndex={0}
                onClick={(e) =>
                  handleChipClick(e, variable.name, variable.syntax)
                }
                // Enter or Space edits the value (⌘/Ctrl+Enter inserts),
                // as a click does. Keys typed in the value field are its own.
                onKeyDown={activateOnKey((e) =>
                  handleChipClick(e, variable.name, variable.syntax)
                )}
              >
                <span className="chip-dot" />
                <span className="chip-name">{variable.name}</span>
                <InlineEditableText
                  className="chip-input"
                  value={value}
                  editing={isEditing}
                  allowEmpty
                  unstyled
                  selectOnFocus={false}
                  placeholder={t("i18n-next35.textEditor.valuePlaceholder")}
                  ariaLabel={t("i18n-next35.textEditor.valueAriaLabel", {
                    name: variable.name
                  })}
                  onEditingChange={stopEditing}
                  onCommit={(next) => onSetValue(variable.name, next)}
                >
                  <span className="chip-value">
                    {isUnset ? t("i18n-next35.textEditor.unset") : value}
                  </span>
                </InlineEditableText>
              </div>
            </Tooltip>
          );
        })}
        {!readOnly &&
          (addOpen ? (
            <div className="variable-add">
              <InlineEditableText
                className="add-input"
                value=""
                editing
                unstyled
                placeholder={t("i18n-next35.textEditor.variableNamePlaceholder")}
                ariaLabel={t("i18n-next35.textEditor.newVariableNameAriaLabel")}
                sanitize={sanitizeVariableName}
                onEditingChange={closeAdd}
                onCommit={commitAdd}
                onCancel={() => setAddOpen(false)}
              />
            </div>
          ) : (
            <EditorButton
              variant="text"
              startIcon={<AddIcon />}
              onClick={() => setAddOpen(true)}
            >
              {t("i18n-next35.textEditor.addVariable")}
            </EditorButton>
          ))}
      </div>
    </div>
  );
};

export default memo(EditorVariablesPanel);
