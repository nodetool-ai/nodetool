import React from "react";
import { createRoot } from "react-dom/client";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import {
  createJsScriptInstance,
  JsScriptEditor
} from "@nodetool-ai/jsscript-editor";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import {
  Caption,
  FlexColumn,
  SPACING,
  ThemeNodetool,
  ThemeRoot
} from "@nodetool-ai/ui";

export const host = createMemoryHost();
export const { id } = await host.jsScripts.create({
  name: "The answer",
  projectId: host.projectId,
  document: {
    ...emptyJsScriptDocument(),
    description: "Send a number to the answer output.",
    code: 'output("answer", 42);',
    outputs: [{ name: "answer", type: "int" }]
  }
});

export function openEditor(mount: HTMLElement, language: string) {
  const instance = createJsScriptInstance();
  const root = createRoot(mount);
  root.render(
    <ThemeRoot theme={ThemeNodetool}>
      <FlexColumn sx={{ height: "100dvh", minWidth: 0 }}>
        <Caption sx={{ p: SPACING.sm }}>
          This example saves changes in memory. Reloading resets the script.
        </Caption>
        <FlexColumn sx={{ flex: 1, minHeight: 0 }}>
          <JsScriptEditor
            host={host}
            instance={instance}
            documentId={id}
            language={language}
          />
        </FlexColumn>
      </FlexColumn>
    </ThemeRoot>
  );
  return { instance, close: () => root.unmount() };
}

const container = document.getElementById("editor");
if (!container) {
  throw new Error("Missing editor container");
}
export const mount = container;
export const editor = openEditor(mount, new URLSearchParams(location.search).get("lang") || "en");
