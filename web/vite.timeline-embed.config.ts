/** Build the English timeline viewer with the assets used by the demo films. */
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const configDir = dirname(fileURLToPath(import.meta.url));
const BASE = "/embed/timeline/";
const OUT_DIR = resolve(configDir, "../marketing/public/embed/timeline");
const FONT_SOURCE = resolve(configDir, "../packages/timeline/fonts");
const APP_FONT_PATH = "/api/assets/packages/timeline/fonts/";

/** The faces Kite, Serein and Cadence set text in, with their licenses. */
const EMBED_FONTS = [
  "Inter-Variable.ttf",
  "Inter-SemiBold.ttf",
  "Inter-ExtraBold.ttf",
  "SpaceGrotesk-Variable.ttf",
  "JetBrainsMono-Variable.ttf",
  "Lora-Variable.ttf",
  "Lora-Italic-Variable.ttf",
  "OFL-Inter.txt",
  "OFL-SpaceGrotesk.txt",
  "OFL-JetBrainsMono.txt",
  "OFL-Lora.txt"
] as const;

/**
 * Point fonts.css at fonts copied next to the page, drop the faces the demo
 * films do not use, and copy the rest.
 */
function embedFontsPlugin(): Plugin {
  return {
    name: "timeline-embed-fonts",
    enforce: "pre",
    transform(code, id) {
      if (!id.endsWith("timeline-editor/src/fonts.css") && !id.endsWith("timeline-editor/dist/fonts.css")) {
        return null;
      }
      const faces = code.split(/(?=@font-face)/);
      return faces
        .filter((face) => {
          const file = /packages\/timeline\/fonts\/([^"]+)"/.exec(face)?.[1];
          return file === undefined || (EMBED_FONTS as readonly string[]).includes(file);
        })
        .join("")
        .replaceAll(APP_FONT_PATH, `${BASE}fonts/`);
    },
    writeBundle() {
      const target = resolve(OUT_DIR, "fonts");
      mkdirSync(target, { recursive: true });
      for (const file of EMBED_FONTS) {
        copyFileSync(resolve(FONT_SOURCE, file), resolve(target, file));
      }
    }
  };
}

export default defineConfig({
  base: BASE,
  publicDir: false,
  plugins: [embedFontsPlugin()],
  build: {
    target: "esnext",
    outDir: OUT_DIR,
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(configDir, "timeline-embed.html")
    }
  }
});
