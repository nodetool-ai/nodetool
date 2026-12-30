import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactNode
} from "react";
import {
  editorHostKey,
  EditorHostProvider,
  type EditorRootProps
} from "@nodetool-ai/editor-kit/host";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import { Caption, EditorThemeScope, LoadingSpinner } from "@nodetool-ai/ui";
import { TimelineBindingsContext, type TimelineBindings } from "./bindings.js";
import {
  createTimelineInstance,
  TimelineProvider,
  updateTimelineInstanceServices,
  useTimelineStore,
  type TimelineInstance
} from "./stores/TimelineInstance.js";
import type { WireSequence } from "./timelineSnapshot.js";
import { readTimeline } from "./readTimeline.js";
import type { TimelineServices } from "./services.js";
import "./styles.css";

const DefaultLayout = lazy(() => import("./TimelineLayout.js"));

export type TimelineEditorHost = CoreHost;

export interface TimelineView {
  readonly instance: TimelineInstance;
  readonly sequence: WireSequence | null;
  readonly error: Error | null;
}

export interface TimelineEditorSlots extends TimelineBindings {
  readonly layout?: (view: TimelineView) => ReactNode;
}

export interface TimelineEditorProps extends EditorRootProps<TimelineEditorSlots> {
  readonly language?: string;
  readonly instance?: TimelineInstance;
  readonly active?: boolean;
  readonly services?: TimelineServices;
  /** Supply a host-managed query result, including null while it loads. */
  readonly sequence?: WireSequence | null;
  readonly live?: boolean;
  readonly tracksHeight?: number;
  readonly initialTimeMs?: number;
}

const noBindings: TimelineBindings = {};

export interface TimelineSyncProps {
  readonly sequence: WireSequence | null;
  readonly live: boolean;
  readonly onLiveError?: (error: Error) => void;
}

interface RootProps extends TimelineEditorProps {
  readonly Sync: ComponentType<TimelineSyncProps>;
}

type SurfaceProps = RootProps & { instance: TimelineInstance };

function TimelineSurface(props: SurfaceProps): ReactElement {
  const { host, instance, documentId, sequence: provided, Sync } = props;
  // A reused instance can still contain another host's document. Mount Sync
  // first so neither the layout nor font loading can observe the old clips.
  const currentId = useTimelineStore((state) => state.sequenceId);
  const [prepared, setPrepared] = useState(currentId === null);
  useEffect(() => {
    setPrepared(true);
  }, []);
  const [loaded, setLoaded] = useState<WireSequence | null>(null);
  const [loadError, setLoadError] = useState<Error | null>(null);
  useEffect(() => {
    if (provided !== undefined || !documentId) {
      return;
    }
    let mounted = true;
    void readTimeline(host, documentId).then(
      (sequence) => {
        if (mounted) {
          setLoaded(sequence);
        }
      },
      (reason) => {
        if (!mounted) {
          return;
        }
        const failure =
          reason instanceof Error ? reason : new Error(String(reason));
        setLoadError(failure);
        host.notify.reportError(failure, "timeline-load");
      }
    );
    return () => {
      mounted = false;
    };
  }, [provided, documentId, host]);

  const sequence = provided === undefined ? loaded : provided;
  const sequenceId = sequence?.id ?? null;
  const live = props.live ?? instance.services.live ?? true;
  const requiresSession =
    live && !instance.services.updateSequence && !instance.services.readOnly;
  // A failure only belongs to the attempt that opened this live document.
  const liveId = requiresSession ? sequenceId : null;
  const attempt = useMemo(() => Symbol(liveId ?? ""), [liveId]);
  const [failure, setFailure] = useState<{
    attempt: symbol;
    error: Error;
  } | null>(null);
  const onLiveError = useCallback(
    (error: Error) => setFailure({ attempt, error }),
    [attempt]
  );
  const error =
    loadError ?? (failure?.attempt === attempt ? failure.error : null);
  const ready = useTimelineStore(
    (state) =>
      state.sequenceId !== null &&
      state.sequenceId === sequenceId &&
      (!requiresSession || state.liveSession?.sequenceId === sequenceId)
  );
  const switching =
    !prepared || (currentId !== null && currentId !== sequenceId);
  const clips = useTimelineStore((state) => state.clips);
  useEffect(() => {
    if (sequenceId && props.initialTimeMs !== undefined) {
      instance.playback.getState().seek(props.initialTimeMs);
    }
  }, [instance, props.initialTimeMs, sequenceId]);
  useEffect(() => {
    const { loadFontStyles } = instance.services;
    if (switching || !loadFontStyles || !clips.length) {
      return;
    }
    void import("./components/preview/fontLoading.js").then(
      ({ ensureGoogleFontsLoaded }) =>
        ensureGoogleFontsLoaded(clips, loadFontStyles)
    );
  }, [clips, instance, switching]);

  return (
    <>
      <Sync
        sequence={sequence}
        live={live}
        onLiveError={requiresSession ? onLiveError : undefined}
      />
      {switching ? (
        <LoadingSpinner />
      ) : (
        <TimelineContent
          {...props}
          sequence={sequence}
          error={error}
          ready={ready}
          requiresSession={requiresSession}
        />
      )}
    </>
  );
}

