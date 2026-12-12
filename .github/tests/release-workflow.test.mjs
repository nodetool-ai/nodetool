import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const { jobs } = parse(readFileSync(new URL("../workflows/release.yaml", import.meta.url), "utf8"));

test("desktop publishing depends only on the desktop release and preflight", () => {
  const publish = jobs["publish-release"];
  assert.deepEqual(publish.needs, ["preflight", "release-build"]);
  assert.doesNotMatch(publish.if, /native-timeline/);
  const download = publish.steps.find((step) => step.uses?.startsWith("actions/download-artifact@"));
  for (const name of ["electron-ubuntu-latest", "nodetool-web", "nodetool-mcpb", "nodetool-sdk-contract"]) {
    assert.equal(matchesGlob(name, download.with.pattern), true, name);
  }
  assert.equal(matchesGlob("timeline-macos-arm64", download.with.pattern), false);
});

test("the desktop release builds no native apps", () => {
  for (const [name, job] of Object.entries(jobs)) {
    assert.doesNotMatch(name, /timeline|native/, name);
    assert.equal(job.uses, undefined, name);
  }
});

const native = parse(readFileSync(new URL("../workflows/release-native.yml", import.meta.url), "utf8"));

test("native apps release on native-v tags only", () => {
  assert.deepEqual(native.on.push.tags, ["native-v*"]);
  assert.equal(native.jobs["native-timeline"].uses, "./.github/workflows/native-timeline-release.yml");
});

test("native publishing requires successful Timeline builds and never takes Latest", () => {
  const publish = native.jobs.publish;
  assert.ok(publish.needs.includes("native-timeline"));
  assert.match(publish.if, /needs\.preflight\.outputs\.publish == 'true' && needs\.native-timeline\.result == 'success'/);
  const run = publish.steps.map((step) => step.run ?? "").join("\n");
  assert.match(run, /gh release create "\$TAG" "\$\{flags\[@\]\}"/);
  assert.match(run, /--latest=false/);
});
