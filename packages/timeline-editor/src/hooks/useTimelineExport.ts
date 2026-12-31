/**
 * useTimelineExport — drives the offline {@link renderTimeline} export from the
 * timeline editor and downloads the result.
 *
 * Reads the current document once and resolves clip assets through the host.
 * The format the caller picks decides both the
 * encode and the file extension — MP4, WebM, a zip of PNGs, or a WAV or MP3
 * of the audio mixdown alone.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { useHost } from "@nodetool-ai/editor-kit/host";
import type { ResolvedMediaUrl } from "@nodetool-ai/editor-kit/ports";
import { isPackageAssetUri } from "@nodetool-ai/protocol";
import { useTimelineInstance } from "../stores/TimelineInstance.js";
import { packageClipMediaUrl } from "../components/packageClipMedia.js";
import {
  renderTimeline,
  type BrowserExportFormat,
  type RenderProgress
} from "../components/render/TimelineRenderer.js";
import {
  renderTimelineAudioFile,
  type WavBitDepth
} from "../components/render/encodeAudio.js";

/** What the export can write: a video container, PNG stills, or audio only. */
export type TimelineExportFormat = BrowserExportFormat | "wav" | "mp3";

/** The render choices the export dialog collects. */
export interface TimelineExportOptions {
  /** Container to write. Default MP4. */
  format?: TimelineExportFormat;
  /**
   * Keep the alpha channel. `renderTimeline` refuses `mp4` with alpha, so the
   * error surfaces the same way any other render failure does.
   */
  alpha?: boolean;
  /** WAV sample format. Default 16-bit. */
  audioBitDepth?: WavBitDepth;
  /** Sample rate of a WAV or MP3, in Hz. Default 48 kHz. */
  audioSampleRate?: number;
}

export interface UseTimelineExportResult {
  /**
   * Render + download the timeline. Resolves when the file is saved. `format`
   * defaults to MP4; the extension follows what was actually written.
   */
  exportVideo: (
    filename?: string,
    options?: TimelineExportOptions
  ) => Promise<void>;
  /**
   * Render to a new asset in `folderId` or the library root when null.
   * A host can supply `saveExport` to link the asset to its source sequence.
   */
  saveAsAsset: (
    folderId: string | null,
    filename?: string,
    options?: TimelineExportOptions
  ) => Promise<void>;
  /** Abort an in-flight render. */
  cancel: () => void;
  /** Dismiss a surfaced error. */
  clearError: () => void;
  isExporting: boolean;
  progress: RenderProgress | null;
  error: string | null;
}