function TimelineContent(
  props: SurfaceProps &
    TimelineView & {
      ready: boolean;
      requiresSession: boolean;
    }
): ReactElement {
  const { slots, instance, sequence, error, ready, requiresSession } = props;
  // A standalone editor without a draft writer must not accept edits until
  // the live document has loaded its confirmed revision and history.
  if (requiresSession && !ready && !error) {
    return <LoadingSpinner />;
  }
  if (slots?.layout) {
    return <>{slots.layout({ instance, sequence, error })}</>;
  }
  if (error) {
    return <Caption role="alert">{error.message}</Caption>;
  }
  return (
    <Suspense fallback={<LoadingSpinner />}>
      {ready ? (
        <DefaultLayout
          tracksHeight={props.tracksHeight}
          liveDevices={
            instance.services.liveDevices ?? props.services?.liveDevices
          }
        />
      ) : (
        <LoadingSpinner />
      )}
    </Suspense>
  );
}

function TimelineRootInner(
  props: RootProps & { readonly owner: string; readonly readOnly: boolean }
): ReactElement {
  const { host, active, instance: supplied, owner, readOnly } = props;
  const [owned] = useState<TimelineInstance | null>(() =>
    supplied
      ? null
      : createTimelineInstance({
          ...props.services,
          readOnly,
          notify: host.notify
        })
  );
  const instance = supplied ?? owned!;
  const mountKey = owner + ":" + instance.viewId;

  useLayoutEffect(() => {
    if (!supplied && owned) {
      updateTimelineInstanceServices(owned, {
        ...props.services,
        readOnly,
        notify: host.notify
      });
    }
  }, [supplied, owned, props.services, readOnly, host.notify]);

  // Changing from a supplied sequence to a host read starts a fresh request.
  const source = props.sequence === undefined ? "host" : "query";
  if (readOnly && !instance.doc.services.readOnly) {
    throw new Error("A read-only timeline needs a read-only instance");
  }
  return (
    <EditorHostProvider host={host}>
      <EditorThemeScope>
        <TimelineProvider instance={instance} active={active}>
          <TimelineBindingsContext.Provider
            value={
              instance.services.readOnly
                ? noBindings
                : (props.slots ?? noBindings)
            }
          >
            <TimelineSurface
              key={mountKey + ":" + source}
              {...props}
              instance={instance}
            />
          </TimelineBindingsContext.Provider>
        </TimelineProvider>
      </EditorThemeScope>
    </EditorHostProvider>
  );
}

export function TimelineRoot(props: RootProps): ReactElement {
  const { host, documentId, instance: supplied } = props;
  const services = supplied?.services ?? props.services;
  const owner = editorHostKey(host, documentId, supplied?.viewId);
  const readOnly = Boolean(
    host.readOnly || props.services?.readOnly || supplied?.services.readOnly
  );
  const hasDraftWriter = Boolean(services?.updateSequence);
  const instanceKey = supplied
    ? owner
    : [
        owner,
        readOnly ? "ro" : "rw",
        hasDraftWriter ? "draft" : "live",
        services?.editingInstance ?? ""
      ].join(":");
  return (
    <TimelineRootInner
      key={instanceKey}
      {...props}
      owner={owner}
      readOnly={readOnly}
    />
  );
}
