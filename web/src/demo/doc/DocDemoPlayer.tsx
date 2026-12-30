/** @jsxImportSource @emotion/react */
/**
 * DocDemoPlayer — renders a document surface and its assistant dock for a
 * {@link DocDemoCast} at a given time. Third player in the harness, after
 * `../DemoPlayer.tsx` (graph) and `../timeline/TimelineDemoPlayer.tsx`
 * (timeline), and the one that covers the remaining five document types.
 *
 * The document is the production component in every case — the sketch editor's
 * own toolbar/layers/status chrome around `SketchRenderer`, `ScriptDocumentPane`,
 * `StoryboardBoard`, `JsScriptEditorPane`, `AppRuntimeView` — driven as a pure
 * function of elapsed time. It deliberately mounts the document surface only,
 * not each editor's page shell: those wire up autosave, tRPC-backed loading,
 * and generation subscriptions, none of which apply to a backend-free,
 * hand-authored cast.
 *
 * The surfaces are read-only here for the same reason the graph canvas is: a
 * replay renders state, it never accepts input.
 */
import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import type { Data } from "@puckeditor/core";
import { ThemeRoot } from "../../components/ui_primitives";
import { MemoryRouter } from "react-router-dom";

import "../../styles/vars.css";
import "../../styles/base.css";
import "../../styles/markdown/nodetool-markdown.css";
import "../../styles/markdown/github-markdown.css";

import ThemeNodetool from "../../components/themes/ThemeNodetool";
import AppRuntimeView from "../../components/appbuilder/AppRuntimeView";
import { createScriptInstance, ScriptProvider } from "@nodetool-ai/script-editor/store";
import { createStoryboardInstance, StoryboardProvider } from "@nodetool-ai/storyboard-editor/store";
import { createJsScriptInstance, JsScriptProvider } from "@nodetool-ai/jsscript-editor/store";
import { JsScriptEditorSurface } from "./JsScriptEditorSurface";
import { ScriptEditorSurface } from "./ScriptEditorSurface";
import { StoryboardEditorSurface } from "./StoryboardEditorSurface";
import { SketchEditorSurface } from "./SketchEditorSurface";
import { WorkflowManagerProvider } from "../../contexts/WorkflowManagerContext";
import { queryClient } from "../../queryClient";
import { TRPCProvider } from "../../trpc/Provider";
import {
  AssistantDock,
  ASSISTANT_DOCK_WIDTH_PX
} from "../assistant/AssistantDock";
import { resolveAssetUrlsIn } from "../assetSubstitution";
import { seedDemoAuth, seedDemoSecrets } from "../demoEngine";
import { installDemoAppInstances } from "./demoAppInstances";
import { useMediaReadiness, type PendingMediaHandler } from "../mediaReadiness";
import { useVideoPlayhead } from "../videoPlayhead";
import type { AppCastDoc, DocDemoCast, SketchDocCast, ScriptCastDoc, StoryboardCastDoc } from "./docCastTypes";
import { disposeDocState, docStateAt, seedDocState } from "./docReplay";

/** Renders the production component for the cast's surface. */
function DocSurfaceView({
  cast,
  doc
}: {
  cast: DocDemoCast;
  doc: DocDemoCast["doc"];
}): React.JSX.Element {
  switch (cast.surface) {
    case "sketch":
      return (
        <SketchEditorSurface
          documentId={cast.docId}
          doc={doc as SketchDocCast["doc"]}
          ariaLabel={cast.name}
        />
      );
    case "script":
      return <ScriptEditorSurface scriptId={cast.docId} doc={doc as ScriptCastDoc} />;
    case "storyboard":
      return <StoryboardEditorSurface boardId={cast.docId} doc={doc as StoryboardCastDoc} />;
    case "jsscript":
      return <JsScriptEditorSurface scriptId={cast.docId} />;
    case "app": {
      const app = doc as AppCastDoc;
      return (
        <AppRuntimeView
          workflow={app.workflow}
          data={app.document.ui as Data}
          document={app.document}
        />
      );
    }
  }
}

