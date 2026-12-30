import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactNode
} from "react";
import { UndoIcon, RedoIcon, SaveOutlinedIcon as SaveIcon } from "@nodetool-ai/ui/icons";
import { useTranslation } from "react-i18next";
import {
  EditorHostProvider,
  editorHostKey,
  useHost,
  type EditorRootProps
} from "@nodetool-ai/editor-kit/host";
import { conflictActionId } from "@nodetool-ai/editor-kit/conflicts";
import { useManualSave, EditorFrame } from "@nodetool-ai/editor-kit/frame";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import {
  isForeignDraft,
  type DraftSyncOptions,
  type DocumentLoadState
} from "@nodetool-ai/editor-kit/documentSync";
import { isString } from "@nodetool-ai/editor-kit/predicates";
import {
  ConflictBanner,
  EditorThemeScope,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  SPACING,
  Text,
  ToolbarIconButton,
  EditorButton
} from "@nodetool-ai/ui";
import ScriptSaveIndicator from "./ScriptSaveIndicator.js";
import { ScriptToolsProvider, type ScriptTools } from "./ScriptTools.js";
import { ScriptSections } from "./ScriptSections.js";
import { useScriptTitle, useScriptStore } from "./ScriptStore.js";
import {
  createScriptInstance,
  ScriptProvider,
  type ScriptInstance,
  useScriptCanUndo,
  useScriptCanRedo
} from "./ScriptStore.js";
import { connectScript } from "./sync.js";
import { scriptLocale } from "./locales.js";

export interface ScriptViewProps {
  readonly instance: ScriptInstance;
  readonly documentId: string;
  readonly readOnly: boolean;
  readonly loadState: DocumentLoadState;
  readonly retry: () => void;
}

export interface ScriptEditorSlots {
  readonly layout?: (props: ScriptViewProps) => ReactNode;
  readonly assistant?: ComponentType<ScriptViewProps>;
  readonly actions?: ComponentType<ScriptViewProps>;
  readonly cast?: ComponentType<ScriptViewProps>;
  readonly tools?: ScriptTools;
}

export interface ScriptEditorProps extends EditorRootProps<ScriptEditorSlots> {
  readonly instance?: ScriptInstance;
  readonly language?: string;
  readonly sync?: DraftSyncOptions;
  /** A host may share one connection with another view of this same instance. */
  readonly acquire?: typeof connectScript;
}

