/**
 * Prompts for one value per declared input before a run. Each port uses the
 * same typed property widget a mini-app InputNode uses, via
 * WorkflowInputControl. Types with no widget (`list`, `dict`, `any`) stay as
 * JSON text — a value that does not parse is passed as the literal string.
 *
 * A body that reads its inputs with `stream` takes a whole stream per handle
 * rather than one value, so each field is then a JSON array of the items to
 * stage — the run pulls them one at a time, as it would from an upstream node.
 */
import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Dialog,
  FlexColumn,
  Text,
  TextInput,
  SPACING
} from "../../components/ui_primitives";
import { EditorUiProvider } from "../../components/editor_ui";
import { NodeContext } from "../../contexts/NodeContext";
import { createNodeStore } from "../../stores/NodeStore";
import { WorkflowInputControl } from "../../components/appbuilder/puck/WorkflowInputWidget";
import { isJsonScriptPortType } from "../../components/appbuilder/inputKinds";
import {
  createPropertyForInput,
  resolveInputValue
} from "../../components/appbuilder/inputProperty";
import { workflowInputForScriptPort } from "../../components/appbuilder/workflowIO";
import type { JsScriptPort } from "@nodetool-ai/jsscript-editor/store";

/** What the dialog hands back: buffered values, or items staged per handle. */
export interface JsScriptRunRequest {
  inputs: Record<string, unknown>;
  inputStreams?: Record<string, unknown[]>;
}

interface JsScriptRunDialogProps {
  open: boolean;
  inputs: readonly JsScriptPort[];
  /** True when the body reads its inputs with `stream`. */
  streaming?: boolean;
  onClose: () => void;
  onRun: (request: JsScriptRunRequest) => void;
}

/** A value round-trippable through `JSON.parse`/`JSON.stringify`. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** JSON when it parses, the raw string otherwise. An empty field is `null`. */
const parseInputValue = (raw: string): JsonValue => {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return raw;
  }
};

/** The staged items for one handle: a JSON array, or one item as a single. */
export const parseStagedItems = (raw: string): unknown[] => {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  const value = parseInputValue(trimmed);
  return Array.isArray(value) ? value : [value];
};

/** Empty store so integer/audio property widgets can call useNodes. */
let emptyStore: ReturnType<typeof createNodeStore> | null = null;
const getEmptyStore = () => {
  if (!emptyStore) {
    emptyStore = createNodeStore();
  }
  return emptyStore;
};

/**
 * A text input takes several lines, since a script's text often spans
 * paragraphs and a one-line field dropped the line breaks of pasted text.
 */
const runDialogInput = (port: JsScriptPort) => {
  const input = workflowInputForScriptPort(port);
  return input.kind === "string" ? { ...input, multiline: true } : input;
};

const usesJsonField = (port: JsScriptPort, streaming: boolean): boolean =>
  streaming || isJsonScriptPortType(port.type);

const fallbackForPort = (port: JsScriptPort) => {
  const input = workflowInputForScriptPort(port);
  const property = createPropertyForInput(input);
  const resolved = resolveInputValue(input, property, undefined);
  if (resolved !== undefined) return resolved;
  if (input.kind === "integer" || input.kind === "float") return 0;
  return null;
};

const JsonPortField = ({
  port,
  streaming,
  value,
  onChange
}: {
  port: JsScriptPort;
  streaming: boolean;
  value: string;
  onChange: (raw: string) => void;
}) => {
  const { t } = useTranslation("translation", { keyPrefix: "screen_scripts_js" });
  return <TextInput
    label={t("runDialog.portLabel", { name: port.name, type: port.type, stream: streaming ? t("runDialog.streamOf") : "" })}
    size="small"
    value={value}
    onChange={(event) => onChange(event.target.value)}
  />;
};

const JsScriptRunDialog = ({
  open,
  inputs,
  streaming = false,
  onClose,
  onRun
}: JsScriptRunDialogProps) => {
  const { t } = useTranslation("translation", { keyPrefix: "screen_scripts_js" });
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [jsonDrafts, setJsonDrafts] = useState<Record<string, string>>({});

  const request = useMemo<JsScriptRunRequest>(() => {
    if (streaming) {
      const staged: Record<string, unknown[]> = {};
      for (const port of inputs) {
        staged[port.name] = parseStagedItems(jsonDrafts[port.name] ?? "");
      }
      return { inputs: {}, inputStreams: staged };
    }
    const bag: Record<string, unknown> = {};
    for (const port of inputs) {
      if (isJsonScriptPortType(port.type)) {
        bag[port.name] = parseInputValue(jsonDrafts[port.name] ?? "");
      } else if (values[port.name] !== undefined) {
        bag[port.name] = values[port.name];
      } else {
        bag[port.name] = fallbackForPort(port);
      }
    }
    return { inputs: bag };
  }, [inputs, streaming, values, jsonDrafts]);

  const handleRun = useCallback(() => {
    onRun(request);
    onClose();
  }, [request, onClose, onRun]);

  const store = useMemo(() => getEmptyStore(), []);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("runDialog.title")}
      fullWidth
      maxWidth="sm"
      onConfirm={handleRun}
      confirmText={t("actions.run")}
    >
      <NodeContext.Provider value={store}>
        <EditorUiProvider scope="inspector">
          <FlexColumn gap={SPACING.md}>
            {inputs.length === 0 ? (
              <Text size="small" color="secondary">
                {t("runDialog.noInputs")}
              </Text>
            ) : (
              <>
                <Text size="small" color="secondary">
                  {streaming
                    ? t("runDialog.streamHelp")
                    : t("runDialog.inputHelp")}
                </Text>
                {inputs.map((port) =>
                  usesJsonField(port, streaming) ? (
                    <JsonPortField
                      key={port.name}
                      port={port}
                      streaming={streaming}
                      value={jsonDrafts[port.name] ?? ""}
                      onChange={(raw) =>
                        setJsonDrafts((current) => ({
                          ...current,
                          [port.name]: raw
                        }))
                      }
                    />
                  ) : (
                    <WorkflowInputControl
                      key={port.name}
                      input={runDialogInput(port)}
                      value={
                        values[port.name] !== undefined
                          ? values[port.name]
                          : fallbackForPort(port)
                      }
                      onValue={(next) =>
                        setValues((current) => ({
                          ...current,
                          [port.name]: next
                        }))
                      }
                    />
                  )
                )}
              </>
            )}
          </FlexColumn>
        </EditorUiProvider>
      </NodeContext.Provider>
    </Dialog>
  );
};

export default memo(JsScriptRunDialog);
