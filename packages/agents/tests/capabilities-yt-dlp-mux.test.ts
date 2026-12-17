/**
 * `yt_dlp` with a `+` selector downloads each side with its own yt-dlp call
 * and muxes them in process, so no ffmpeg runs.
 *
 * A stub `yt-dlp` shell script on PATH copies a video-only or an audio-only
 * fixture to the `-o` template and prints what `--print` asks for. A trap
 * `ffmpeg` on the same PATH records any call. The network guard is stubbed:
 * its own tests cover it, and the URL here is never fetched.
 */

import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ProcessingContext } from "@nodetool-ai/runtime";
import { createLocalWorkspace } from "@nodetool-ai/runtime";
import { resolveFfmpegPath } from "@nodetool-ai/runtime/ffmpeg-codecs";
import { streamCodecs } from "@nodetool-ai/runtime/media";
import { generateMedia } from "@nodetool-ai/runtime/media/testing";

vi.mock("../src/network-guard.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/network-guard.js")>()),
  assertFetchUrlAllowed: () => undefined,
  assertResolvedHostAllowed: async () => undefined
}));

const { toolFromCapability } = await import("../src/capabilities/adapters.js");
const { UNGATED, createCapabilityRun } = await import("../src/capabilities/invoke.js");
const { ytDlp } = await import("../src/capabilities/media.js");

let dir: string;
let workspace: string;
let callLog: string;
let ffmpegMarker: string;
const oldPath = process.env.PATH ?? "";
const oldFfmpegPath = process.env.NODETOOL_FFMPEG_PATH;

beforeAll(async () => {
  const realFfmpeg = resolveFfmpegPath();
  if (realFfmpeg) {
    process.env.NODETOOL_FFMPEG_PATH = realFfmpeg;
  }
  dir = await mkdtemp(path.join(tmpdir(), "yt-dlp-mux-"));
  workspace = path.join(dir, "workspace");
  const binDir = path.join(dir, "bin");
  await mkdir(workspace);
  await mkdir(binDir);
  callLog = path.join(dir, "calls.log");
  ffmpegMarker = path.join(dir, "ffmpeg-ran");
  const video = path.join(dir, "video-only.mp4");
  const audio = path.join(dir, "audio-only.m4a");
  await generateMedia({ outPath: video, video: { source: "testsrc2=size=64x48:rate=24:duration=1" } });
  await generateMedia({ outPath: audio, audio: { source: "sine=frequency=440:duration=1" } });

  const ytDlpScript = `#!/bin/sh
echo "$*" >> '${callLog}'
outtmpl=""
format=""
print_id=0
probe=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dump-single-json) probe=1; shift ;;
    -o) outtmpl="$2"; shift 2 ;;
    -f) format="$2"; shift 2 ;;
    --print) [ "$2" = "after_move:format_id" ] && print_id=1; shift 2 ;;
    *) shift ;;
  esac
done
if [ "$probe" -eq 1 ]; then
  if [ "$format" = "bv+ba/b" ]; then
    echo '{"format_id":"18"}'
  else
    echo '{"requested_formats":[{"format_id":"137"},{"format_id":"140"}]}'
  fi
  exit 0
fi
case "$format" in
  *137*) src='${video}'; fid=137; ext=mp4 ;;
  *) src='${audio}'; fid=140; ext=m4a ;;
esac
out=$(printf '%s' "$outtmpl" | sed "s/%(id)s/clip1/; s/%(format_id)s/$fid/; s/%(ext)s/$ext/")
case "$outtmpl" in
  # yt-dlp skips a download whose file exists and still prints its path.
  existing/*) out="projects/abc/clip.f$fid.$ext" ;;
  *) mkdir -p "$(dirname "$out")"; /bin/cp "$src" "$out" ;;
esac
[ "$print_id" -eq 1 ] && echo "$fid"
echo "$out"
`;
  await writeFile(path.join(binDir, "yt-dlp"), ytDlpScript, "utf8");
  await writeFile(path.join(binDir, "ffmpeg"), `#!/bin/sh\ntouch '${ffmpegMarker}'\nexit 1\n`, "utf8");
  await chmod(path.join(binDir, "yt-dlp"), 0o755);
  await chmod(path.join(binDir, "ffmpeg"), 0o755);
  process.env.PATH = `${binDir}:${oldPath}`;
});

afterAll(async () => {
  process.env.PATH = oldPath;
  if (oldFfmpegPath === undefined) {
    delete process.env.NODETOOL_FFMPEG_PATH;
  } else {
    process.env.NODETOOL_FFMPEG_PATH = oldFfmpegPath;
  }
  await rm(dir, { recursive: true, force: true });
});

function runYtDlp(params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const tool = toolFromCapability(ytDlp.spec, ytDlp.impl, (context) =>
    createCapabilityRun({ context, gate: UNGATED })
  );
  const context = { workspace: createLocalWorkspace(workspace) } as unknown as ProcessingContext;
  return tool.process(context, params) as Promise<Record<string, unknown>>;
}

