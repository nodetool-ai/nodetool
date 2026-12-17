// Tests of the service module build (module-build.mjs).
//
//   node --test guest/module-build.test.mjs
//
// The job guest test builds the core and default profiles with guest/build.mjs
// of NODETOOL_GUEST_BASE_REF (default HEAD) and of the working tree, and
// compares the bundles. Set NODETOOL_GUEST_SKIP_JOB=1 to
// skip it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildServiceModule, unprovidedNeeds } from "./module-build.mjs";

const guestDir = dirname(fileURLToPath(import.meta.url));
const runnerDir = join(guestDir, "..");
const fixtures = join(guestDir, "fixtures", "service-modules");
const runnerBinary = join(runnerDir, "build", "nodetool-graph-runner");

const echoManifest = (needs = {}) => ({
  name: "echo",
  version: 1,
  hostApi: 1,
  concurrency: "serial",
  needs,
  procedures: { echo: { shape: "call", effect: "read" } }
});
const slices = { echo: { "echo:slice": "fixtures/service-modules/echo-slice.mjs" } };
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("a need the module contract cannot provide fails the build with its specifier", async () => {
  assert.deepEqual(unprovidedNeeds({ db: "read", folders: "write" }), []);
  const dir = mkdtempSync(join(tmpdir(), "module-build-"));
  try {
    await assert.rejects(
      buildServiceModule({ entry: join(fixtures, "echo.mjs"), outDir: dir, manifest: echoManifest({ spawn: ["ffmpeg"] }), slices }),
      /service module echo: need "spawn" requires node:child_process, which the guest module contract does not provide \(host-binary: starts host processes\)/
    );
    assert.equal(existsSync(join(dir, "echo.js")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the build writes the bundle, the manifest with its hash, and the bytecode", async () => {
  const dir = mkdtempSync(join(tmpdir(), "module-build-"));
  try {
    const compiler = existsSync(runnerBinary) ? runnerBinary : undefined;
    const out = await buildServiceModule({
      entry: join(fixtures, "echo.mjs"),
      outDir: dir,
      manifest: echoManifest({ db: "read", fetch: [{ origins: ["https://api.example.com"], secret: "EXAMPLE_KEY" }] }),
      slices,
      compiler
    });
    const bundle = readFileSync(join(dir, "echo.js"));
    assert.ok(bundle.toString().includes('"slice"'), "the slice table entry is bundled");
    const manifest = JSON.parse(readFileSync(join(dir, "echo.manifest.json"), "utf8"));
    assert.equal(out.manifest, join(dir, "echo.manifest.json"));
    assert.deepEqual(Object.keys(manifest), ["name", "version", "hostApi", "concurrency", "needs", "procedures", "bundle"]);
    assert.equal(manifest.name, "echo");
    assert.equal(manifest.hostApi, 1);
    assert.deepEqual(manifest.procedures, { echo: { shape: "call", effect: "read" } });
    assert.deepEqual(manifest.needs.fetch, [{ origins: ["https://api.example.com"], secret: "EXAMPLE_KEY" }]);
    assert.equal(manifest.bundle.sha256, sha256(bundle));
    if (compiler) {
      const bytecode = readFileSync(join(dir, "echo.bin"));
      assert.ok(bytecode.length > 0);
      assert.equal(manifest.bundle.bytecodeSha256, sha256(bytecode));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a manifest without a known hostApi or with an unknown need fails the build", async () => {
  const dir = mkdtempSync(join(tmpdir(), "module-build-"));
  try {
    await assert.rejects(
      buildServiceModule({ entry: join(fixtures, "echo.mjs"), outDir: dir, manifest: { ...echoManifest(), hostApi: 2 }, slices }),
      /service module echo: hostApi must be 1/
    );
    await assert.rejects(
      buildServiceModule({ entry: join(fixtures, "echo.mjs"), outDir: dir, manifest: echoManifest({ gpu: true }), slices }),
      /service module echo: unknown need "gpu"/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The default profile embeds a random build id. Everything else must match.
const normalize = (text) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<build-id>");

test("the job guest bundle is byte-equal to the one of the base build script", { skip: process.env.NODETOOL_GUEST_SKIP_JOB === "1", timeout: 600_000 }, () => {
  const ref = process.env.NODETOOL_GUEST_BASE_REF ?? "HEAD";
  const base = join(guestDir, `.build-base-${process.pid}.mjs`);
  const dir = mkdtempSync(join(tmpdir(), "job-guest-"));
  try {
    writeFileSync(base, execFileSync("git", ["show", `${ref}:native/graph-runner/guest/build.mjs`], { cwd: runnerDir }));
    for (const profile of ["core", "default"]) {
      // The default profile build is not deterministic: the base script
      // itself yields one of a few bundles (packages/runtime/dist/telemetry.js
      // is emitted as ESM or not). So both scripts build in turn, up to four
      // rounds, until one bundle appears from both.
      const seen = { base: new Set(), tree: new Set() };
      const buildWith = (script) => {
        const outfile = join(dir, "guest.js");
        execFileSync(process.execPath, [script, outfile, "--profile", profile], { cwd: runnerDir, stdio: ["ignore", "ignore", "pipe"] });
        return sha256(normalize(readFileSync(outfile, "utf8")));
      };
      let match = false;
      for (let round = 0; round < 4 && !match; round++) {
        seen.base.add(buildWith(base));
        seen.tree.add(buildWith(join(guestDir, "build.mjs")));
        match = [...seen.tree].some((hash) => seen.base.has(hash));
      }
      assert.ok(match, `${profile} profile: working tree bundles ${[...seen.tree]} match no base bundle ${[...seen.base]}`);
    }
  } finally {
    rmSync(base, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the reads module's slices keep the model index, migrations and drivers out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "module-build-"));
  const reads = join(guestDir, "modules", "reads");
  const slices = process.env.NODETOOL_READS_NO_SLICES ? {} : undefined;
  try {
    const manifest = JSON.parse(readFileSync(join(reads, "manifest.json"), "utf8"));
    await buildServiceModule({ entry: join(reads, "entry.mjs"), outDir: dir, manifest, slices });
    const bundle = readFileSync(join(dir, "reads.js"), "utf8");
    assert.ok(bundle.length < 2_000_000, `the reads bundle is ${bundle.length} bytes, over 2 MB`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The Zod timeline schema costs the write instance about 50 MiB of heap at
// load. The save checks the input with the compiled check, so the schema and
// the unused compiled checks stay out.
test("the documents module leaves the Zod timeline schema and unused checks out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "module-build-"));
  const documents = join(guestDir, "modules", "documents");
  try {
    const manifest = JSON.parse(readFileSync(join(documents, "manifest.json"), "utf8"));
    await buildServiceModule({ entry: join(documents, "entry.mjs"), outDir: dir, manifest });
    const bundle = readFileSync(join(dir, "documents.js"), "utf8");
    assert.ok(bundle.includes("timelineUpdateInput"), "the bundle has no timeline input check");
    assert.ok(!/\btimelineSequenceListItem\b/.test(bundle), "the bundle keeps the unused compiled timeline checks");
    assert.ok(!/\bbundledTimeline\b/.test(bundle), "the bundle constructs the Zod timeline schema of the bundle codec");
    assert.ok(bundle.length < 4_200_000, `the documents bundle is ${bundle.length} bytes, over 4.2 MB`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
