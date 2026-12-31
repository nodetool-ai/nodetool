import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * jsdom's legacy CSSOM parser ignores `@layer <name> { ... }` blocks.
 * Unwrap top-level `@layer` blocks strictly for jsdom computed-style assertions
 * while verifying the source stylesheets actually declare `@layer app`.
 */
const unwrapCascadeLayersForJsdom = (css: string): string => {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const match = css.slice(i).match(/^@layer\s+[a-zA-Z0-9._-]+\s*\{/);
    if (!match) {
      out += css[i];
      i += 1;
      continue;
    }
    i += match[0].length;
    let depth = 1;
    const start = i;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") depth -= 1;
      i += 1;
    }
    out += css.slice(start, i - 1);
  }
  return out;
};

describe("canvas node styles", () => {
  const rawSources = ["nodes.base.css", "nodes.zoomed.css"].map((file) =>
    readFileSync(join(__dirname, "..", file), "utf8")
  );

  beforeEach(() => {
    const style = document.createElement("style");
    style.textContent = rawSources.map(unwrapCascadeLayersForJsdom).join("\n");
    document.head.appendChild(style);
  });

  afterEach(() => {
    document.head.querySelectorAll("style").forEach((style) => style.remove());
    document.body.replaceChildren();
  });

  it("wraps node base and zoomed stylesheets in @layer app so Emotion @layer mui overrides win (B3)", () => {
    for (const src of rawSources) {
      expect(src).toMatch(/^@layer\s+app\s*\{/);
    }
  });

  it.each(["group", "selection"])("moves unselected children without tweening during a %s drag", (kind) => {
    document.body.innerHTML = `<div class="react-flow ${kind === "selection" ? "nodesselection-dragging" : ""}">
      <div class="react-flow__node selected ${kind === "group" ? "dragging" : ""}"></div>
      <div class="react-flow__node child"></div>
    </div>`;
    const child = document.querySelector(".child");
    expect(child).not.toBeNull();
    expect(getComputedStyle(child!).transition).not.toContain("transform");
  });

  it("keeps programmatic moves animated while idle", () => {
    const node = document.createElement("div");
    node.className = "react-flow__node";
    document.body.appendChild(node);
    expect(getComputedStyle(node).transition).toContain("transform");
  });

  it("keeps unrelated nodes readable when a branch is selected", () => {
    document.body.innerHTML = '<div class="react-flow"><div class="react-flow__node branch-dimmed"></div></div>';
    const node = document.querySelector(".react-flow__node");
    expect(node).not.toBeNull();
    expect(Number(getComputedStyle(node!).opacity)).toBeGreaterThanOrEqual(0.6);
    expect(Number(getComputedStyle(node!).opacity)).toBeLessThan(1);
  });
});
