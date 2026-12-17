import { readdirSync, readFileSync } from "node:fs";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

// The desktop app's stable updater reads latest.yml from the GitHub release
// marked Latest. Only the desktop release workflow may set that flag; any
// other release that becomes Latest stops every stable update.
const workflowsDir = new URL("../../.github/workflows/", import.meta.url);
const DESKTOP_RELEASE = "release.yaml";

function releaseSteps() {
  const steps = [];
  for (const file of readdirSync(workflowsDir)) {
    if (!/\.ya?ml$/.test(file)) continue;
    const workflow = yaml.load(readFileSync(new URL(file, workflowsDir), "utf8"));
    for (const [jobId, job] of Object.entries(workflow?.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        const usesGhRelease = typeof step.uses === "string" && step.uses.startsWith("softprops/action-gh-release@");
        const createsRelease = typeof step.run === "string" && /\bgh release create\b/.test(step.run);
        if (usesGhRelease || createsRelease) {
          steps.push({ file, jobId, step, usesGhRelease });
        }
      }
    }
  }
  return steps;
}

describe("GitHub release Latest flag", () => {
  const steps = releaseSteps();

  it("finds the release steps", () => {
    expect(steps.some((s) => s.file === DESKTOP_RELEASE)).toBe(true);
    expect(steps.some((s) => s.file !== DESKTOP_RELEASE)).toBe(true);
  });

  it("lets only the desktop release mark a release Latest", () => {
    for (const { file, jobId, step, usesGhRelease } of steps) {
      const where = `${file} job ${jobId} step "${step.name}"`;
      if (file === DESKTOP_RELEASE) {
        expect(step.with?.make_latest, where).toBe("${{ needs.preflight.outputs.make_latest }}");
      } else if (usesGhRelease) {
        expect(String(step.with?.make_latest), where).toBe("false");
      } else {
        expect(/--latest=false|--draft|--prerelease/.test(step.run), where).toBe(true);
      }
    }
  });
});
