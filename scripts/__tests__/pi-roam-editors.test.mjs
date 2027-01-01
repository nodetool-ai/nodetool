import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import { stageEditor } from "../../plugins/pi-roam-shared/stage.ts";

const plugins = resolve(import.meta.dirname, "../../plugins");
const host = "@earendil-works/pi-roam";
const sdk = host + "/v1";
const json = (dir, file) => JSON.parse(readFileSync(join(dir, file), "utf8"));
const entries = {
  connect: ["pi-roam-shared"],
  timeline: ["timeline-core", "pi-roam-shared"],
  sketch: ["image-editor", "pi-roam-shared"]
};

// Each facet must load with only its own host APIs and the staged files.
// In particular no SDK install, root node_modules, or web app is available.
async function buildFacet(dir, facet) {
  const web = facet === "web";
  const external = [sdk];
  if (facet !== "contract") {
    external.push(sdk + "/" + facet, sdk + "/" + facet + "/*");
  }
  if (facet === "server") {
    external.push(sdk + "/sessions");
  }
  if (web) {
    external.push("react", "react/jsx-runtime", "@earendil-works/elanor-react");
  }
  const { metafile } = await build({
    absWorkingDir: dir,
    entryPoints: [facet + (web ? ".tsx" : ".ts")],
    format: "esm", jsx: "automatic", platform: web || facet === "contract" ? "browser" : "node",
    external, bundle: true, metafile: true, write: false, outdir: "out",
    tsconfigRaw: {}, logLevel: "silent"
  });
  const imports = Object.values(metafile.outputs).flatMap((output) => output.imports);
  for (const { path, kind } of imports) {
    expect(kind, path).toBe("import-statement");
    const nodeBuiltin = path.startsWith("node:") && (facet === "server" || facet === "worker");
    const provided = external.some((spec) => spec.endsWith("/*") ? path.startsWith(spec.slice(0, -1)) : path === spec);
    expect(nodeBuiltin || provided, facet + " imports " + path).toBe(true);
  }
  const paths = Object.keys(metafile.inputs).map((file) => file.replaceAll("\\", "/"));
  for (const file of paths) {
    expect(file).not.toMatch(/^\.\.\//);
    for (const [other, folder] of [["web", "view"], ["server", "server"], ["worker", "worker"]]) {
      if (other !== facet) {
        expect(file, facet).not.toMatch(new RegExp("^(" + folder + "/|" + other + "\\.tsx?$)"));
      }
    }
  }
  return paths;
}

describe.each(Object.entries(entries))("Pi Roam %s", (editor, packages) => {
  const source = join(plugins, "pi-roam-" + editor);
  const app = json(source, "package.json");
  const manifest = json(source, "plugin.json");
  const dependencies = packages.map((name) => "@nodetool-ai/" + name);

  it("uses the Pi SDK as a peer and pins only its editing libraries", () => {
    expect(app.version).toBe(manifest.version);
    expect(manifest.name).toBe("nodetool." + editor);
    expect(app.devDependencies[host]).toBeTruthy();
    expect(app.peerDependencies).toEqual({ [host]: "^" + app.devDependencies[host] });
    expect(Object.keys({ ...app.dependencies, ...app.optionalDependencies }).sort()).toEqual([...dependencies].sort());
  });

  it("builds each entry point from the offline installation", async () => {
    const staged = await stageEditor(source);
    try {
      const { dir } = staged;
      const runtime = json(dir, "package.json");
      expect(json(dir, "plugin.json")).toEqual(manifest);
      expect(runtime.devDependencies).toEqual({ [host]: app.devDependencies[host] });
      expect(runtime.scripts).toBeUndefined();
      expect(existsSync(join(dir, "test"))).toBe(false);
      expect(readdirSync(join(dir, "node_modules")).filter((name) => !name.startsWith("."))).toEqual(["@nodetool-ai"]);
      expect(readdirSync(join(dir, "node_modules/@nodetool-ai")).sort()).toEqual([...packages].sort());
      for (const dependency of dependencies) {
        const installed = join(dir, "node_modules", dependency);
        expect(lstatSync(installed).isSymbolicLink()).toBe(false);
        expect(json(installed, "package.json").version).toBe(app.dependencies[dependency]);
        const tarball = runtime.dependencies[dependency];
        expect(tarball).toMatch(/^file:\.\/[^/]+\.tgz$/);
        expect(existsSync(join(dir, tarball.slice(5)))).toBe(true);
      }
      const contract = await buildFacet(dir, "contract");
      expect(contract.some((file) => file.startsWith("node_modules/"))).toBe(false);
      const facets = await Promise.all(["server", "worker", "web"].map((facet) => buildFacet(dir, facet)));
      for (const dependency of dependencies) {
        expect(facets.flat().some((file) => file.startsWith("node_modules/" + dependency + "/")), dependency).toBe(true);
      }
    } finally {
      await staged.cleanup();
    }
  }, 45_000);
});
