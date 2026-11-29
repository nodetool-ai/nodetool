// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, AudioRef, VideoRef } from "../types.js";

// YouTube Downloader — lib.video.download.YtDlpDownload
export type YtDlpDownloadInputs = {
  /** URL of the media to download */
  url?: Connectable<string>;
  /** Download mode: video, audio, or metadata only */
  mode?: Connectable<"video" | "audio" | "metadata">;
  /** yt-dlp format selector (e.g., 'best', 'bestvideo+bestaudio'). Each side of a top-level '+' downloads on its own and the two are muxed without re-encoding. 'best' means 'bv*+ba/b'. */
  format_selector?: Connectable<string>;
  /** Container for a muxed video and audio download: auto, mp4, mov, webm or mkv. Auto picks webm or mp4 when it holds both codecs, else mkv. A selector with no '+' keeps the downloaded file's own container. */
  container?: Connectable<string>;
  /** Download subtitles if available */
  subtitles?: Connectable<boolean>;
  /** Comma-separated subtitle language codes in yt-dlp syntax (e.g., 'en,en-US,en-GB', 'de.*', 'all'). Only used when Subtitles is enabled. */
  sub_langs?: Connectable<string>;
  /** Download thumbnail if available */
  thumbnail?: Connectable<boolean>;
  /** Overwrite existing files */
  overwrite?: Connectable<boolean>;
  /** Rate limit in KB/s (0 = unlimited) */
  rate_limit_kbps?: Connectable<number>;
  /** Timeout in seconds */
  timeout?: Connectable<number>;
};

export interface YtDlpDownloadOutputs {
  video: VideoRef;
  audio: AudioRef;
  metadata: Record<string, any>;
  subtitles: string;
  thumbnail: ImageRef;
}

/**
 * Download media from URLs using yt-dlp.
 * download, video, audio, youtube, media, yt-dlp, metadata, subtitles
 *
 * Use cases:
 * - Download videos from YouTube and other platforms
 * - Extract audio from video URLs
 * - Retrieve video/audio metadata without downloading
 * - Download subtitles and thumbnails
 */
export function ytDlpDownload(inputs: YtDlpDownloadInputs, options?: NodeOptions): NodeWithOutputs<YtDlpDownloadOutputs> {
  return createNode("lib.video.download.YtDlpDownload", inputs, { id: options?.id, outputNames: ["video", "audio", "metadata", "subtitles", "thumbnail"], outputTypes: {"video":"video","audio":"audio","metadata":"dict","subtitles":"str","thumbnail":"image"} });
}
