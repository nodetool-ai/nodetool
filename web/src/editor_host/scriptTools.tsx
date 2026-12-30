import { useMemo, type ReactElement, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import {
  createScriptInstance,
  ScriptProvider,
  ScriptToolsProvider,
  ScriptTakeWaveform,
  useOptionalScriptInstance,
  useScriptTools,
  type ScriptTakeWaveformProps,
  type ScriptTake,
  type ScriptTools
} from "@nodetool-ai/script-editor";
import { workspaceScriptStore } from "./script/ScriptStore";
import { voiceLine } from "./script/scriptVoicing";
import { playTake } from "./script/playTake";
import { syncLineClipToTimeline } from "./scriptTimelineSync";
import { useInStudio } from "../studio/StudioContext";
import { STUDIO_VOICE } from "../studio/curatedModels";
import { queryClient } from "../queryClient";
import { useAssetRevision } from "../stores/AssetRevisionStore";
import { loadAudioPeaks } from "./audioPeaks";
import ScriptSpeakerAvatar from "./script/ScriptSpeakerAvatar";
import { takeWorkflowMedia } from "./script/scriptWorkflowMedia";
import { SendToWorkflowButton } from "../components/workflows/SendToWorkflowMenu";
import { useWebEditorHost } from "./webEditorHost";

export function WebScriptTakeWaveform(props: ScriptTakeWaveformProps): ReactElement {
  const { assetId } = props.take;
  const revision = useAssetRevision(assetId);
  const { data } = useQuery({
    queryKey: ["script-take-peaks", assetId, revision],
    queryFn: ({ signal }) => loadAudioPeaks(assetId, 2000, signal),
    enabled: Boolean(assetId),
    staleTime: Infinity,
    retry: false
  }, queryClient);
  const peaks = useMemo(() => data && Float32Array.from(data.peaks), [data]);
  return <ScriptTakeWaveform {...props} peaks={peaks} durationMs={data?.duration_ms} />;
}

function TakeActions({ take, tooltip }: { take: ScriptTake; tooltip: string }): ReactElement {
  const items = useMemo(() => [takeWorkflowMedia(take)], [take]);
  return <SendToWorkflowButton items={items} tooltip={tooltip} />;
}

/** The tab, setup review and timeline panel all edit the workspace draft. */
export function WebScriptTools({ children, linkedLine }: {
  children: ReactNode;
  linkedLine?: ScriptTools["linkedLine"];
}): ReactElement {
  const host = useWebEditorHost();
  const external = useOptionalScriptInstance();
  const parent = useScriptTools();
  const instance = useMemo(() => external ?? createScriptInstance({ store: workspaceScriptStore }), [external]);
  const studio = useInStudio();
  const tools = useMemo<ScriptTools>(() => ({
    defaultVoice: studio && STUDIO_VOICE ? {
      provider: String(STUDIO_VOICE.provider),
      model: STUDIO_VOICE.id,
      voice: STUDIO_VOICE.selected_voice || STUDIO_VOICE.voices?.[0] || ""
    } : undefined,
    voiceLine,
    playTake,
    speakerAvatar: ScriptSpeakerAvatar,
    onTakeChanged: syncLineClipToTimeline,
    waveform: WebScriptTakeWaveform,
    takeActions: TakeActions,
    linkedLine
  }), [studio, linkedLine]);

  if (external && parent.voiceLine && !linkedLine) {
    return <>{children}</>;
  }
  return <EditorHostProvider host={host}>
    <ScriptProvider instance={instance}>
      <ScriptToolsProvider tools={tools}>{children}</ScriptToolsProvider>
    </ScriptProvider>
  </EditorHostProvider>;
}