describe("yt_dlp without ffmpeg", () => {
  it("yt_dlp downloads both sides of the default selector and muxes one file", async () => {
    const result = await runYtDlp({ url: "https://example.com/v" });

    expect(result).toMatchObject({ success: true, output_file: "downloads/yt-dlp/clip1.mp4" });
    const calls = (await readFile(callLog, "utf8")).trim().split("\n");
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain("-f bv*+ba/b ");
    expect(calls[1]).toContain('-f [format_id="137"] ');
    expect(calls[2]).toContain('-f [format_id="140"] ');
    for (const line of calls) expect(line).not.toMatch(/--merge-output-format|--remux-video|-x /);

    const out = path.join(workspace, "downloads/yt-dlp/clip1.mp4");
    expect(await streamCodecs(out)).toEqual({ video: "h264", audio: "aac" });
    // The per-format files are removed once muxed.
    expect(await readdir(path.join(workspace, "downloads/yt-dlp"))).toEqual(["clip1.mp4"]);
    await expect(stat(ffmpegMarker)).rejects.toThrow();
  });

  it("downloads the combined fallback chosen for the complete selector", async () => {
    const result = await runYtDlp({ url: "https://example.com/v", format: "bv+ba/b", output_file: "fallback/clip.%(ext)s" });
    expect(result).toMatchObject({ success: true, output_file: "fallback/clip.m4a" });
    const calls = (await readFile(callLog, "utf8")).trim().split("\n");
    expect(calls.at(-2)).toContain("-f bv+ba/b ");
    expect(calls.at(-1)).toContain('-f [format_id="18"] ');
  });

  it("names the formats when the requested container cannot hold them", async () => {
    const result = await runYtDlp({
      url: "https://example.com/v",
      format: "bv+ba",
      output_file: "out/clip.webm"
    });
    expect(String(result["error"])).toMatch(
      /format "\[format_id="137"\]" \(clip\.f137\.mp4\) and format "\[format_id="140"\]" \(clip\.f140\.m4a\) could not be muxed: Cannot stream-copy h264 video with aac audio into webm/
    );
  });

  it("neither muxes nor removes a printed path in another project's folder", async () => {
    const other = path.join(workspace, "projects/abc");
    await mkdir(path.join(other, ".nodetool"), { recursive: true });
    await writeFile(path.join(other, "clip.f137.mp4"), "theirs-video");
    await writeFile(path.join(other, "clip.f140.m4a"), "theirs-audio");

    const result = await runYtDlp({
      url: "https://example.com/v",
      format: "bv+ba",
      output_file: "existing/clip.mp4"
    });

    expect(result["success"]).toBe(false);
    expect(String(result["error"])).toMatch(/folder of another project/);
    expect(await readFile(path.join(other, "clip.f137.mp4"), "utf8")).toBe("theirs-video");
    expect(await readFile(path.join(other, "clip.f140.m4a"), "utf8")).toBe("theirs-audio");
    expect((await readdir(other)).sort()).toEqual([".nodetool", "clip.f137.mp4", "clip.f140.m4a"]);
  });

  it("refuses a template that yt-dlp and the workspace read as different files", async () => {
    // yt-dlp writes `workspace/dl/x.f137.mp4` literally under its cwd, while
    // the workspace reads `workspace/dl/...` as `dl/...`. Without a refusal
    // the mux and the cleanup would open and remove the creator's own file.
    await mkdir(path.join(workspace, "dl"), { recursive: true });
    await writeFile(path.join(workspace, "dl/x.f137.mp4"), "creators-own");
    await writeFile(path.join(workspace, "dl/x.f140.m4a"), "creators-audio");

    const result = await runYtDlp({
      url: "https://example.com/v",
      format: "bv+ba",
      output_file: "workspace/dl/x.%(ext)s"
    });

    expect(result["success"]).not.toBe(true);
    expect(String(result["error"])).toMatch(/does not name the same file|different file/);
    expect(await readFile(path.join(workspace, "dl/x.f137.mp4"), "utf8")).toBe("creators-own");
    expect(await readFile(path.join(workspace, "dl/x.f140.m4a"), "utf8")).toBe("creators-audio");
    // yt-dlp was never started, so nothing was downloaded beside it.
    await expect(stat(path.join(workspace, "workspace"))).rejects.toThrow();
  });

  it("refuses a merge inside parentheses before running yt-dlp", async () => {
    const result = await runYtDlp({ url: "https://example.com/v", format: "(bv+ba)/b" });
    expect(String(result["error"])).toMatch(/merges inside parentheses/);
  });

  it("refuses a side of + that would be read as an option", async () => {
    const result = await runYtDlp({ url: "https://example.com/v", format: "bv+--exec" });
    expect(String(result["error"])).toMatch(/cannot start with/);
  });
});
