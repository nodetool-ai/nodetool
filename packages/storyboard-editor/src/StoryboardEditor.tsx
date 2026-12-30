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
  EditorButton,
  SaveStatus
} from "@nodetool-ai/ui";
import type { Shot } from "@nodetool-ai/protocol";
import type { Catalog } from "@nodetool-ai/presets";
import type { StoryboardPreview } from "./previewSequence.js";
import { StoryboardShots } from "./StoryboardShots.js";
import { useBoard } from "./StoryboardStore.js";
import {
  createStoryboardInstance,
  StoryboardProvider,
  type StoryboardInstance,
  useStoryboardCanUndo,
  useStoryboardCanRedo
} from "./StoryboardStore.js";
import { connectStoryboard } from "./sync.js";
import { storyboardLocale } from "./locales.js";

export interface StoryboardViewProps {
  readonly instance: StoryboardInstance;
  readonly documentId: string;
  readonly readOnly: boolean;
  readonly loadState: DocumentLoadState;
  readonly retry: () => void;
}

export interface StoryboardEditorSlots {
  readonly layout?: (props: StoryboardViewProps) => ReactNode;
  readonly assistant?: ComponentType<StoryboardViewProps>;
  readonly actions?: ComponentType<StoryboardViewProps>;
  readonly preview?: ComponentType<
    StoryboardViewProps & {
      shots: readonly Shot[];
      activeShotId: string | null;
      scene: StoryboardPreview | null;
    }
  >;
  readonly linkedScript?: ComponentType<StoryboardViewProps & { shot: Shot }>;
  readonly shotActions?: ComponentType<StoryboardViewProps & { shot: Shot }>;
  readonly catalog?: Catalog;
}

export interface StoryboardEditorProps extends EditorRootProps<StoryboardEditorSlots> {
  readonly instance?: StoryboardInstance;
  readonly language?: string;
  readonly sync?: DraftSyncOptions;
  /** A host may share one connection with another view of this same instance. */
  readonly acquire?: typeof connectStoryboard;
}

function DefaultLayout({
  slots,
  ...props
}: StoryboardViewProps & {
  readonly slots?: StoryboardEditorSlots;
}): ReactElement {
  const { instance, documentId: id, readOnly, loadState, retry } = props;
  const { t } = useTranslation();
  const host = useHost();
  const canUndo = useStoryboardCanUndo(id);
  const canRedo = useStoryboardCanRedo(id);
  const key = "storyboard:" + id;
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
    host.notify.reportError(error, "Save storyboard")
  );
  const Actions = slots?.actions;
  const Assistant = slots?.assistant;
  const { title } = useBoard(id);
  const status = instance.saveStatus((state) => state.statuses[id] ?? "saved");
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
        title: title || t("screens4_20.storyboardBoard.untitledFilm"),
        onRename: readOnly
          ? undefined
          : (name) => instance.store.getState().setTitle(id, name),
        status: (
          <SaveStatus
            state={
              readOnly
                ? "readOnly"
                : status === "unsaved"
                  ? "dirty"
                  : status === "reloaded"
                    ? "saved"
                    : status
            }
          />
        ),
        history: !readOnly && (
          <>
            <ToolbarIconButton
              ariaLabel={t("screens4_20.storyboardBoard.undoTooltip")}
              disabled={!canUndo}
              onClick={undo}
              icon={<UndoIcon />}
            />
            <ToolbarIconButton
              ariaLabel={t("screens4_20.storyboardBoard.redoTooltip")}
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
        <StoryboardShots {...props} slots={slots} />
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
  acquire = connectStoryboard
}: StoryboardEditorProps): ReactElement {
  const { host, instance } = useMemo(
    () => ({
      host: owner,
      instance: external ?? createStoryboardInstance()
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
    host.storyboards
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
  return <StoryboardProvider instance={instance}>{body}</StoryboardProvider>;
}

export function StoryboardEditor(props: StoryboardEditorProps): ReactElement {
  return (
    <EditorHostProvider host={props.host}>
      <EditorThemeScope>
        <EditorLocaleProvider {...storyboardLocale} language={props.language}>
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
