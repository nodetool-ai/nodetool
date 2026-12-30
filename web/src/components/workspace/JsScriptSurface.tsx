/** @jsxImportSource @emotion/react */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { useMediaQuery } from "@mui/material";
import CodeIcon from "@mui/icons-material/Code";
import TerminalIcon from "@mui/icons-material/Terminal";
import TuneIcon from "@mui/icons-material/Tune";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";

import {
  useWorkspaceTabsStore,
  type WorkspaceTab,
  type WorkspaceTabMode
} from "../../stores/WorkspaceTabsStore";
import {
  useJsScriptName,
  useJsScriptStore
} from "@nodetool-ai/jsscript-editor/store";
import {
  JsScriptEditor,
  createJsScriptInstance,
  type JsScriptViewProps
} from "@nodetool-ai/jsscript-editor";
import { editorHostKey } from "@nodetool-ai/editor-kit/host";
import { useJsScriptBindings } from "../../editor_host/jsScript/useJsScriptBindings";
import { useWebEditorHost } from "../../editor_host/webEditorHost";
import { toggleCommandMenuFromShortcut } from "../menus/commandMenuShortcut";
import { useCloudWindowJsScriptDrafts } from "../../editor_host/jsScript/useCloudWindowJsScriptDrafts";
import { useJsScriptAgentBridge } from "../../editor_host/jsScript/useJsScriptAgentBridge";
import { useDocumentUndoShortcuts } from "../../hooks/useDocumentUndoShortcuts";
import {
  Box,
  ConflictBanner,
  FlexColumn,
  FlexRow,
  SPACING,
  TabGroup,
  ToolbarIconButton,
  AssistantToggle
} from "../ui_primitives";
import { useDocumentConflicts } from "../../hooks/useDocumentConflicts";
import JsScriptEditorPane from "@nodetool-ai/jsscript-editor/JsScriptEditorPane";
import JsScriptSettingsPanel from "@nodetool-ai/jsscript-editor/JsScriptSettingsPanel";
import JsScriptAgentPanel from "../../editor_host/jsScript/JsScriptAgentPanel";
import JsScriptRunConsole from "../../editor_host/jsScript/JsScriptRunConsole";
import type { JsScriptRunRequest } from "../../editor_host/jsScript/JsScriptRunDialog";
import ResizableSideDock from "../chat/assistant/ResizableSideDock";
import DocumentLoadStatus from "./DocumentLoadStatus";
import { WithDocumentBar, useDocumentBarHost } from "./documentBarParts";

interface JsScriptSurfaceProps {
  refId: string;
  mode: WorkspaceTabMode;
  /** Whether this tab is the focused one. Not used by the agent bridge, which
   * registers every open script by id. */
  active: boolean;
  /** The workspace tab, whose document bar tops the surface. */
  tab: WorkspaceTab;
}

type DockTab = "settings" | "assistant";
type MobilePane = "code" | "console" | "settings" | "assistant";

const DOCK_WIDTH = 340;
const CONSOLE_HEIGHT = 220;

const MOBILE_PANES: readonly MobilePane[] = [
  "code",
  "console",
  "settings",
  "assistant"
];

const isMobilePane = (value: string): value is MobilePane =>
  MOBILE_PANES.some((pane) => pane === value);

const WorkspaceContext = createContext<JsScriptSurfaceProps | null>(null);

/** Keep the same editor instance and Monaco model across workspace pane changes. */
function JsScriptSurface(props: JsScriptSurfaceProps) {
  const owner = editorHostKey(useWebEditorHost(), props.refId);
  return <WorkspaceEditor key={owner} {...props} />;
}

function WorkspaceEditor(props: JsScriptSurfaceProps) {
  const { refId, mode } = props;
  const [instance] = useState(createJsScriptInstance);
  const bindings = useJsScriptBindings(refId, instance, mode === "view");
  return (
    <WorkspaceContext.Provider value={props}>
      <JsScriptEditor
        {...bindings}
        documentId={refId}
        instance={instance}
        slots={{ layout: WorkspaceLayout }}
      />
    </WorkspaceContext.Provider>
  );
}

