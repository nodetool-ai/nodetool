import { useEffect, useRef, useState, type ReactElement } from "react";

import {
  EditorHostProvider,
  editorHostKey
} from "@nodetool-ai/editor-kit/host";
import { createConflictStore } from "@nodetool-ai/editor-kit/conflicts";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import {
  ConflictBanner,
  EmptyState,
  FlexColumn,
  LoadingSpinner
} from "@nodetool-ai/ui";
import {
  attachSketch,
  type SketchAttachment,
  type SketchAttachmentOptions
} from "./attachSketch.js";
import SketchSurface, {
  type SketchSurfaceProps
} from "./components/SketchEditor.js";
import { sketchLocale, useSketchTranslation } from "./i18n.js";
import { SketchSlots, type SketchEditorSlots } from "./slots.js";
import {
  SketchProvider,
  useSketchInstance,
  type SketchInstance
} from "./stores/SketchInstance.js";

export type SketchEditorHost = CoreHost;

export interface SketchEditorProps extends Omit<
  SketchSurfaceProps,
  "initialDocument" | "initialEditorState"
> {
  readonly documentId: string;
  readonly host: SketchEditorHost;
  readonly instance?: SketchInstance;
  readonly active?: boolean;
  readonly slots?: SketchEditorSlots;
  readonly attachment?: SketchAttachmentOptions;
  readonly language?: string;
}

// A caller can reuse a store before its previous canvas finishes uploading.
// Only that store has to wait for the pending save.
const closing = new WeakMap<SketchInstance, Promise<void>>();

function closeSketch(
  instance: SketchInstance,
  session: SketchAttachment,
  notify: CoreHost["notify"]
): void {
  if (!instance.unsavedEdits.current) {
    session.dispose();
    return;
  }
  const saving = session
    .flush()
    .catch((error: unknown) => {
      notify.reportError(
        error instanceof Error ? error : new Error(String(error)),
        "Save sketch"
      );
    })
    .finally(() => {
      session.dispose();
      closing.delete(instance);
    });
  closing.set(instance, saving);
}

function AttachedCanvas({
  documentId,
  host,
  attachment,
  active = true,
  ...surface
}: SketchEditorProps): ReactElement {
  const instance = useSketchInstance();
  const [useConflicts] = useState(createConflictStore);
  const pending = useConflicts((state) => state.byKey[documentId]);
  const { t } = useSketchTranslation();
  const [load, setLoad] = useState<"loading" | "ready" | "error">("loading");
  const options = useRef(attachment);
  options.current = attachment;
  useEffect(() => {
    const { notify } = host;
    let current = true;
    let session: SketchAttachment | undefined;
    async function open(): Promise<void> {
      const previous = closing.get(instance);
      if (previous) {
        await previous;
        if (!current) {
          return;
        }
      }
      session = attachSketch(instance, host, documentId, {
        ...options.current,
        onConflicts(conflicts, actions) {
          if (options.current?.onConflicts) {
            options.current.onConflicts(conflicts, actions);
          } else {
            useConflicts
              .getState()
              .addConflicts(documentId, conflicts, actions);
          }
        },
        onSaved: (payload, updatedAt) =>
          options.current?.onSaved?.(payload, updatedAt)
      });
      await session.ready;
      if (current) {
        setLoad("ready");
      }
    }
    void open().catch((error: unknown) => {
      if (current) {
        notify.reportError(
          error instanceof Error ? error : new Error(String(error)),
          "Load sketch"
        );
        setLoad("error");
      }
    });
    return () => {
      current = false;
      if (session) {
        closeSketch(instance, session, notify);
      }
    };
  }, [documentId, host, instance, useConflicts]);

  if (load !== "ready") {
    return (
      <>
        {!instance.session.getState().hydratedDocumentId &&
          surface.documentBar?.({})}
        <FlexColumn align="center" justify="center" className="nt-sketch-editor__loading">
          {load === "loading" ? (
            <LoadingSpinner />
          ) : (
            <EmptyState
              variant="error"
              title={t("i18n-next52.sketch.document.notFound")}
              description={t("i18n-next52.sketch.document.notFoundDescription")}
            />
          )}
        </FlexColumn>
      </>
    );
  }
  return (
    <>
      {pending && (
        <ConflictBanner
          conflicts={pending.conflicts.map(({ unit }) => ({
            unitId: unit.id,
            label: unit.label
          }))}
          onAccept={(id) => useConflicts.getState().accept(documentId, id)}
          onDiscard={(id) => useConflicts.getState().discard(documentId, id)}
        />
      )}
      <SketchSurface
        {...surface}
        documentId={documentId}
        suspendKeyboardShortcuts={!active || surface.suspendKeyboardShortcuts}
      />
    </>
  );
}

function SketchRoot({
  instance: supplied,
  language,
  slots,
  ...props
}: SketchEditorProps): ReactElement {
  return (
    <EditorHostProvider host={props.host}>
      <EditorLocaleProvider {...sketchLocale} language={language}>
        <SketchSlots.Provider value={slots ?? {}}>
          <SketchProvider instance={supplied}>
            <AttachedCanvas {...props} />
          </SketchProvider>
        </SketchSlots.Provider>
      </EditorLocaleProvider>
    </EditorHostProvider>
  );
}

/** Keep the mounted canvas and its callbacks bound to one host and document. */
export function SketchEditor(props: SketchEditorProps): ReactElement {
  return (
    <SketchRoot
      key={editorHostKey(props.host, props.documentId, props.instance?.viewId)}
      {...props}
    />
  );
}
