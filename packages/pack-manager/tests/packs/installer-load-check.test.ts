import { afterEach, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { NodeCatalogIndex } from "@nodetool-ai/pack-core";

const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
interface FixtureOptions {
  readonly duplicateSdk?: boolean;
  readonly symlinkProject?: boolean;
  readonly straySdk?: boolean;
  readonly symlinkedSdkOutside?: boolean;
  readonly sdkPinIntegrity?: string;
}
async function fixture(options: FixtureOptions = {}) {
  const base = await mkdtemp(join(tmpdir(), "packs-child-")); roots.push(base);
  const realProject = join(base, "project");
  const cli = join(base, "cli");
  await mkdir(cli, { recursive: true });
  await writeFile(join(cli, "package.json"), JSON.stringify({ name: "@nodetool-ai/cli", version: "1.0.0" }));
  const realCatalog: NodeCatalogIndex = JSON.parse(await readFile(new URL("../../../node-catalog/data/index.json", import.meta.url), "utf8"));
  const pack = realCatalog.packs.find((entry) => entry.id === "fal")!;
  const sdk = join(realProject, "node_modules/@nodetool-ai/node-sdk");
  const installed = join(realProject, "node_modules", pack.npm.name);
  await mkdir(installed, { recursive: true });
  const writeSdkFiles = async (target: string) => {
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "package.json"), JSON.stringify({ name: "@nodetool-ai/node-sdk", version: realCatalog.coreVersion, type: "module", exports: { ".": "./index.js", "./pack-verifier": "./pack-verifier.js" } }));
    await writeFile(join(target, "index.js"), `export * from ${JSON.stringify(new URL("../../../node-sdk/dist/index.js", import.meta.url).href)};`);
    await writeFile(join(target, "pack-verifier.js"), `export * from ${JSON.stringify(new URL("../../../node-sdk/dist/pack-verifier.js", import.meta.url).href)};`);
  };
  if (options.symlinkedSdkOutside) {
    const outsideSdk = join(base, "outside-sdk");
    await writeSdkFiles(outsideSdk);
    await mkdir(join(realProject, "node_modules/@nodetool-ai"), { recursive: true });
    await symlink(outsideSdk, sdk, "dir");
  } else {
    await writeSdkFiles(sdk);
  }
  if (options.straySdk) {
    await writeSdkFiles(join(base, "node_modules/@nodetool-ai/node-sdk"));
  }
  const locked: Record<string, { version: string; integrity: string }> = {
    "node_modules/@nodetool-ai/node-sdk": { version: realCatalog.coreVersion, integrity: "sha512-sdk" },
    [`node_modules/${pack.npm.name}`]: { version: realCatalog.coreVersion, integrity: pack.npm.integrity }
  };
  await writeFile(join(realProject, "package.json"), '{"name":"fixture"}');
  await writeFile(join(installed, "package.json"), JSON.stringify({ name: pack.npm.name, version: realCatalog.coreVersion, type: "module", exports: "./index.js", dependencies: { "@nodetool-ai/node-sdk": realCatalog.coreVersion } }));
  await writeFile(join(installed, "index.js"), `export function ${pack.registrar}() {}`);
  if (options.duplicateSdk) {
    const nested = join(installed, "node_modules/@nodetool-ai/node-sdk"); await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "package.json"), JSON.stringify({ name: "@nodetool-ai/node-sdk", version: realCatalog.coreVersion, main: "index.js" }));
    locked[`node_modules/${pack.npm.name}/node_modules/@nodetool-ai/node-sdk`] = { version: realCatalog.coreVersion, integrity: "sha512-sdk" };
    await writeFile(join(nested, "index.js"), "module.exports = {};");
  }
  await writeFile(join(realProject, "node_modules/.package-lock.json"), JSON.stringify({ packages: locked }));
  let root = realProject;
  if (options.symlinkProject) {
    const link = join(base, "project-link");
    await symlink(realProject, link, "dir");
    root = link;
  }
  const installPins = options.sdkPinIntegrity
    ? [{ name: "@nodetool-ai/node-sdk", version: realCatalog.coreVersion, integrity: options.sdkPinIntegrity }]
    : [];
  const config = join(base, "check.json");
  await writeFile(config, JSON.stringify({ root, cli, catalog: { ...realCatalog, packs: [pack], installPins, owners: {} } }));
  const verifier = new URL("../../src/packs/installer-load-check.ts", import.meta.url).href;
  const inventory = new URL("../../src/packs/installed.ts", import.meta.url).href;
  const code = `import {readFileSync} from 'node:fs'; import {verifyPackLoads} from ${JSON.stringify(verifier)}; import {readInstalledPacks} from ${JSON.stringify(inventory)};
const {root,cli,catalog}=JSON.parse(readFileSync(process.argv[1],'utf8'));
const mode={kind:'local',cliRoot:cli,packsRoot:root+'/..',legacyInstallRoot:cli,coreVersion:catalog.coreVersion,pathStyle:'posix'};
if(process.argv[2]==='mismatch'){catalog.owners={"fixture.unregistered":"fal"}};await verifyPackLoads(readInstalledPacks(mode,catalog,{projectRoot:root}),catalog,['fal']);`;
  return { config, code };
}
it("fresh child imports installed registrar and compares owned types", async () => {
  const f = await fixture();
  await exec(process.execPath, ["--import", "tsx", "--conditions=nodetool-dev", "--input-type=module", "-e", f.code, f.config]);
  await expect(exec(process.execPath, ["--import", "tsx", "--conditions=nodetool-dev", "--input-type=module", "-e", f.code, f.config, "mismatch"])).rejects.toThrow(/owned node types/);
});
it("fresh child refuses a second node-sdk resolution before registrar imports", async () => {
  const f = await fixture({ duplicateSdk: true });
  await expect(exec(process.execPath, ["--import", "tsx", "--conditions=nodetool-dev", "--input-type=module", "-e", f.code, f.config])).rejects.toThrow(/Pack resolves another node-sdk/);
});
it("enforces the node-sdk catalog pin when projectRoot traverses a symlink", async () => {
  const f = await fixture({ symlinkProject: true, sdkPinIntegrity: "sha512-expected-different" });
  await expect(exec(process.execPath, ["--import", "tsx", "--conditions=nodetool-dev", "--input-type=module", "-e", f.code, f.config])).rejects.toThrow(/Node SDK integrity differs from its catalog pin/);
});
it("ignores a stray node-sdk above cliBoundary and still checks the project pin", async () => {
  const f = await fixture({ straySdk: true, sdkPinIntegrity: "sha512-expected-different" });
  await expect(exec(process.execPath, ["--import", "tsx", "--conditions=nodetool-dev", "--input-type=module", "-e", f.code, f.config])).rejects.toThrow(/Node SDK integrity differs from its catalog pin/);
});
it("refuses a project node-sdk symlinked outside projectRoot", async () => {
  const f = await fixture({ symlinkedSdkOutside: true, sdkPinIntegrity: "sha512-sdk" });
  await expect(exec(process.execPath, ["--import", "tsx", "--conditions=nodetool-dev", "--input-type=module", "-e", f.code, f.config])).rejects.toThrow(/Node SDK resolves outside the pack project/);
});