function WorkspaceLayout({
  documentId: refId,
  loadState,
  instance,
  readOnly
}: JsScriptViewProps) {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) {
    throw new Error("Missing JS script workspace.");
  }
  const { active, tab } = workspace;
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const undo = useJsScriptStore((state) => state.undo);
  const redo = useJsScriptStore((state) => state.redo);
  const setTabTitle = useWorkspaceTabsStore((state) => state.setTitle);
  const name = useJsScriptName(refId);
  const [dockTab, setDockTab] = useState<DockTab | null>("settings");
  const [mobilePane, setMobilePane] = useState<MobilePane>("code");
  const mobileTabs = [
    {
      value: "code",
      label: t("i18n-next51.jsScript.code"),
      icon: <CodeIcon />
    },
    {
      value: "console",
      label: t("i18n-next51.jsScript.run"),
      icon: <TerminalIcon />
    },
    {
      value: "settings",
      label: t("i18n-next51.jsScript.script"),
      icon: <TuneIcon />
    },
    {
      value: "assistant",
      label: t("i18n-next51.jsScript.assistant"),
      icon: <AutoAwesomeIcon />
    }
  ];

  useCloudWindowJsScriptDrafts(refId);
  const handler = useJsScriptAgentBridge(
    refId,
    loadState === "ready" && !readOnly
  );

  useDocumentUndoShortcuts({
    active,
    enabled: !readOnly,
    onUndo: useCallback(() => undo(refId), [undo, refId]),
    onRedo: useCallback(() => redo(refId), [redo, refId]),
    menuHeading: t("i18n-next51.jsScript.menuHeading")
  });

  useEffect(() => {
    setTabTitle(refId, "jsscript", name || t("i18n-next51.jsScript.untitled"));
  }, [setTabTitle, refId, name, t]);

  // External writes the dirty draft refused — offered per merge unit.
  const conflicts = useDocumentConflicts("jsscript", refId, instance.conflicts);
  const conflictBanner = !readOnly && conflicts.items.length > 0 && (
    <ConflictBanner
      conflicts={conflicts.items}
      onAccept={conflicts.accept}
      onDiscard={conflicts.discard}
      sx={{ mx: SPACING.md, flexShrink: 0 }}
    />
  );

  // Run and test go through the same handler the agent tools use, so the
  // console and the assistant cannot execute a script two different ways.
  const handleRun = useCallback(
    (request: JsScriptRunRequest) => {
      void handler
        .run(request.inputs, request.inputStreams)
        .catch((error: unknown) => {
          instance.store.getState().setLastRun(refId, {
            ok: false,
            logs: [],
            error: error instanceof Error ? error.message : String(error),
            duration_ms: 0
          });
        });
    },
    [instance, handler, refId]
  );

  const handleTest = useCallback(() => {
    void handler.test().catch((error: unknown) => {
      console.error("JS script test run failed", error);
    });
  }, [handler]);

  // Panel toggles for the bar's View slot. Phones reach the panels through
  // the pane switcher instead.
  const toggleDock = (next: DockTab) =>
    setDockTab((current) => (current === next ? null : next));
  const panelToggles = isMobile ? undefined : (
    <>
      <ToolbarIconButton
        icon={<TuneIcon />}
        tooltip={t("i18n-next51.jsScript.scriptSettings")}
        active={dockTab === "settings"}
        aria-pressed={dockTab === "settings"}
        onClick={() => toggleDock("settings")}
      />
      <AssistantToggle
        open={dockTab === "assistant"}
        onToggle={() => toggleDock("assistant")}
      />
    </>
  );
  const { host: barHost, render: documentBar } = useDocumentBarHost(
    tab,
    panelToggles
  );

  // The store seeds an empty script on mount, so rendering before the server
  // copy lands looks like a script with an empty body.
  if (loadState !== "ready") {
    return (
      <WithDocumentBar tab={tab}>
        <DocumentLoadStatus
          state={loadState}
          label={t("i18n-next51.jsScript.label")}
        />
      </WithDocumentBar>
    );
  }

  const editor = (
    <JsScriptEditorPane
      scriptId={refId}
      readOnly={readOnly}
      onCommandMenu={toggleCommandMenuFromShortcut}
    />
  );
  const runConsole = (
    <JsScriptRunConsole
      scriptId={refId}
      readOnly={readOnly}
      active={active}
      onRun={handleRun}
      onTest={handleTest}
      documentBar={documentBar}
    />
  );
  const settings = (
    <JsScriptSettingsPanel scriptId={refId} readOnly={readOnly} />
  );
  const assistant = <JsScriptAgentPanel scriptId={refId} />;

  if (isMobile) {
    return (
      <FlexColumn fullHeight sx={{ minHeight: 0 }}>
        {barHost}
        {conflictBanner}
        <TabGroup
          tabs={mobileTabs}
          value={mobilePane}
          onChange={(value) => {
            if (isMobilePane(value)) {
              setMobilePane(value);
            }
          }}
          size="small"
          fullWidth
          sx={{
            flexShrink: 0,
            borderBottom: `1px solid ${theme.vars.palette.divider}`
          }}
        />
        <Box sx={{ flex: 1, minHeight: 0, position: "relative" }}>
          {MOBILE_PANES.map((pane) => (
            <FlexColumn
              key={pane}
              fullWidth
              padding={pane === "code" ? SPACING.xs : 0}
              sx={{
                position: "absolute",
                inset: 0,
                minHeight: 0,
                overflow: "hidden",
                display: mobilePane === pane ? "flex" : "none"
              }}
            >
              {pane === "code"
                ? editor
                : pane === "console"
                  ? runConsole
                  : pane === "settings"
                    ? settings
                    : assistant}
            </FlexColumn>
          ))}
        </Box>
      </FlexColumn>
    );
  }

  return (
    <FlexColumn fullHeight sx={{ minHeight: 0 }}>
      {barHost}
      <FlexRow sx={{ flex: 1, minHeight: 0 }}>
        <FlexColumn fullHeight sx={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          {conflictBanner}
          <FlexColumn
            fullWidth
            padding={SPACING.xs}
            sx={{ flex: 1, minHeight: 0 }}
          >
            {editor}
          </FlexColumn>

          <FlexColumn
            fullWidth
            sx={{
              height: CONSOLE_HEIGHT,
              flexShrink: 0,
              minHeight: 0,
              borderTop: `1px solid ${theme.vars.palette.divider}`
            }}
          >
            {runConsole}
          </FlexColumn>
        </FlexColumn>

        {dockTab && (
          <ResizableSideDock
            storageKey="jsscript_assistant"
            defaultWidth={DOCK_WIDTH}
            ariaLabel={t("i18n-next51.jsScript.resizeAssistant")}
          >
            <FlexColumn
              fullWidth
              sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}
            >
              {dockTab === "settings" ? settings : assistant}
            </FlexColumn>
          </ResizableSideDock>
        )}
      </FlexRow>
    </FlexColumn>
  );
}

export default JsScriptSurface;