export interface DocDemoPlayerProps {
  cast: DocDemoCast;
  /** Elapsed time into the cast, in milliseconds. */
  timeMs: number;
  /** Width of the assistant dock in px. Pass 0 to hide it. */
  assistantWidthPx?: number;
  /**
   * Maps a pinned file from the cast's `assets` manifest to a host URL
   * (Remotion `staticFile`, the demo page's public dir). Required only by a
   * cast that carries `assets`; casts with inline `data:` media need nothing.
   */
  resolveAssetUrl?: (file: string) => string;
  /**
   * Where to park every `<video>` on the surface, in media time. A rendered
   * clip on a shot card otherwise sits on its first frame, which is exactly
   * what a still looks like. Omit to leave the elements alone.
   */
  mediaTimeMs?: number;
  /** Called with a promise per not-yet-decoded video so a frame renderer can
   *  block the capture until media is paintable (see ../mediaReadiness.ts). */
  onPendingMedia?: PendingMediaHandler;
  style?: React.CSSProperties;
  /** Focus targets forwarded to the assistant dock for anchored scrolling. */
  focusIds?: readonly string[];
}

/** Self-contained document surface. `timeMs` may change every frame. */
export function DocDemoPlayer({
  cast,
  timeMs,
  assistantWidthPx = ASSISTANT_DOCK_WIDTH_PX,
  resolveAssetUrl,
  mediaTimeMs,
  onPendingMedia,
  style,
  focusIds = []
}: DocDemoPlayerProps): React.JSX.Element {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  useVideoPlayhead(rootRef, mediaTimeMs);
  useMediaReadiness(rootRef, timeMs, onPendingMedia);

  // The document surfaces read the same globals the graph canvas does: shot
  // cards and asset views throw with no user, and model pickers flash an
  // "API key missing" banner mid-replay with no secrets.
  useState(() => {
    seedDemoAuth();
    seedDemoSecrets();
    if (cast.surface === "app") {
      installDemoAppInstances();
    }
  });

  const doc = useMemo(
    () =>
      resolveAssetUrlsIn(
        docStateAt(cast, timeMs),
        cast.assets,
        resolveAssetUrl
      ),
    [cast, timeMs, resolveAssetUrl]
  );

  const [jsScript] = useState(createJsScriptInstance);
  const [script] = useState(createScriptInstance);
  const [storyboard] = useState(createStoryboardInstance);

  // Seed synchronously before paint so each frame's DOM reflects exactly the
  // cast state at `timeMs`, the same way the other two players seek.
  useLayoutEffect(() => {
    seedDocState(cast, doc, timeMs, jsScript.store, script.store, storyboard.store);
  }, [cast, doc, timeMs, jsScript, script, storyboard]);

  useEffect(() => () => disposeDocState(cast, jsScript.store, script.store, storyboard.store), [cast, jsScript, script, storyboard]);

  return (
    // Several surfaces call react-router hooks (navigation to a linked script,
    // timeline, or asset); a MemoryRouter supplies the Router context.
    <MemoryRouter>
      <TRPCProvider>
        <ThemeRoot theme={ThemeNodetool}>
          <WorkflowManagerProvider queryClient={queryClient}>
            <div
              ref={rootRef}
              data-demo-player
              data-doc-surface={cast.surface}
              style={{
                display: "flex",
                width: "100%",
                height: "100%",
                overflow: "hidden",
                ...style
              }}
            >
              <div
                data-focus-id="document-surface"
                role="region"
                aria-label={t("i18n-next93.docDemoPlayer.documentSurface")}
                style={{ flex: 1, minWidth: 0, overflow: "hidden" }}
              >
                <JsScriptProvider instance={jsScript}>
                  <ScriptProvider instance={script}>
                    <StoryboardProvider instance={storyboard}>
                      <DocSurfaceView cast={cast} doc={doc} />
                    </StoryboardProvider>
                  </ScriptProvider>
                </JsScriptProvider>
              </div>
              {assistantWidthPx > 0 && (
                <AssistantDock
                  events={cast.assistant}
                  timeMs={timeMs}
                  title={cast.assistantTitle}
                  model={cast.assistantModel}
                  focusIds={focusIds}
                  style={{ width: assistantWidthPx, flexShrink: 0 }}
                />
              )}
            </div>
          </WorkflowManagerProvider>
        </ThemeRoot>
      </TRPCProvider>
    </MemoryRouter>
  );
}

export default DocDemoPlayer;
