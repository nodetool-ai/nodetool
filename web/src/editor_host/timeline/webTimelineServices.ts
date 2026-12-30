import { lazy } from "react";
import { fablesynthDevices } from "@nodetool-ai/timeline-editor/instruments";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import { getAssetMediaUrl } from "@nodetool-ai/editor-kit/assetMedia";
import { createClipClipboard, type ClipClipboard, type TimelineServices } from "@nodetool-ai/timeline-editor/services";

import { useAssetRevisionStore } from "../../stores/AssetRevisionStore";
import { useAssetStore } from "../../stores/AssetStore";
import { openBugReport } from "../../stores/BugReportStore";
import { useConflictStore } from "../../stores/ConflictStore";
import { useDocumentDraftStore } from "../../stores/DocumentDraftStore";
import { registerDocumentSync } from "../../stores/documentSync";
import { modelKindForBinding, useLastModelStore } from "../../stores/lastModelStore";
import { trpcClient } from "../../trpc/client";
import ReportBugButton from "../../components/support/ReportBugButton";
import {
  consumeVstHostAppliedState,
  isVstHostMutationInFlight,
  vstBridge
} from "./components/daw/devices/vstBridge";
import { useTimelineLayoutStore } from "./TimelineLayoutStore";
import { acknowledgePersistedMediaEdits } from "./hooks/directGenPending";
import { loadAudioPeaks } from "../audioPeaks";
import { resolveStaticMediaUri } from "../../utils/resolveMediaUri";
import { bakeAudioAnimation } from "../../utils/timelineAudioBake";
import { isolateSubject } from "../../utils/timelineIsolateSubject";
import { webExportServices } from "./exportServices";
import { createBrowserStepPatternLibrary } from "./browserStepPatternLibrary";
import { guardWebHostCall, isWebHostActive } from "../webEditorHost";

const VstDevice = lazy(() => import("./components/daw/devices/VstInstrument"));

async function loadFontStyles(family: string, weights: string): Promise<string> {
  const base = "/api/assets/packages/timeline/fonts/google";
  const query = weights ? `?weights=${encodeURIComponent(weights)}` : "";
  const response = await fetch(`${base}/${encodeURIComponent(family)}/css${query}`);
  if (!response.ok) {
    throw new Error(`Could not load ${family} (${response.status}).`);
  }
  return response.text();
}

// Project-specific host wrappers share the backend that can resolve copied media.
const clipboards = new WeakMap<CoreHost["documents"], ClipClipboard>();

function clipboardFor({ documents }: CoreHost): ClipClipboard {
  let clipboard = clipboards.get(documents);
  if (!clipboard) {
    clipboard = createClipClipboard();
    clipboards.set(documents, clipboard);
  }
  return clipboard;
}

/** The data and commands supplied by the workspace to one timeline. */
export function createWebTimelineServices(host: CoreHost): TimelineServices {
  return {
    ...webExportServices,
    liveDevices: fablesynthDevices,
    clipClipboard: clipboardFor(host),
    stepPatternLibrary: createBrowserStepPatternLibrary(),
    notify: host.notify,
    readOnly: host.readOnly,
    conflicts: useConflictStore,
    watchDraft: (id, watcher) => registerDocumentSync("timelinesequence", id, watcher),
    publishDraft(id, status, writer) {
      if (!isWebHostActive(host)) {
        return;
      }
      useDocumentDraftStore.getState().setTimelineStatus(id, writer, status);
    },
    onPersisted: acknowledgePersistedMediaEdits,
    getSequence: (input) =>
      guardWebHostCall(host, () => trpcClient.timeline.get.query(input)),
    updateSequence: (input) =>
      guardWebHostCall(host, () => trpcClient.timeline.update.mutate(input)),
    createClip: (input) =>
      guardWebHostCall(host, () => trpcClient.timeline.clips.create.mutate(input)),
    bakeAudioAnimation: (id, body) =>
      guardWebHostCall(host, () => bakeAudioAnimation(id, body)),
    isolateSubject: (id, body) =>
      guardWebHostCall(host, () => isolateSubject(id, body)),
    rememberModel(binding, choice) {
      if (!isWebHostActive(host)) {
        return;
      }
      const kind = modelKindForBinding(binding);
      if (kind) {
        useLastModelStore.getState().remember(kind, choice);
      }
    },
    loadAudioPeaks,
    loadFontStyles,
    layout: useTimelineLayoutStore,
    revisions: useAssetRevisionStore,
    resolveStaticMediaUri: (uri) => resolveStaticMediaUri(uri) || null,
    getCachedAssetUrl(id) {
      const asset = useAssetStore.getState().queryClient?.getQueryData(["asset", id]);
      return asset ? getAssetMediaUrl(asset) : null;
    },
    openBugReport,
    ReportBugButton,
    vst: vstBridge(),
    VstDevice,
    consumeVstHostAppliedState,
    isVstHostMutationInFlight
  };
}
