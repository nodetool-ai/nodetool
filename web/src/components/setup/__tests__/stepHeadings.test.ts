/**
 * Every step body heads itself at one level, under the shell's flow name, so
 * a screen reader's heading list reads the same in every flow.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const SETUP_ROOT = path.resolve(__dirname, "..");

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      return name === "__tests__" ? [] : sources(full);
    }
    return name.endsWith(".tsx") ? [full] : [];
  });

it("heads every step at h2 and none at h1", () => {
  const files = sources(SETUP_ROOT);
  const stepHeadings = files.filter((file) =>
    /<Text size="big" component="h2">/.test(readFileSync(file, "utf8"))
  );
  // The audit must have read the step bodies it is about.
  expect(stepHeadings.length).toBeGreaterThan(10);
  const h1 = files.filter((file) =>
    /component="h1"/.test(readFileSync(file, "utf8"))
  );
  expect(h1.map((file) => path.relative(SETUP_ROOT, file))).toEqual([]);
});
