import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactElement
} from "react";
import { UndoIcon, RedoIcon, SaveOutlinedIcon as SaveIcon, TuneIcon } from "@nodetool-ai/ui/icons";
import { useTranslation } from "react-i18next";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import {
  editorHostKey,
  EditorHostProvider,
  type EditorRootProps
} from "@nodetool-ai/editor-kit/host";
import { conflictActionId } from "@nodetool-ai/editor-kit/conflicts";
import {
  useManualSave,
  EditorFrame,
  useEditorDock
} from "@nodetool-ai/editor-kit/frame";
import {
  isForeignDraft,
  type DocumentLoadState
} from "@nodetool-ai/editor-kit/documentSync";
import { isString } from "@nodetool-ai/editor-kit/predicates";
import { canUndo, canRedo } from "@nodetool-ai/editor-kit/documentHistory";
import {
  ConflictBanner,
  EditorThemeScope,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  ResizableDock,
  Text,
  ToolbarIconButton,
  useBreakpointDown
} from "@nodetool-ai/ui";
import {
  createJsScriptInstance,
  JsScriptProvider,
  useJsScriptName,
  useJsScriptSaveStatus,
  useJsScriptStore,
  type JsScriptInstance
} from "./JsScriptStore.js";
import { connectJsScript } from "./sync.js";
import type { JsScriptSyncOptions } from "./jsScriptLiveSession.js";
import JsScriptEditorPane from "./JsScriptEditorPane.js";
import JsScriptSettingsPanel from "./JsScriptSettingsPanel.js";
import { english, loadJsScriptLocale } from "./locales.js";

export interface JsScriptViewProps {
  readonly instance: JsScriptInstance;
  readonly documentId: string;
  readonly readOnly: boolean;
  readonly loadState: DocumentLoadState;
}

export interface JsScriptEditorSlots {
  /** A host can place the public code, settings and run surfaces in its own workspace chrome. */
  readonly layout?: ComponentType<JsScriptViewProps>;
  readonly run?: ComponentType<JsScriptViewProps>;
  readonly assistant?: ComponentType<JsScriptViewProps>;
}

export interface JsScriptEditorProps extends EditorRootProps<JsScriptEditorSlots> {
  readonly instance?: JsScriptInstance;
  readonly language?: string;
  readonly sync?: JsScriptSyncOptions;
}

const DOCK_WIDTH = 340;

function DefaultLayout({
  slots,
  ...props
}: JsScriptViewProps & {
  readonly slots?: JsScriptEditorSlots;
}): ReactElement {
  const { instance, documentId: id, readOnly, loadState } = props;
  const { t } = useTranslation();
  const isMobile = useBreakpointDown("md");
  const name = useJsScriptName(id);
  const status = useJsScriptSaveStatus(id);
  const { active, toggle } = useEditorDock<"settings" | "assistant">(
    "settings"
  );
  const undoable = useJsScriptStore(
    (state) => state.liveHistories[id]?.canUndo ?? canUndo(state.history, id)
  );
  const redoable = useJsScriptStore(
    (state) => state.liveHistories[id]?.canRedo ?? canRedo(state.history, id)
  );
  const conflictKey = "jsscript:" + id;
  const conflicts = instance.conflicts(
    (state) => state.byKey[conflictKey]?.conflicts
  );
  const undo = useCallback(
    () => instance.store.getState().undo(id),
    [instance, id]
  );
  const redo = useCallback(
    () => instance.store.getState().redo(id),
    [instance, id]
  );
  const save = useManualSave(instance, id, () => {
    instance.store.getState().setSaveStatus(id, "error");
  });
  const Run = slots?.run;
  const Assistant = slots?.assistant;
  if (loadState === "loading") {
    return <LoadingSpinner />;
  }
  if (loadState === "error") {
    return <Text role="alert">{t("screen_scripts_js.editor.loadError")}</Text>;
  }
  return (
    <EditorFrame
      shortcuts={readOnly ? undefined : { undo, redo, save }}
      bar={{
        title: name || t("scriptBar.untitled"),
        onRename: readOnly
          ? undefined
          : (next) => instance.store.getState().setName(id, next),
        status: (
          <Text>
            {t(
              "screen_scripts_js.saveStatus." +
                (status === "unsaved" ? "dirty" : status)
            )}
          </Text>
        ),
        history: !readOnly && (
          <>
            <ToolbarIconButton
              ariaLabel={t("scriptBar.undo")}
              disabled={!undoable}
              onClick={undo}
              icon={<UndoIcon />}
            />
            <ToolbarIconButton
              ariaLabel={t("scriptBar.redo")}
              disabled={!redoable}
              onClick={redo}
              icon={<RedoIcon />}
            />
            <ToolbarIconButton
              ariaLabel={t("scriptBar.save")}
              onClick={save}
              icon={<SaveIcon />}
            />
          </>
        ),
        view: (
          <>
            <ToolbarIconButton
              ariaLabel={t("scriptBar.scriptSettings")}
              active={active === "settings"}
              onClick={() => toggle("settings")}
              icon={<TuneIcon />}
            />
            {Assistant && (
              <ToolbarIconButton
                ariaLabel={t("scriptBar.assistant")}
                active={active === "assistant"}
                onClick={() => toggle("assistant")}
              >
                {t("scriptBar.assistant")}
              </ToolbarIconButton>
            )}
          </>
        )
      }}
    >
      {!readOnly && conflicts?.length ? (
        <ConflictBanner
          conflicts={conflicts.map(({ unit, external }) => ({
            unitId: conflictActionId(unit),
            label: unit.label,
            detail: isString(external) ? external : undefined
          }))}
          onAccept={(key) =>
            instance.conflicts.getState().accept(conflictKey, { actionId: key })
          }
          onDiscard={(key) =>
            instance.conflicts
              .getState()
              .discard(conflictKey, { actionId: key })
          }
        />
      ) : null}
      <FlexRow
        sx={{
          flex: 1,
          minHeight: 0,
          flexDirection: { xs: "column", md: "row" }
        }}
      >
        <FlexColumn fullHeight sx={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          <JsScriptEditorPane scriptId={id} readOnly={readOnly} />
          {Run && <Run {...props} />}
        </FlexColumn>
        {(active === "settings" || (active === "assistant" && Assistant)) && (
          <ResizableDock
            storageKey="jsscript_assistant"
            defaultWidth={DOCK_WIDTH}
            enabled={!isMobile}
            ariaLabel={t("scriptBar.resizeAssistant")}
          >
            <FlexColumn
              fullWidth
              sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}
            >
              {active === "settings" ? (
                <JsScriptSettingsPanel scriptId={id} readOnly={readOnly} />
              ) : Assistant ? (
                <Assistant {...props} />
              ) : null}
            </FlexColumn>
          </ResizableDock>
        )}
      </FlexRow>
    </EditorFrame>
  );
}