function sanitizeFilename(name: string): string {
  const base = name
    .trim()
    .replace(/[^\w.-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return base.length > 0 ? base : "timeline";
}

function downloadBlob(
  bytes: Uint8Array | Blob,
  mimeType: string,
  filename: string
): void {
  // Muxer bytes are backed by a plain ArrayBuffer (the cast satisfies the
  // BlobPart typing under the current TS lib). A PNG-sequence zip already is a
  // Blob and is passed through without another copy.
  const blob =
    bytes instanceof Blob
      ? bytes
      : // SAFETY: muxer bytes sit on a plain ArrayBuffer, which `Uint8Array`
        // widens to ArrayBufferLike under the current TS lib.
        new Blob([bytes as BlobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Defer revoking the object URL so the browser has time to initiate the
  // download before we release the blob. Without this delay, Firefox and large
  // files may have the download cancelled before it starts.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function clipEndMs(clip: { startMs: number; durationMs: number }): number {
  return clip.startMs + clip.durationMs;
}

/** Minimum time between non-terminal progress state updates, in ms. */
const PROGRESS_UPDATE_INTERVAL_MS = 250;

export function useTimelineExport(): UseTimelineExportResult {
  // `tracks`/`clips`/etc. are only read once, at click time, inside
  // `exportVideo` — reading them via the store api (instead of a reactive
  // selector) means drag/trim/slider ticks that replace `clips` no longer
  // re-render this hook's owner (the whole editor shell).
  const { doc: store, services } = useTimelineInstance();
  const host = useHost();
  const { media, notify, readOnly } = host;

  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState<RenderProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  // Closing the editor must not leave a render running against a dead view.
  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    []
  );

  const clearError = useCallback(() => setError(null), []);

  // Shared render core: renders the sequence to MP4 bytes and hands them to a
  // `sink` (download or save-as-asset). Owns the progress / cancel / error
  // lifecycle so both public actions behave identically.
  const runExport = useCallback(
    async (
      sink: (
        bytes: Uint8Array | Blob,
        mimeType: string,
        name: string,
        extension: string,
        sequenceId: string | null,
        signal: AbortSignal
      ) => void | Promise<void>,
      filename?: string,
      options?: TimelineExportOptions
    ) => {
      if (abortRef.current) {
        return;
      } // already running
      const controller = new AbortController();
      abortRef.current = controller;
      setIsExporting(true);
      setError(null);
      setProgress({ phase: "preparing", frame: 0, totalFrames: 0, ratio: 0 });

      const leases: ResolvedMediaUrl[] = [];
      let finished = false;
      const resolveUrl = async (
        assetId: string
      ): Promise<string | undefined> => {
        const packageUrl = packageClipMediaUrl(
          assetId,
          services.resolveStaticMediaUri
        );
        if (packageUrl) {
          return packageUrl;
        }
        try {
          const locator = isPackageAssetUri(assetId)
            ? assetId
            : { asset_id: assetId };
          const url = await media.resolve(locator, {
            signal: controller.signal
          });
          if (!url) {
            return undefined;
          }
          if (finished || controller.signal.aborted) {
            media.release?.(url);
            return undefined;
          }
          leases.push(url);
          return url;
        } catch {
          return undefined;
        }
      };
      // A set saved since its Blender bake makes the bake stale.
      const model3dAssetRevision = async (
        assetId: string
      ): Promise<string | undefined> => {
        if (isPackageAssetUri(assetId)) {
          return undefined;
        }
        try {
          return (
            (await media.get(assetId, controller.signal)).updated_at ??
            undefined
          );
        } catch {
          // An unreadable asset skips the revision check, as it does in preview.
          return undefined;
        }
      };

      // Coalesce per-frame progress into React state: at most one update per
      // `PROGRESS_UPDATE_INTERVAL_MS`, plus every integer-percent change, plus
      // the terminal update (ratio 1) so the dialog always reaches 100%.
      let lastProgressPercent = -1;
      let lastProgressAtMs = 0;
      const handleProgress = (next: RenderProgress): void => {
        const percent = Math.round(next.ratio * 100);
        const now = Date.now();
        const isTerminal = next.ratio >= 1;
        if (
          isTerminal ||
          percent !== lastProgressPercent ||
          now - lastProgressAtMs >= PROGRESS_UPDATE_INTERVAL_MS
        ) {
          lastProgressPercent = percent;
          lastProgressAtMs = now;
          if (!finished && !controller.signal.aborted) {
            setProgress(next);
          }
        }
      };

      try {
        const state = store.getState();
        const sequenceId = state.sequenceId;
        const clipsDurationMs = state.clips.reduce(
          (max, clip) => Math.max(max, clipEndMs(clip)),
          0
        );
        // The export ends where the content ends, as the preview's scrubber
        // does. The stored `durationMs` is only set on load, so after the
        // sequence shrinks it would append black and silence. It is kept only
        // for an empty sequence.
        const exportDurationMs =
          state.clips.length > 0 ? clipsDurationMs : state.durationMs;
        if (exportDurationMs <= 0) {
          throw new Error("Add a clip before exporting.");
        }

        if (options?.format === "wav" || options?.format === "mp3") {
          const audio = await renderTimelineAudioFile({
            format: options.format,
            bitDepth: options.audioBitDepth,
            sampleRate: options.audioSampleRate,
            tracks: state.tracks,
            clips: state.clips,
            durationMs: exportDurationMs,
            tempo: state.tempo,
            music: state.music,
            master: state.master,
            resolveUrl,
            media,
            vst: services.vst,
            liveDevices: services.liveDevices,
            signal: controller.signal,
            onProgress: handleProgress
          });
          if (controller.signal.aborted) {
            return;
          }
          await sink(
            audio.bytes,
            audio.mimeType,
            sanitizeFilename(filename ?? "timeline"),
            audio.extension,
            sequenceId,
            controller.signal
          );
          return;
        }

        const { bytes, mimeType, extension, degradations } =
          await renderTimeline({
            tracks: state.tracks,
            clips: state.clips,
            mediaTracks: state.mediaTracks,
            width: state.width,
            height: state.height,
            fps: state.fps,
            durationMs: exportDurationMs,
            tempo: state.tempo,
            music: state.music,
            master: state.master,
            camera2d: state.camera2d,
            format: options?.format,
            alpha: options?.alpha,
            resolveUrl,
            model3dAssetRevision,
            media,
            vst: services.vst,
            liveDevices: services.liveDevices,
            loadFontStyles: services.loadFontStyles,
            signal: controller.signal,
            onProgress: handleProgress
          });
        if (controller.signal.aborted) {
          return;
        }
        // A 3D clip whose alpha bake this browser could not play was drawn
        // from its live proxy instead, so the file is not quite the baked
        // picture — said once, rather than left to be noticed (§R6).
        if (degradations.length > 0) {
          notify.notify({
            severity: "warning",
            message:
              `${degradations.length} baked 3D clip` +
              `${degradations.length === 1 ? "" : "s"} could not be decoded ` +
              "in this browser and rendered from the live 3D layer instead."
          });
        }
        // No sink was passed to the renderer, so the file came back whole.
        if (bytes === null) {
          throw new Error("The export produced no file.");
        }
        await sink(
          bytes,
          mimeType,
          sanitizeFilename(filename ?? "timeline"),
          extension,
          sequenceId,
          controller.signal
        );
      } catch (err) {
        if (
          !controller.signal.aborted &&
          !(err instanceof DOMException && err.name === "AbortError")
        ) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        finished = true;
        abortRef.current = null;
        setIsExporting(false);
        setProgress(null);
        for (const url of leases) {
          media.release?.(url);
        }
      }
    },
    [store, media, notify, services]
  );

  const exportVideo = useCallback(
    (filename?: string, options?: TimelineExportOptions) =>
      runExport(
        (bytes, mimeType, name, extension) => {
          downloadBlob(bytes, mimeType, `${name}.${extension}`);
          services.onExport?.("video");
          notify.notify({
            severity: "success",
            message: `Exported ${name}.${extension}.`
          });
        },
        filename,
        options
      ),
    [runExport, services, notify]
  );

  const saveAsAsset = useCallback(
    (
      folderId: string | null,
      filename?: string,
      options?: TimelineExportOptions
    ) => {
      if (readOnly || services.readOnly) {
        setError("A read-only timeline cannot save an export to assets.");
        return Promise.resolve();
      }
      // Some hosts expose the active project through a getter. Pin it before
      // rendering so a later tab switch cannot redirect this upload.
      const projectId = host.projectId ?? store.getState().sequenceProjectId ?? undefined;
      return runExport(
        async (bytes, mimeType, name, extension, sequenceId, signal) => {
          // SAFETY: the same plain-ArrayBuffer muxer bytes as `downloadBlob`.
          const file = new File([bytes as BlobPart], `${name}.${extension}`, {
            type: mimeType
          });
          if (services.saveExport) {
            await services.saveExport(file, folderId, sequenceId, {
              projectId,
              signal
            });
          } else {
            await media.upload(
              file,
              {
                name: file.name,
                projectId,
                parentId: folderId ?? undefined
              },
              signal
            );
          }
          if (signal.aborted) {
            return;
          }
          services.onExport?.("asset");
          notify.notify({
            severity: "success",
            message: "Saved timeline to assets."
          });
        },
        filename,
        options
      );
    },
    [runExport, services, readOnly, host, store, media, notify]
  );

  return {
    exportVideo,
    saveAsAsset,
    cancel,
    clearError,
    isExporting,
    progress,
    error
  };
}
