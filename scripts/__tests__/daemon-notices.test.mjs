import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { daemonNotices, formatNotices, linuxLibraryNotices, windowsLibraryNotices } from "../release/daemon-notices.mjs";

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) { rmSync(root, { recursive: true, force: true }); } });

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "daemon-notices-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const BUILD = {
  "build/_deps/nlohmann_json-src/LICENSE.MIT": "json license",
  "build/_deps/quickjs-src/LICENSE": "quickjs license",
  "build/_deps/sqlite_vec-src/sqlite-vec.c": "",
  "build/_deps/sqlite_amalgamation-src/sqlite3.c": "",
  "build/datastore/migrate/migrate.packages.json": '["@noble/hashes","drizzle-orm"]',
  "node_modules/@noble/hashes/package.json": '{"version":"1.0.0"}',
  "node_modules/@noble/hashes/LICENSE": "noble license",
  "node_modules/drizzle-orm/package.json": '{"version":"2.0.0"}',
  "bundle/nodetool-daemon": ""
};
const notices = (files, target = "darwin-arm64") => {
  const root = tree({ ...BUILD, ...files });
  return daemonNotices({ target, root, bundle: join(root, "bundle"), build: join(root, "build"), prefix: join(root, "prefix") });
};

describe("daemon third-party notices", () => {
  it("covers the native sources and the npm packages of migrate.bin", () => {
    const found = notices({});
    expect(found.map(({ name }) => name)).toEqual(["JSON for Modern C++", "QuickJS-ng", "sqlite-vec", "@noble/hashes 1.0.0", "drizzle-orm 2.0.0"]);
    const text = formatNotices(found);
    for (const part of ["json license", "quickjs license", "Copyright (c) 2024 Alex Garcia", "noble license", "Apache License"]) { expect(text).toContain(part); }
  });

  it("refuses a component with no known license", () => {
    expect(() => notices({ "build/_deps/new_library-src/a.c": "" })).toThrow("Unknown native dependency new_library");
    expect(() => notices({ "build/datastore/migrate/migrate.packages.json": '["left-pad"]', "node_modules/left-pad/package.json": '{"version":"1.0.0"}' })).toThrow("No license text for left-pad 1.0.0");
    expect(() => notices({ "build/datastore/migrate/migrate.packages.json": "[]" })).toThrow("names no npm package");
    expect(() => notices({ "bundle/lib/libnew.dylib": "" })).toThrow("libnew.dylib");
    expect(() => notices({}, "linux-x64")).toThrow("No bundled libraries");
  });

  it("groups Linux libraries by the RPM that owns them", () => {
    const root = tree({ "glib2/COPYING": "LGPL text", "bare/README": "" });
    const query = args => {
      if (args[0] === "-ql") { return join(root, args[1], args[1] === "glib2" ? "COPYING" : "README"); }
      const name = args.at(-1).includes("bare") ? "bare" : "glib2";
      return `${name}\t2.56.4\tLGPLv2+\t${name}-2.56.4.src.rpm`;
    };
    const [glib, ...rest] = linuxLibraryNotices(["libgio-2.0.so.0", "libglib-2.0.so.0"], query);
    expect(rest).toEqual([]);
    expect(glib).toMatchObject({ name: "glib2 2.56.4", text: "LGPL text" });
    expect(glib.note).toContain("libgio-2.0.so.0, libglib-2.0.so.0");
    expect(glib.note).toContain("glib2-2.56.4.src.rpm");
    const blkid = linuxLibraryNotices(["libblkid.so.1"], args => args[0] === "-ql" ? "/none" : "libblkid\t2.32.1\tLGPLv2+\tutil-linux-2.32.1.src.rpm");
    expect(blkid[0].text).toContain("GNU LESSER GENERAL PUBLIC LICENSE");
    const almaRpms = [
      ["libX11.so.6", "libX11", "MIT AND X11"],
      ["libXau.so.6", "libXau", "MIT"],
      ["libXext.so.6", "libXext", "MIT"],
      ["libXrender.so.1", "libXrender", "MIT"],
      ["libacl.so.1", "libacl", "LGPLv2+"],
      ["libdrm.so.2", "libdrm", "MIT"],
      ["liblz4.so.1", "lz4-libs", "GPLv2+ and BSD"],
      ["libpcre2-8.so.0", "pcre2", "BSD"],
      ["libpixman-1.so.0", "pixman", "MIT"],
      ["libthai.so.0", "libthai", "LGPLv2+"],
      ["libxcb.so.1", "libxcb", "MIT"]
    ];
    const almaNotices = linuxLibraryNotices(
      almaRpms.map(([so]) => so),
      args => {
        if (args[0] === "-ql") { return "/nonexistent"; }
        const so = args.at(-1).split("/").at(-1);
        const [, pkg, lic] = almaRpms.find(([lib]) => lib === so);
        return `${pkg}\t1.0-1.el9\t${lic}\t${pkg}-1.0-1.el9.src.rpm`;
      }
    );
    expect(almaNotices.map(n => n.name)).toEqual(almaRpms.map(([, pkg]) => `${pkg} 1.0-1.el9`));
    expect(() => linuxLibraryNotices(["libbare.so.1"], query)).toThrow("No license text for bare (LGPLv2+)");
  });

  it("reads the Linux distribution PRETTY_NAME from os-release with fallback to Linux (OP56-13)", () => {
    const root = tree({
      "glib2/COPYING": "LGPL text",
      "el9/os-release": 'NAME="AlmaLinux"\nPRETTY_NAME="AlmaLinux 9.5 (Teal Serval)"\n',
      "no-pretty/os-release": 'NAME="Custom"\n'
    });
    const query = args => args[0] === "-ql"
      ? join(root, "glib2/COPYING")
      : "glib2\t2.68.4-14.el9\tLGPLv2+\tglib2-2.68.4-14.el9.src.rpm";
    const [el9] = linuxLibraryNotices(["libglib-2.0.so.0"], query, { osReleasePath: join(root, "el9/os-release") });
    expect(el9.note).toContain("Unmodified AlmaLinux 9.5 (Teal Serval) library");
    expect(el9.note).not.toContain("AlmaLinux 8");

    const [fallbackMissing] = linuxLibraryNotices(["libglib-2.0.so.0"], query, { osReleasePath: join(root, "missing/os-release") });
    expect(fallbackMissing.note).toContain("Unmodified Linux library");

    const [fallbackNoPretty] = linuxLibraryNotices(["libglib-2.0.so.0"], query, { osReleasePath: join(root, "no-pretty/os-release") });
    expect(fallbackNoPretty.note).toContain("Unmodified Linux library");
  });

  it("finds the vcpkg port of each Windows DLL and skips the Visual C++ runtime", () => {
    const root = tree({
      "vcpkg/info/curl_8.0_x64-windows.list": "x64-windows/\r\nx64-windows/bin/libcurl.dll\r\n",
      "vcpkg/info/zlib_1.3_x64-windows.list": "x64-windows/bin/zlib1.dll\n",
      "x64-windows/share/curl/copyright": "curl license",
      "x64-windows/share/zlib/copyright": "zlib license"
    });
    const prefix = join(root, "x64-windows");
    expect(windowsLibraryNotices(["libcurl.dll", "MSVCP140.dll", "MSVCP140_1.dll", "VCRUNTIME140_1.dll", "vcomp140.dll"], prefix).map(({ name, text }) => [name, text])).toEqual([["curl", "curl license"]]);
    expect(() => windowsLibraryNotices(["other.dll"], prefix)).toThrow("No vcpkg port owns other.dll");
  });
});