export function useJsScriptConnection({
  host,
  documentId,
  sync,
  instance
}: JsScriptEditorProps & {
  readonly instance: JsScriptInstance;
}): DocumentLoadState {
  const owner = editorHostKey(host, documentId, instance.editingInstance);
  const request = useMemo(() => ({ owner, sync }), [owner, sync]);
  const [settled, setSettled] = useState<{
    request: typeof request;
    state: DocumentLoadState;
  }>();
  useEffect(() => {
    let current = true;
    const connection = connectJsScript(
      instance,
      host,
      documentId,
      request.sync
    );
    void connection.ready
      .then((state) => {
        if (current) {
          setSettled({ request, state });
        }
      })
      .catch((error) => {
        if (current) {
          setSettled({ request, state: "error" });
          host.notify.reportError(
            error instanceof Error ? error : new Error(String(error)),
            "Load JS script"
          );
        }
      });
    return () => {
      current = false;
      void connection.dispose();
    };
  }, [request, instance, host, documentId]);
  return settled?.request === request ? settled.state : "loading";
}

function EditorMount({
  host,
  documentId,
  slots,
  sync,
  instance: external
}: JsScriptEditorProps): ReactElement {
  const [instance] = useState(() => external ?? createJsScriptInstance());
  const loadState = useJsScriptConnection({ host, documentId, sync, instance });
  const foreign = isForeignDraft(
    instance.store,
    host,
    documentId,
    host.jsScripts
  );
  if (foreign && loadState !== "error") {
    return <LoadingSpinner />;
  }
  const Layout = slots?.layout;
  const view = {
    instance,
    documentId,
    loadState,
    readOnly: Boolean(host.readOnly)
  };
  return (
    <JsScriptProvider instance={instance}>
      {Layout && !foreign ? (
        <Layout {...view} />
      ) : (
        <DefaultLayout {...view} slots={slots} />
      )}
    </JsScriptProvider>
  );
}

export function JsScriptEditor(props: JsScriptEditorProps): ReactElement {
  const editor = (
    <EditorHostProvider host={props.host}>
      <EditorMount
        key={editorHostKey(
          props.host,
          props.documentId,
          props.instance?.editingInstance
        )}
        {...props}
      />
    </EditorHostProvider>
  );
  return (
    <EditorThemeScope>
      <EditorLocaleProvider
        english={english}
        language={props.language}
        loadLocale={loadJsScriptLocale}
      >
        {editor}
      </EditorLocaleProvider>
    </EditorThemeScope>
  );
}
