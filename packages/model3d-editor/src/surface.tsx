import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode
} from "react";
import { useTranslation } from "react-i18next";
import {
  editorHostKey,
  EditorHostProvider,
  type EditorRootProps
} from "@nodetool-ai/editor-kit/host";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import { dockLocale } from "@nodetool-ai/editor-kit/dockLocale";
import { EmptyState, LoadingSpinner } from "@nodetool-ai/ui";
import type { Model3DEditorProps as CanvasProps } from "./Model3DEditor.js";
import { model3dLocale } from "./i18n.js";
import { Model3DSession } from "./session.js";
import type { Model3DSlots } from "./slots.js";

const Canvas = lazy(() => import("./Model3DEditor.js"));

export interface Model3DEditorProps
  extends
    EditorRootProps<Model3DSlots>,
    Pick<
      CanvasProps,
      | "active"
      | "documentBar"
      | "name"
      | "onDirtyChange"
      | "onClose"
      | "viewRequest"
    > {
  language?: string;
  onSaved?: () => void;
  onSavingChange?: (saving: boolean) => void;
  onRemote?: () => void;
  /** A host-only revision, for writes made outside the live document protocol. */
  fileVersion?: string;
  fallback?: ReactNode;
}

interface LoadedFile {
  session: Model3DSession;
  url: string;
  bytes: Uint8Array;
}

function EditingSession({
  host,
  documentId,
  fileVersion,
  fallback,
  onDirtyChange,
  onSaved,
  onSavingChange,
  onRemote,
  language: _language,
  ...canvas
}: Model3DEditorProps): ReactNode {
  const { t } = useTranslation();
  const [generation, setGeneration] = useState(0);
  const [file, setFile] = useState<LoadedFile>();
  const [failure, setFailure] = useState<Error>();
  const [external, setExternal] = useState(false);
  const dirty = useRef(false);
  const saving = useRef(false);
  const remoteRef = useRef(onRemote);
  remoteRef.current = onRemote;
  const version = useRef(fileVersion);
  const reload = useCallback(() => {
    setExternal(false);
    setGeneration((n) => n + 1);
  }, []);
  const changed = useCallback(() => {
    if (dirty.current || saving.current) {
      setExternal(true);
    } else {
      reload();
    }
  }, [reload]);
  const markDirty = useCallback(
    (next: boolean) => {
      dirty.current = next;
      onDirtyChange?.(next);
    },
    [onDirtyChange]
  );

  useEffect(() => {
    if (version.current !== fileVersion) {
      version.current = fileVersion;
      if (
        !saving.current &&
        file &&
        file.session.currentHash() !== fileVersion
      ) {
        changed();
      }
    }
  }, [fileVersion, changed, file]);

  useEffect(() => {
    let closed = false;
    let url: string | undefined;
    setFile(undefined);
    setFailure(undefined);
    const session = new Model3DSession(host, documentId, () => {
      if (!closed) {
        remoteRef.current?.();
        changed();
      }
    });
    void session
      .read()
      .then((bytes) => {
        if (!closed) {
          url = URL.createObjectURL(
            new Blob([new Uint8Array(bytes)], { type: "model/gltf-binary" })
          );
          setFile({ url, session, bytes });
        }
      })
      .catch((cause: unknown) => {
        if (!closed) {
          const error =
            cause instanceof Error ? cause : new Error(String(cause));
          host.notify.reportError(error, "Open model");
          setFailure(error);
        }
      });
    return () => {
      closed = true;
      session.dispose();
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [host, documentId, changed, generation]);

  if (failure) {
    return (
      fallback ?? (
        <EmptyState
          variant="error"
          title={t("i18n-cont-model-editor-11.modelEditor.errors.openTitle")}
          description={failure.message}
        />
      )
    );
  }
  if (!file) {
    return <LoadingSpinner />;
  }
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <Canvas
        {...canvas}
        key={file.url}
        url={file.url}
        sourceBytes={file.bytes}
        onDirtyChange={markDirty}
        onSave={async (blob) => {
          saving.current = true;
          setExternal(false);
          onSavingChange?.(true);
          try {
            await file.session.save(new Uint8Array(await blob.arrayBuffer()));
            onSaved?.();
          } finally {
            onSavingChange?.(false);
            saving.current = false;
          }
        }}
        externallyChanged={external}
        onReloadExternal={reload}
        onDismissExternal={() => setExternal(false)}
      />
    </Suspense>
  );
}

function ReadOnlyModel(): ReactElement {
  const { t } = useTranslation();
  return <EmptyState title={t("i18n-next103.saveStatus.readOnly")} />;
}

export function Model3DEditor(props: Model3DEditorProps): ReactElement {
  return (
    <EditorHostProvider host={props.host}>
      <EditorLocaleProvider
        {...model3dLocale}
        language={props.language}
        shared={dockLocale}
      >
        {props.host.readOnly ? (
          (props.fallback ?? <ReadOnlyModel />)
        ) : (
          <EditingSession
            key={editorHostKey(props.host, props.documentId)}
            {...props}
          />
        )}
      </EditorLocaleProvider>
    </EditorHostProvider>
  );
}
