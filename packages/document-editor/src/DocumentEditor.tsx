import {
  useMemo,
  type ComponentType,
  type ReactElement,
  type ReactNode
} from "react";
import "./styles.css";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { ListPlugin } from "@lexical/react/LexicalListPlugin";
import { CheckListPlugin } from "@lexical/react/LexicalCheckListPlugin";
import { LinkPlugin } from "@lexical/react/LexicalLinkPlugin";
import { TablePlugin } from "@lexical/react/LexicalTablePlugin";
import { TabIndentationPlugin } from "@lexical/react/LexicalTabIndentationPlugin";
import { MarkdownShortcutPlugin } from "@lexical/react/LexicalMarkdownShortcutPlugin";
import {
  editorHostKey,
  EditorHostProvider,
  useHost,
  type EditorRootProps
} from "@nodetool-ai/editor-kit/host";
import { EditorFrame } from "@nodetool-ai/editor-kit/frame";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import { dockLocale } from "@nodetool-ai/editor-kit/dockLocale";
import {
  ConflictBanner,
  EditorButton,
  EmptyState,
  FlexColumn,
  LoadingSpinner,
  SaveStatus,
  TextInput,
  UndoRedoButtons,
  type SaveStatusValue
} from "@nodetool-ai/ui";
import { documentLocale, useDocumentTranslation } from "./i18n.js";
import {
  EmbedContext,
  type DocumentEmbedProps
} from "./nodes/DocumentEmbed.js";
import { DOCUMENT_NODES } from "./markdownBlockCodec.js";
import { DOCUMENT_THEME } from "./documentEditorStyles.js";
import { DOCUMENT_TRANSFORMERS } from "./documentTransformers.js";
import { DocumentPage } from "./DocumentPage.js";
import {
  DocumentChangeMarksPlugin,
  DocumentChangesBar
} from "./DocumentChangeMarks.js";
import { AutoLinkPlugin } from "./textEditor/AutoLinkPlugin.js";
import { HorizontalRulePlugin } from "./textEditor/HorizontalRulePlugin.js";
import {
  useDocumentWorkspace,
  type DocumentWorkspace
} from "./useDocumentWorkspace.js";
import type { MarkdownSnapshot } from "./MarkdownSession.js";
import type { MarkdownSaveStatus } from "./useMarkdownDocumentSync.js";

export interface DocumentEditorSlots {
  readonly layout?: (workspace: DocumentWorkspace) => ReactNode;
  readonly embed?: ComponentType<DocumentEmbedProps>;
}

export interface DocumentEditorProps extends EditorRootProps<DocumentEditorSlots> {
  readonly name?: string;
  readonly language?: string;
  readonly onConfirmed?: (snapshot: MarkdownSnapshot) => void;
}

const SAVE_STATUS: Record<MarkdownSaveStatus, SaveStatusValue> = {
  saved: "saved",
  reloaded: "saved",
  unsaved: "dirty",
  saving: "saving",
  error: "error"
};

function StandaloneDocument({
  workspace,
  name
}: {
  readonly workspace: DocumentWorkspace;
  readonly name?: string;
}): ReactElement {
  const { t } = useDocumentTranslation();
  const { notify, readOnly } = useHost();
  const { sync, view, history, changeView, handleSourceChange, source } =
    workspace;
  const save = () => {
    void workspace
      .flushDraft()
      .catch((cause: unknown) =>
        notify.reportError(
          cause instanceof Error ? cause : new Error(String(cause)),
          t("common.save")
        )
      );
  };
  const next = view === "formatted" ? "markdown" : "formatted";
  const ready = sync.loadState === "ready";
  return (
    <EditorFrame
      shortcuts={{ save }}
      bar={{
        title: name ?? t("label"),
        status: ready && (
          <SaveStatus
            state={readOnly ? "readOnly" : SAVE_STATUS[sync.status]}
            onRetry={save}
          />
        ),
        history: !readOnly && view === "formatted" && (
          <UndoRedoButtons
            canUndo={history.canUndo}
            canRedo={history.canRedo}
            onUndo={history.undo}
            onRedo={history.redo}
          />
        ),
        mode: (
          <EditorButton disabled={!ready} onClick={() => changeView(next)}>
            {t(`view.${next}`)}
          </EditorButton>
        ),
        actions: !readOnly && (
          <EditorButton
            disabled={!ready || sync.status === "saving"}
            onClick={save}
          >
            {t("common.save")}
          </EditorButton>
        )
      }}
    >
      {sync.loadState === "loading" && <LoadingSpinner />}
      {sync.loadState === "error" && (
        <EmptyState variant="error" title={t("common.loadFailed")} />
      )}
      {sync.conflicts.conflicts.length > 0 && (
        <ConflictBanner {...sync.conflicts} />
      )}
      {!readOnly && (
        <DocumentChangesBar
          changes={sync.changes}
          textOf={(id) =>
            workspace.binding
              .serialize(workspace.editor.getEditorState())
              .blocks.find((block) => block.id === id)?.text ?? null
          }
          onRevert={sync.revertChange}
          onDismiss={sync.dismissChanges}
        />
      )}
      {ready && view === "markdown" && (
        <FlexColumn sx={{ flex: 1, minHeight: 0, overflow: "auto" }}>
          <TextInput
            multiline
            monospace
            hideLabel
            label={t("view.markdown")}
            slotProps={{ input: { readOnly } }}
            value={source}
            onChange={(event) => handleSourceChange(event.target.value)}
          />
        </FlexColumn>
      )}
      <DocumentPage workspace={workspace} name={name} onSave={save} />
    </EditorFrame>
  );
}

function EditingSession({
  documentId,
  name,
  onConfirmed,
  slots
}: DocumentEditorProps): ReactElement {
  const workspace = useDocumentWorkspace(documentId, onConfirmed);
  return (
    <EmbedContext.Provider value={slots?.embed}>
      {slots?.layout ? (
        slots.layout(workspace)
      ) : (
        <StandaloneDocument workspace={workspace} name={name} />
      )}
      <HistoryPlugin />
      <ListPlugin />
      <CheckListPlugin />
      <LinkPlugin />
      <AutoLinkPlugin />
      <TablePlugin />
      <TabIndentationPlugin />
      <HorizontalRulePlugin />
      <MarkdownShortcutPlugin transformers={DOCUMENT_TRANSFORMERS} />
      <DocumentChangeMarksPlugin
        binding={workspace.binding}
        changes={workspace.sync.changes}
        onEdited={workspace.sync.dismissChanges}
      />
    </EmbedContext.Provider>
  );
}

export function DocumentEditor(props: DocumentEditorProps): ReactElement {
  const { documentId, host, language } = props;
  const initialConfig = useMemo(
    () => ({
      namespace: `document-${documentId}`,
      editable: !host.readOnly,
      nodes: [...DOCUMENT_NODES],
      theme: DOCUMENT_THEME,
      onError: (error: Error) =>
        host.notify.reportError(error, "Document editor")
    }),
    [documentId, host]
  );
  return (
    <EditorHostProvider host={host}>
      <EditorLocaleProvider
        {...documentLocale}
        language={language}
        shared={dockLocale}
      >
        <div className="nt-document-root">
          <LexicalComposer
            key={editorHostKey(host, documentId)}
            initialConfig={initialConfig}
          >
            <EditingSession {...props} />
          </LexicalComposer>
        </div>
      </EditorLocaleProvider>
    </EditorHostProvider>
  );
}
