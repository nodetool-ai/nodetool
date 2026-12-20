// Turns the rendered landing-page masters into what the page serves: the
// hero reel, the agents section's redo reel, and the developers page's
// Vibe Race cut.
//
//   node scripts/encode-hero.mjs [--only <slug>] [--frame <n>]
//
// `remotion render` writes visually lossless masters (a 22 s reel comes out
// around 12 MB); the hero autoplays on first paint, so it ships re-encoded at
// roughly a third of that, in both codecs, with the WebP posters the
// <img> srcSet needs. Reads `out/hero-project*.mp4`, `out/sizzle.mp4`, `out/heroflow*.mp4`, `out/nodes-hero.mp4` and `out/redo.mp4`, and
// writes into `marketing/public/`.
//
// ffmpeg comes from Remotion's bundled binary, so this needs nothing on PATH
// beyond what a render already needs.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const DEMO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(DEMO, "out");
const PUBLIC = path.resolve(DEMO, "../marketing/public");

/** Overrides the hero's poster frame. The default is the assembled cut. */
const frameArg = process.argv.indexOf("--frame");
const HERO_POSTER_FRAME =
  frameArg === -1 ? 1040 : Number(process.argv[frameArg + 1]);
const FPS = 30;

const ffmpeg = (args) =>
  execFileSync("npx", ["remotion", "ffmpeg", "-v", "error", "-y", ...args], {
    cwd: DEMO,
    stdio: ["ignore", "inherit", "inherit"]
  });

/**
 * Remotion writes the master full-range (`yuvj420p`, `pc`), because that is
 * what a browser screenshot is. Video has to ship limited-range: a
 * full-range H.264 track is the one thing Safari and iOS will accept, decode,
 * and then decline to paint — you get the poster and no error. So remap the
 * samples rather than only retagging them, which would crush black and clip
 * white instead.
 */
const TO_LIMITED_RANGE = [
  "-vf", "scale=in_range=full:out_range=tv",
  "-color_range", "tv"
];

/**
 * mp4 + webm at the master's own size. Muted reels drop the audio track;
 * a reel with `audio` keeps its soundtrack for a player with controls.
 */
function encode(master, slug, audio) {
  const base = path.join(PUBLIC, slug);
  ffmpeg([
    "-i", master, ...TO_LIMITED_RANGE,
    "-c:v", "libx264", "-crf", "29", "-preset", "slow",
    "-pix_fmt", "yuv420p",
    ...(audio ? ["-c:a", "aac", "-b:a", "160k"] : ["-an"]),
    "-movflags", "+faststart",
    `${base}.mp4`
  ]);
  ffmpeg([
    "-i", master, ...TO_LIMITED_RANGE,
    "-c:v", "libvpx-vp9", "-crf", "46", "-b:v", "0",
    "-pix_fmt", "yuv420p",
    "-row-mt", "1", "-deadline", "good", "-cpu-used", "2",
    ...(audio ? ["-c:a", "libopus", "-b:a", "128k"] : ["-an"]),
    `${base}.webm`
  ]);
}

/** The poster the hero paints before the video is anywhere near loaded. */
async function poster(master, slug, widths, frame, fps) {
  const still = path.join(OUT, `${slug}-poster.png`);
  ffmpeg([
    "-ss", String(frame / fps),
    "-i", master, "-frames:v", "1", still
  ]);
  for (const [width, suffix] of widths) {
    await sharp(still)
      .resize({ width })
      .webp({ quality: 80 })
      .toFile(path.join(PUBLIC, `${slug}-poster${suffix}.webp`));
  }
  fs.rmSync(still);
}

const size = (file) =>
  `${(fs.statSync(file).size / 1e6).toFixed(1)} MB`;

const REELS = [
  { master: "hero-project", slug: "hero-project", frame: HERO_POSTER_FRAME, widths: [[1920, ""], [960, "-960"]] },
  { master: "hero-project-vertical", slug: "hero-project-vertical", frame: HERO_POSTER_FRAME, widths: [[1080, ""]] },
  // The studio page's hero: the beat-cut spot, posted on its "Cut." shot.
  // The page plays it muted, so the score is dropped with the rest.
  { master: "sizzle", slug: "hero-sizzle", frame: 612, widths: [[1920, ""], [960, "-960"]] },
  // Match the English poster to the opening frame for autoplay.
  { master: "heroflow", slug: "hero-flow", frame: 0, widths: [[1920, ""], [960, "-960"]] },
  // The Chinese, Japanese and Korean cuts of the same reel, for /zh, /ja and /ko.
  { master: "heroflow-zh", slug: "hero-flow-zh", frame: 600, widths: [[1920, ""], [960, "-960"]] },
  { master: "heroflow-ja", slug: "hero-flow-ja", frame: 600, widths: [[1920, ""], [960, "-960"]] },
  { master: "heroflow-ko", slug: "hero-flow-ko", frame: 600, widths: [[1920, ""], [960, "-960"]] },
  // The "Seven editors" tabs (src/heroflow/editors), each posted on its
  // finished state.
  ...["storyboard", "script", "timeline", "sketch", "3d", "game", "nodes"].map((id) => ({
    master: `surfaces/surface-${id}`,
    slug: `surface-${id}`,
    frame: 172,
    widths: [[1920, ""]]
  })),
  // The agents section: the wide shot of the board after the redo, with the
  // night card among five unchanged ones.
  { master: "redo", slug: "agent-redo", frame: 395, widths: [[1920, ""], [960, "-960"]] },
  // The /node-based-workflows hero (src/nodeshero), posted mid-run with
  // stills and clips in their nodes.
  { master: "nodes-hero", slug: "hero-nodes", frame: 330, widths: [[1920, ""], [960, "-960"]] },
  // The developers page: an agent session making the Kindle game's assets.
  // It plays with controls and sound. The poster is the hero mid-run.
  { master: "vibe-race", slug: "vibe-race", frame: 2055, fps: 60, audio: true, widths: [[1920, ""], [960, "-960"]] },
  // The /storyboards and /ai-video-editor walkthrough: beat sheet, locked
  // references, live board sync, and embedded cut. Poster shows the beat
  // sheet alongside its locked project references.
  { master: "beat-sheet-demo", slug: "beat-sheet-demo", frame: 820, widths: [[1920, ""], [960, "-960"]] }
];

/** Encodes one reel, so publishing it leaves the others' files alone. */
const onlyArg = process.argv.indexOf("--only");
const ONLY = onlyArg === -1 ? null : process.argv[onlyArg + 1];
const selected = ONLY ? REELS.filter((r) => r.slug === ONLY) : REELS;
if (selected.length === 0) {
  throw new Error(`No reel named ${ONLY}`);
}

for (const { master: name, slug, frame, widths, fps = FPS, audio = false } of selected) {
  const master = path.join(OUT, `${name}.mp4`);
  if (!fs.existsSync(master)) {
    console.log(`skip ${slug}: no master at out/${name}.mp4`);
    continue;
  }
  encode(master, slug, audio);
  await poster(master, slug, widths, frame, fps);
  console.log(
    `${slug}: ${size(path.join(PUBLIC, `${slug}.mp4`))} mp4, ` +
      `${size(path.join(PUBLIC, `${slug}.webm`))} webm, ` +
      `poster from frame ${frame}`
  );
}
