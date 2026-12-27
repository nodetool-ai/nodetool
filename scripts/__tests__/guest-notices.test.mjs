import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatGuestNotices,
  generateGuestNotices
} from "../../native/graph-runner/guest/module-build.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "guest-notices-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

describe("guest.js third-party notices", () => {
  it("lists bundled npm packages including MPL-2.0 source pointer and guest.assets attributions", () => {
    const root = tree({
      "node_modules/mediabunny/package.json": JSON.stringify({
        name: "mediabunny",
        version: "1.54.0",
        license: "MPL-2.0",
        repository: { type: "git", url: "git+https://github.com/Vanilagy/mediabunny.git" }
      }),
      "node_modules/mediabunny/LICENSE": "Mozilla Public License Version 2.0\nFull MPL text.",
      "node_modules/zod/package.json": JSON.stringify({
        name: "zod",
        version: "4.0.0",
        license: "MIT"
      }),
      "node_modules/zod/LICENSE": "MIT License zod",
      "node_modules/boolbase/package.json": JSON.stringify({
        name: "boolbase",
        version: "1.0.0",
        license: "ISC"
      }),
      "node_modules/@dimforge/rapier3d-compat/package.json": JSON.stringify({
        name: "@dimforge/rapier3d-compat",
        version: "0.19.3",
        license: "Apache-2.0"
      }),
      "node_modules/manifold-3d/package.json": JSON.stringify({
        name: "manifold-3d",
        version: "3.0.0",
        license: "Apache-2.0"
      }),
      "node_modules/manifold-3d/LICENSE": "Apache License 2.0 manifold",
      "node_modules/js-tiktoken/package.json": JSON.stringify({
        name: "js-tiktoken",
        version: "1.0.21",
        license: "MIT"
      }),
      "node_modules/text-encoding/package.json": JSON.stringify({
        name: "text-encoding",
        version: "0.7.0",
        license: "Unlicense"
      }),
      "node_modules/text-encoding/LICENSE.md": "Unlicense text",
      "packages/timeline/fonts/OFL-Inter.txt": "SIL OPEN FONT LICENSE Version 1.1 Inter",
      "packages/timeline/src/fonts/catalog.ts":
        'export const BUNDLED_FONTS = [{ file: "Inter-Variable.ttf", family: "Inter", license: "OFL-Inter.txt" }];\n',
      "assets/fonts/Inter-Variable.ttf": "font",
      "assets/manifold/manifold.wasm": "wasm",
      "assets/rapier/rapier3d.wasm": "wasm",
      "assets/text-encoding/big5.json": "{}",
      "assets/tiktoken/cl100k_base.json": "{}"
    });

    const metafile = {
      inputs: {
        "node_modules/mediabunny/dist/index.js": { bytes: 100 },
        "node_modules/zod/index.js": { bytes: 50 },
        "node_modules/boolbase/index.js": { bytes: 10 }
      }
    };

    const notices = generateGuestNotices({
      metafile,
      assetsDir: join(root, "assets"),
      repoRoot: root
    });
    const text = formatGuestNotices(notices);

    expect(text).toContain("mediabunny 1.54.0");
    expect(text).toContain("MPL-2.0");
    expect(text).toContain("https://github.com/Vanilagy/mediabunny.git");
    expect(text).toContain("Full MPL text.");
    expect(text).toContain("zod 4.0.0");
    expect(text).toContain("MIT License zod");
    expect(text).toContain("boolbase 1.0.0");
    expect(text).toContain("ISC");
    expect(text).toContain("fonts/Inter-Variable.ttf");
    expect(text).toContain("SIL OPEN FONT LICENSE Version 1.1 Inter");
    expect(text).toContain("manifold-3d 3.0.0");
    expect(text).toContain("@dimforge/rapier3d-compat 0.19.3");
    expect(text).toContain("js-tiktoken 1.0.21");
    expect(text).toContain("text-encoding 0.7.0");
    expect(text).not.toContain("No standalone license file in npm tarball");
  });

  it("ignores esbuild virtual/namespaced inputs, preserves multi-version packages, resolves fallbacks, and fails closed on unverified licenses", () => {
    const root = tree({
      "native/daemon/licenses/drizzle-orm.txt": "Apache License Version 2.0 drizzle",
      "node_modules/mediabunny/package.json": JSON.stringify({
        name: "mediabunny",
        version: "1.54.0",
        license: "MPL-2.0",
        repository: { type: "git", url: "git+https://github.com/Vanilagy/mediabunny.git" }
      }),
      "node_modules/mediabunny/LICENSE": "MPL 2.0 text",
      "node_modules/entities/package.json": JSON.stringify({ name: "entities", version: "4.5.0", license: "BSD-2-Clause" }),
      "node_modules/entities/LICENSE": "BSD entities 4.5.0",
      "node_modules/cheerio/node_modules/entities/package.json": JSON.stringify({ name: "entities", version: "6.0.1", license: "BSD-2-Clause" }),
      "node_modules/cheerio/node_modules/entities/LICENSE": "BSD entities 6.0.1",
      "node_modules/htmlparser2/node_modules/entities/package.json": JSON.stringify({ name: "entities", version: "7.0.1", license: "BSD-2-Clause" }),
      "node_modules/htmlparser2/node_modules/entities/LICENSE": "BSD entities 7.0.1",
      "node_modules/tslib/package.json": JSON.stringify({ name: "tslib", version: "2.8.1", license: "0BSD" }),
      "node_modules/tslib/LICENSE.txt": "0BSD tslib 2.8.1",
      "node_modules/pdf-lib/node_modules/tslib/package.json": JSON.stringify({ name: "tslib", version: "1.14.1", license: "0BSD" }),
      "node_modules/pdf-lib/node_modules/tslib/LICENSE.txt": "0BSD tslib 1.14.1",
      "node_modules/drizzle-orm/package.json": JSON.stringify({ name: "drizzle-orm", version: "0.45.2", license: "Apache-2.0" }),
      "node_modules/esrecurse/package.json": JSON.stringify({ name: "esrecurse", version: "4.3.0", license: "BSD-2-Clause" }),
      "node_modules/esrecurse/README.md": [
        "# esrecurse",
        "",
        "### License",
        "",
        "Copyright (C) 2014 Yusuke Suzuki",
        "",
        "Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:",
        "* Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer."
      ].join("\n")
    });

    const metafile = {
      inputs: {
        "(disabled):node_modules/mediabunny/dist/modules/src/node.js": { bytes: 0 },
        "data:application/octet-stream;base64,AA==": { bytes: 1 },
        "node_modules/mediabunny/dist/index.js": { bytes: 10 },
        "node_modules/entities/lib/index.js": { bytes: 10 },
        "node_modules/cheerio/node_modules/entities/lib/index.js": { bytes: 10 },
        "node_modules/htmlparser2/node_modules/entities/lib/index.js": { bytes: 10 },
        "node_modules/tslib/tslib.es6.js": { bytes: 10 },
        "node_modules/pdf-lib/node_modules/tslib/tslib.es6.js": { bytes: 10 },
        "node_modules/drizzle-orm/index.js": { bytes: 10 },
        "node_modules/esrecurse/esrecurse.js": { bytes: 10 }
      }
    };

    const notices = generateGuestNotices({ metafile, repoRoot: root });
    const names = notices.map(n => n.name);
    expect(names).toEqual(expect.arrayContaining([
      "mediabunny 1.54.0",
      "entities 4.5.0",
      "entities 6.0.1",
      "entities 7.0.1",
      "tslib 1.14.1",
      "tslib 2.8.1",
      "drizzle-orm 0.45.2",
      "esrecurse 4.3.0"
    ]));
    expect(notices.find(n => n.name === "drizzle-orm 0.45.2").text).toContain("Apache License Version 2.0 drizzle");
    expect(notices.find(n => n.name === "esrecurse 4.3.0").text).toContain("Copyright (C) 2014 Yusuke Suzuki");

    // Fails closed on unverified missing license text
    const missingRoot = tree({
      "node_modules/mystery-pkg/package.json": JSON.stringify({ name: "mystery-pkg", version: "1.0.0", license: "MIT" })
    });
    expect(() =>
      generateGuestNotices({ metafile: { inputs: { "node_modules/mystery-pkg/index.js": { bytes: 1 } } }, repoRoot: missingRoot })
    ).toThrow(/license.*mystery-pkg/i);

    // Fails closed on UNSPECIFIED license
    const unspecifiedRoot = tree({
      "node_modules/mystery-unspec/package.json": JSON.stringify({ name: "mystery-unspec", version: "1.0.0" })
    });
    expect(() =>
      generateGuestNotices({ metafile: { inputs: { "node_modules/mystery-unspec/index.js": { bytes: 1 } } }, repoRoot: unspecifiedRoot })
    ).toThrow(/UNSPECIFIED|license/i);

    // OP56-12: never strip @scope/ to match unscoped fallback license files by basename
    const scopedCollisionRoot = tree({
      "native/daemon/licenses/drizzle-orm.txt": "Apache License Version 2.0 drizzle",
      "node_modules/@evil/drizzle-orm/package.json": JSON.stringify({ name: "@evil/drizzle-orm", version: "1.0.0", license: "Apache-2.0" })
    });
    expect(() =>
      generateGuestNotices({ metafile: { inputs: { "node_modules/@evil/drizzle-orm/index.js": { bytes: 1 } } }, repoRoot: scopedCollisionRoot })
    ).toThrow(/No verified license text.*@evil\/drizzle-orm/i);

    // OP56-12: fail closed when a package using a repo fallback license changes its SPDX identifier
    const spdxMismatchRoot = tree({
      "native/daemon/licenses/drizzle-orm.txt": "Apache License Version 2.0 drizzle",
      "node_modules/drizzle-orm/package.json": JSON.stringify({ name: "drizzle-orm", version: "0.99.0", license: "MIT" })
    });
    expect(() =>
      generateGuestNotices({ metafile: { inputs: { "node_modules/drizzle-orm/index.js": { bytes: 1 } } }, repoRoot: spdxMismatchRoot })
    ).toThrow(/changed license.*Apache-2\.0.*MIT/i);

    const yogaMismatchRoot = tree({
      "native/timeline-player/third_party/yoga/LICENSE": "MIT License yoga",
      "node_modules/yoga-layout/package.json": JSON.stringify({ name: "yoga-layout", version: "4.0.0", license: "GPL-3.0" })
    });
    expect(() =>
      generateGuestNotices({ metafile: { inputs: { "node_modules/yoga-layout/index.js": { bytes: 1 } } }, repoRoot: yogaMismatchRoot })
    ).toThrow(/changed license.*MIT.*GPL-3\.0/i);
  });

  const realGuestMetaPath = join(REPO_ROOT, "native/graph-runner/build/contract-check/guest.js.meta.json");
  it.skipIf(!existsSync(realGuestMetaPath))(
    "covers the real guest.js.meta.json inventory with zero missing or unspecified license texts",
    () => {
      const metafile = JSON.parse(readFileSync(realGuestMetaPath, "utf8"));
      const notices = generateGuestNotices({ metafile, repoRoot: REPO_ROOT });
      const names = notices.map(n => n.name);
      expect(names).toEqual(expect.arrayContaining([
        "entities 4.5.0",
        "entities 6.0.1",
        "entities 7.0.1",
        "tslib 1.14.1",
        "tslib 2.8.1",
        "drizzle-orm 0.45.2"
      ]));
      for (const notice of notices) {
        expect(notice.note, notice.name).not.toContain("UNSPECIFIED");
        expect(notice.text, notice.name).not.toContain("No standalone license file in npm tarball");
        expect(notice.text.trim().length, notice.name).toBeGreaterThan(40);
      }
    }
  );

  it("fails closed on unattributed guest.assets subdirectories", () => {
    const root = tree({
      "assets/unknown-vendor/blob.bin": "data"
    });
    expect(() =>
      generateGuestNotices({
        metafile: { inputs: {} },
        assetsDir: join(root, "assets"),
        repoRoot: root
      })
    ).toThrow("unknown-vendor");
  });
});
