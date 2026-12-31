import { cp, readFile, writeFile } from "node:fs/promises";
import { extname } from "node:path";

// Keep Vite's relative worklet and sample imports valid in packed consumers.
await cp("src", "dist", {
  recursive: true,
  filter: path => ![".ts", ".tsx"].includes(extname(path))
});
const client = "dist/components/preview/midiRenderWorkerClient.js";
const js = await readFile(client, "utf8");
await writeFile(client, js.replaceAll("./midiRender.worker.ts", "./midiRender.worker.js"));