function DefaultLayout({
  slots,
  ...props
}: ScriptViewProps & { readonly slots?: ScriptEditorSlots }): ReactElement {
  const { instance, documentId: id, readOnly, loadState, retry } = props;
  const { t } = useTranslation();
  const host = useHost();
  const canUndo = useScriptCanUndo(id);
  const canRedo = useScriptCanRedo(id);
  const key = "script:" + id;
  const conflicts = instance.conflicts((state) => state.byKey[key]?.conflicts);
  const undo = useCallback(
    () => instance.store.getState().undo(id),
    [instance, id]
  );
  const redo = useCallback(
    () => instance.store.getState().redo(id),
    [instance, id]
  );
  const save = useManualSave(instance, id, (error) =>
    host.notify.reportError(error, "Save script")
  );
  const Actions = slots?.actions;
  const Assistant = slots?.assistant;
  const title = useScriptTitle(id);
  const addLine = useScriptStore((state) => state.addLine);
  const addSection = useScriptStore((state) => state.addSection);
  const Cast = slots?.cast;
  if (loadState === "loading") {
    return <LoadingSpinner />;
  }
  if (loadState === "error") {
    return (
      <FlexColumn gap={SPACING.md}>
        <Text role="alert">{t("editor.loadFailure")}</Text>
        <EditorButton onClick={retry}>{t("editor.retry")}</EditorButton>
      </FlexColumn>
    );
  }
  return (
    <EditorFrame
      shortcuts={readOnly ? undefined : { undo, redo, save }}
      bar={{
        title: title || t("i18n-next25.script.document.untitledScript"),
        onRename: readOnly
          ? undefined
          : (name) => instance.store.getState().setTitle(id, name),
        status: <ScriptSaveIndicator scriptId={id} />,
        history: !readOnly && (
          <>
            <ToolbarIconButton
              ariaLabel={t("i18n-next25.script.document.undo")}
              disabled={!canUndo}
              onClick={undo}
              icon={<UndoIcon />}
            />
            <ToolbarIconButton
              ariaLabel={t("i18n-next25.script.document.redo")}
              disabled={!canRedo}
              onClick={redo}
              icon={<RedoIcon />}
            />
            <ToolbarIconButton
              ariaLabel={t("common.save")}
              onClick={save}
              icon={<SaveIcon />}
            />
          </>
        ),
        actions: Actions && <Actions {...props} />
      }}
    >
      {!readOnly && conflicts?.length ? (
        <ConflictBanner
          conflicts={conflicts.map(({ unit, external }) => ({
            unitId: conflictActionId(unit),
            label: unit.label,
            detail: isString(external) ? external : undefined
          }))}
          onAccept={(name) =>
            instance.conflicts.getState().accept(key, { actionId: name })
          }
          onDiscard={(name) =>
            instance.conflicts.getState().discard(key, { actionId: name })
          }
        />
      ) : null}
      <FlexRow
        gap={SPACING.lg}
        sx={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          alignItems: "stretch",
          flexDirection: { xs: "column", md: "row" }
        }}
      >
        {Cast && <Cast {...props} />}
        <FlexColumn
          gap={SPACING.lg}
          sx={{ flex: 1, overflow: "auto", minWidth: 0, padding: SPACING.lg }}
        >
          <ScriptSections scriptId={id} readOnly={readOnly} />
          {!readOnly && (
            <FlexRow gap={SPACING.md}>
              <EditorButton onClick={() => addLine(id)}>
                {t("i18n-next25.script.document.addLine")}
              </EditorButton>
              <EditorButton onClick={() => addSection(id)}>
                {t("i18n-next25.script.document.addSection")}
              </EditorButton>
            </FlexRow>
          )}
        </FlexColumn>
        {Assistant && <Assistant {...props} />}
      </FlexRow>
    </EditorFrame>
  );
}

function Mount({
  host: owner,
  documentId,
  slots,
  sync,
  instance: external,
  acquire = connectScript
}: ScriptEditorProps): ReactElement {
  const { host, instance } = useMemo(
    () => ({
      host: owner,
      instance: external ?? createScriptInstance()
    }),
    [external, owner]
  );
  const [loadState, setLoadState] = useState<DocumentLoadState>("loading");
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  useEffect(() => {
    let current = true;
    setLoadState("loading");
    const connection = acquire(instance, host, documentId, sync);
    void connection.ready.then((state) => {
      if (current) {
        setLoadState(state);
      }
    });
    return () => {
      current = false;
      void connection.dispose();
    };
  }, [acquire, host, documentId, instance, sync, attempt]);
  const foreign = isForeignDraft(
    instance.store,
    host,
    documentId,
    host.scripts
  );
  if (foreign && loadState !== "error") {
    return <LoadingSpinner />;
  }
  const view = {
    instance,
    documentId,
    loadState,
    readOnly: Boolean(host.readOnly),
    retry
  };
  const body =
    slots?.layout && !foreign ? (
      slots.layout(view)
    ) : (
      <DefaultLayout {...view} slots={slots} />
    );
  return (
    <ScriptProvider instance={instance}>
      <ScriptToolsProvider tools={slots?.tools ?? {}}>
        {body}
      </ScriptToolsProvider>
    </ScriptProvider>
  );
}

export function ScriptEditor(props: ScriptEditorProps): ReactElement {
  return (
    <EditorHostProvider host={props.host}>
      <EditorThemeScope>
        <EditorLocaleProvider {...scriptLocale} language={props.language}>
          <Mount
            key={editorHostKey(
              props.host,
              props.documentId,
              props.instance?.editingInstance
            )}
            {...props}
          />
        </EditorLocaleProvider>
      </EditorThemeScope>
    </EditorHostProvider>
  );
}
