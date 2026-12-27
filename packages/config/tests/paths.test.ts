import { describe, it, expect, afterEach } from "vitest";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  getNodetoolDataDir,
  getNodetoolCacheDir,
  getDefaultDbPath,
  hasValidSqliteFilename,
  getPostgresDatabaseUrl,
  getDefaultVectorstoreDbPath,
  getDefaultAssetsPath,
  getDefaultTransformersJsCacheDir,
  getHfHubCacheDir,
  getLlamaCppCacheDir,
  buildAssetUrl
} from "../src/paths.js";

describe("getNodetoolDataDir", () => {
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("uses XDG_DATA_HOME when set (non-Windows)", () => {
    if (process.platform === "win32") return; // skip on Windows CI
    saved.XDG_DATA_HOME = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = "/custom/data";
    expect(getNodetoolDataDir()).toBe("/custom/data/nodetool");
  });

  it("falls back to ~/.local/share on macOS/Linux without XDG_DATA_HOME", () => {
    if (process.platform === "win32") return;
    saved.XDG_DATA_HOME = process.env.XDG_DATA_HOME;
    delete process.env.XDG_DATA_HOME;
    expect(getNodetoolDataDir()).toBe(
      join(homedir(), ".local", "share", "nodetool")
    );
  });

  it.each(["", "   ", "relative/data"])(
    "ignores a blank or relative XDG_DATA_HOME (%j) instead of resolving against the working directory",
    (value) => {
      if (process.platform === "win32") return;
      saved.XDG_DATA_HOME = process.env.XDG_DATA_HOME;
      process.env.XDG_DATA_HOME = value;
      expect(getNodetoolDataDir()).toBe(join(homedir(), ".local", "share", "nodetool"));
      expect(getNodetoolDataDir({ XDG_DATA_HOME: value })).toBe(
        join(homedir(), ".local", "share", "nodetool")
      );
    }
  );

  it("does NOT use ~/Library/Application Support on macOS (matches Python side)", () => {
    if (process.platform !== "darwin") return;
    saved.XDG_DATA_HOME = process.env.XDG_DATA_HOME;
    delete process.env.XDG_DATA_HOME;
    const dir = getNodetoolDataDir();
    expect(dir).not.toContain("Library/Application Support");
    expect(dir).toContain(".local/share/nodetool");
  });
});

describe("getNodetoolCacheDir", () => {
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("prefers NODETOOL_CACHE_DIR", () => {
    saved.NODETOOL_CACHE_DIR = process.env.NODETOOL_CACHE_DIR;
    process.env.NODETOOL_CACHE_DIR = "/custom/cache";
    expect(getNodetoolCacheDir()).toBe("/custom/cache");
  });

  it("uses XDG_CACHE_HOME when set (non-Windows)", () => {
    if (process.platform === "win32") return;
    saved.NODETOOL_CACHE_DIR = process.env.NODETOOL_CACHE_DIR;
    saved.XDG_CACHE_HOME = process.env.XDG_CACHE_HOME;
    delete process.env.NODETOOL_CACHE_DIR;
    process.env.XDG_CACHE_HOME = "/custom/cache-home";
    expect(getNodetoolCacheDir()).toBe("/custom/cache-home/nodetool");
  });

  it("ignores a blank XDG_CACHE_HOME", () => {
    if (process.platform === "win32") return;
    saved.NODETOOL_CACHE_DIR = process.env.NODETOOL_CACHE_DIR;
    saved.XDG_CACHE_HOME = process.env.XDG_CACHE_HOME;
    delete process.env.NODETOOL_CACHE_DIR;
    process.env.XDG_CACHE_HOME = "";
    expect(getNodetoolCacheDir()).toBe(join(homedir(), ".cache", "nodetool"));
  });

  it("stays out of the data directory, which is not disposable", () => {
    if (process.platform === "win32") return;
    saved.NODETOOL_CACHE_DIR = process.env.NODETOOL_CACHE_DIR;
    saved.XDG_CACHE_HOME = process.env.XDG_CACHE_HOME;
    delete process.env.NODETOOL_CACHE_DIR;
    delete process.env.XDG_CACHE_HOME;
    expect(getNodetoolCacheDir()).toBe(join(homedir(), ".cache", "nodetool"));
    expect(getNodetoolCacheDir()).not.toContain(getNodetoolDataDir());
  });
});

describe("getDefaultDbPath", () => {
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("uses DB_PATH env var when set", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    process.env.DB_PATH = "/override/my.db";
    delete process.env.DATABASE_URL;
    expect(getDefaultDbPath()).toBe("/override/my.db");
  });

  it("throws when DB_PATH and DATABASE_URL are both set", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    process.env.DB_PATH = "/override/my.db";
    process.env.DATABASE_URL = "postgresql://user:pass@localhost/nodetool";
    expect(() => getDefaultDbPath()).toThrow(/DB_PATH and DATABASE_URL/);
    expect(() => getPostgresDatabaseUrl()).toThrow(/DB_PATH and DATABASE_URL/);
  });

  it("uses DATABASE_URL when DB_PATH is not set", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DB_PATH;
    process.env.DATABASE_URL = "sqlite:///override/my.db";
    expect(getDefaultDbPath()).toBe("/override/my.db");
  });

  it("returns a PostgreSQL DATABASE_URL", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DB_PATH;
    process.env.DATABASE_URL = "postgresql://user:pass@localhost/nodetool";
    expect(getPostgresDatabaseUrl()).toBe(
      "postgresql://user:pass@localhost/nodetool"
    );
  });

  it("supports Prisma-style file DATABASE_URL values", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DB_PATH;
    process.env.DATABASE_URL = "file:./dev.db";
    expect(getDefaultDbPath()).toBe("./dev.db");
  });

  it("preserves leading slash on POSIX for file:///C:/... DATABASE_URL (A1R2-13)", () => {
    if (process.platform === "win32") return;
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DB_PATH;
    process.env.DATABASE_URL = "file:///C:/data/x.db";
    expect(getDefaultDbPath()).toBe("/C:/data/x.db");
  });

  it("rejects SQLite URI query params, memory URIs, authorities, and outer whitespace in DATABASE_URL (A1R2-3, A1R2-12)", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DB_PATH;

    for (const badUrl of [
      "file:session?mode=memory",
      "file:memdb?mode=memory&cache=shared",
      "file::memory:",
      "file:",
      "file:missing.db?mode=rw",
      "file:shared.db?cache=shared",
      "file://remotehost/shared.db",
      "file://localhost/shared.db",
      "file:./dev.db ",
      " file:./dev.db",
      "sqlite:session?mode=memory",
      "sqlite::memory:",
      "sqlite://",
      "sqlite:///",
      "sqlite://:memory:",
      "sqlite://remote/shared.db",
      "sqlite://localhost/shared.db",
      "sqlite://shared.db",
      "sqlite:./dev.db ",
      "sqlite: ./dev.db"
    ]) {
      process.env.DATABASE_URL = badUrl;
      expect(() => getDefaultDbPath(), badUrl).toThrow();
    }
    // Pass embedded NUL via overrides because OS process.env strips/truncates C NUL bytes.
    expect(() => getDefaultDbPath({ DATABASE_URL: "sqlite:///abs/path\0.db" })).toThrow(/NUL/i);
  });

  it("preserves documented relative and absolute sqlite: DATABASE_URL forms (A1R3-11, A1R4-13)", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DB_PATH;

    process.env.DATABASE_URL = "sqlite:./dev.db";
    expect(getDefaultDbPath()).toBe("./dev.db");

    process.env.DATABASE_URL = "sqlite:dev.db";
    expect(getDefaultDbPath()).toBe("dev.db");

    process.env.DATABASE_URL = "sqlite:///abs/path.db";
    expect(getDefaultDbPath()).toBe("/abs/path.db");

    process.env.DATABASE_URL = "sqlite:///C:/data/app.db";
    expect(getDefaultDbPath()).toBe(
      process.platform === "win32" ? "C:/data/app.db" : "/C:/data/app.db"
    );
  });

  it("rejects extra leading slashes and empty filenames in sqlite:/// DATABASE_URL (A1R4-13)", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DB_PATH;

    for (const badUrl of [
      "sqlite:////",
      "sqlite:////server/share/data.db",
      "sqlite://///abs/path.db",
      "sqlite:///dir/",
      "sqlite:///tmp/new-dir/.",
      "sqlite:///tmp/new-dir/..",
      "sqlite:///.",
      "sqlite:///..",
      "sqlite:///C:/",
      "sqlite:///C:",
      "sqlite:///C:/.",
      "sqlite:.",
      "sqlite:..",
      "sqlite:./",
      "sqlite:../",
      "sqlite:./new-dir/",
      "sqlite:./new-dir/.",
      "sqlite:./new-dir/..",
      "sqlite:C:.",
      "sqlite:C:..",
      "sqlite:///C:.",
      "sqlite:///C:.."
    ]) {
      process.env.DATABASE_URL = badUrl;
      expect(() => getDefaultDbPath(), badUrl).toThrow();
    }
  });

  it("uses platform-specific separator rules for sqlite: filenames (A1R6-16)", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DB_PATH;

    // Platform helper: POSIX allows backslash in filenames (e.g. `ledger\.`),
    // while Windows treats backslash as a separator and rejects drive-relative `.` / `..`.
    expect(hasValidSqliteFilename("ledger\\.", "linux")).toBe(true);
    expect(hasValidSqliteFilename("ledger\\.", "darwin")).toBe(true);
    expect(hasValidSqliteFilename("ledger\\.", "win32")).toBe(false);

    expect(hasValidSqliteFilename("C:.", "win32")).toBe(false);
    expect(hasValidSqliteFilename("C:..", "win32")).toBe(false);
    expect(hasValidSqliteFilename("/C:.", "win32")).toBe(false);
    expect(hasValidSqliteFilename("/C:..", "win32")).toBe(false);
    expect(hasValidSqliteFilename("C:app.db", "win32")).toBe(true);

    if (process.platform !== "win32") {
      process.env.DATABASE_URL = "sqlite:ledger\\.";
      expect(getDefaultDbPath()).toBe("ledger\\.");
    } else {
      process.env.DATABASE_URL = "sqlite:ledger\\.";
      expect(() => getDefaultDbPath()).toThrow();
    }
  });

  it("enforces classifySqliteTarget validation inside getDefaultDbPath for DB_PATH, DATABASE_URL, and computed defaults (A1R3-19, A1R4-14)", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;

    for (const badDbPath of [
      "file:shared.db",
      "file::memory:",
      "file:mem?mode=memory",
      " /override/my.db",
      "/override/my.db ",
      "writer.lock ",
      "writer.lock",
      "/override/writer.lock",
      "/override/server.instance.json",
      "/override/server.instance.lock",
      "/override/SERVER.INSTANCE.JSON"
    ]) {
      process.env.DB_PATH = badDbPath;
      expect(() => getDefaultDbPath(), badDbPath).toThrow();
    }
    expect(() => getDefaultDbPath({ DB_PATH: "/override/my\0.db" })).toThrow(/NUL/i);
    expect(() =>
      getDefaultDbPath({ DATABASE_URL: "sqlite:///override/writer.lock" })
    ).toThrow(/reserved control file/i);
    expect(() =>
      getDefaultDbPath({ DATABASE_URL: "file:./server.instance.json" })
    ).toThrow(/reserved control file/i);
    expect(() =>
      getDefaultDbPath(
        process.platform === "win32"
          ? { APPDATA: "C:\\tmp\\bad\0dir" }
          : { XDG_DATA_HOME: "/tmp/bad\0dir" }
      )
    ).toThrow(/NUL/i);

    process.env.DB_PATH = ":memory:";
    expect(getDefaultDbPath()).toBe(":memory:");

    process.env.DB_PATH = "";
    expect(getDefaultDbPath()).toBe("");
  });

  it("ignores non-SQLite DATABASE_URL values", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DB_PATH;
    process.env.DATABASE_URL = "postgres://localhost/nodetool";
    expect(getDefaultDbPath()).toBe(
      join(getNodetoolDataDir(), "nodetool.sqlite3")
    );
  });

  it("treats bare Windows drive paths in DATABASE_URL as filesystem paths rather than URI schemes", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DB_PATH;
    for (const winPath of ["C:\\data\\app.db", "D:/foo/bar.sqlite", "c:\\nodetool.sqlite3"]) {
      process.env.DATABASE_URL = winPath;
      expect(getDefaultDbPath()).toBe(winPath);
      expect(getDefaultDbPath({ DATABASE_URL: winPath })).toBe(winPath);
    }
  });

  it("defaults to nodetool.sqlite3 inside data dir", () => {
    saved.DB_PATH = process.env.DB_PATH;
    saved.DATABASE_URL = process.env.DATABASE_URL;
    delete process.env.DB_PATH;
    delete process.env.DATABASE_URL;
    expect(getDefaultDbPath()).toBe(
      join(getNodetoolDataDir(), "nodetool.sqlite3")
    );
  });
});

describe("getDefaultVectorstoreDbPath", () => {
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("uses VECTORSTORE_DB_PATH env var when set", () => {
    saved.VECTORSTORE_DB_PATH = process.env.VECTORSTORE_DB_PATH;
    process.env.VECTORSTORE_DB_PATH = "/override/vec.db";
    expect(getDefaultVectorstoreDbPath()).toBe("/override/vec.db");
  });

  it("defaults to vectorstore.db inside data dir", () => {
    saved.VECTORSTORE_DB_PATH = process.env.VECTORSTORE_DB_PATH;
    delete process.env.VECTORSTORE_DB_PATH;
    expect(getDefaultVectorstoreDbPath()).toBe(
      join(getNodetoolDataDir(), "vectorstore.db")
    );
  });

  it.each(["", "   "])("ignores a blank VECTORSTORE_DB_PATH (%j)", (value) => {
    saved.VECTORSTORE_DB_PATH = process.env.VECTORSTORE_DB_PATH;
    process.env.VECTORSTORE_DB_PATH = value;
    expect(getDefaultVectorstoreDbPath()).toBe(
      join(getNodetoolDataDir(), "vectorstore.db")
    );
  });
});

describe("getDefaultAssetsPath", () => {
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("uses ASSET_FOLDER env var when set", () => {
    saved.ASSET_FOLDER = process.env.ASSET_FOLDER;
    saved.STORAGE_PATH = process.env.STORAGE_PATH;
    process.env.ASSET_FOLDER = "/my/assets";
    delete process.env.STORAGE_PATH;
    expect(getDefaultAssetsPath()).toBe("/my/assets");
  });

  it("uses STORAGE_PATH when ASSET_FOLDER is not set", () => {
    saved.ASSET_FOLDER = process.env.ASSET_FOLDER;
    saved.STORAGE_PATH = process.env.STORAGE_PATH;
    delete process.env.ASSET_FOLDER;
    process.env.STORAGE_PATH = "/storage/path";
    expect(getDefaultAssetsPath()).toBe("/storage/path");
  });

  it("falls back to STORAGE_PATH when ASSET_FOLDER is blank", () => {
    saved.ASSET_FOLDER = process.env.ASSET_FOLDER;
    saved.STORAGE_PATH = process.env.STORAGE_PATH;
    process.env.ASSET_FOLDER = "   ";
    process.env.STORAGE_PATH = "/storage/path";
    expect(getDefaultAssetsPath()).toBe("/storage/path");
  });

  it.each(["", "   "])("ignores blank ASSET_FOLDER and STORAGE_PATH (%j)", (value) => {
    saved.ASSET_FOLDER = process.env.ASSET_FOLDER;
    saved.STORAGE_PATH = process.env.STORAGE_PATH;
    process.env.ASSET_FOLDER = value;
    process.env.STORAGE_PATH = value;
    expect(getDefaultAssetsPath()).toBe(join(getNodetoolDataDir(), "assets"));
  });

  it("defaults to assets inside data dir", () => {
    saved.ASSET_FOLDER = process.env.ASSET_FOLDER;
    saved.STORAGE_PATH = process.env.STORAGE_PATH;
    delete process.env.ASSET_FOLDER;
    delete process.env.STORAGE_PATH;
    expect(getDefaultAssetsPath()).toBe(join(getNodetoolDataDir(), "assets"));
  });
});

describe("getDefaultTransformersJsCacheDir", () => {
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("uses TRANSFORMERS_JS_CACHE_DIR env var when set", () => {
    saved.TRANSFORMERS_JS_CACHE_DIR = process.env.TRANSFORMERS_JS_CACHE_DIR;
    process.env.TRANSFORMERS_JS_CACHE_DIR = "/override/tjs-cache";
    expect(getDefaultTransformersJsCacheDir()).toBe("/override/tjs-cache");
  });

  it.each(["", "   "])("ignores a blank TRANSFORMERS_JS_CACHE_DIR (%j)", (value) => {
    saved.TRANSFORMERS_JS_CACHE_DIR = process.env.TRANSFORMERS_JS_CACHE_DIR;
    process.env.TRANSFORMERS_JS_CACHE_DIR = value;
    expect(getDefaultTransformersJsCacheDir()).toBe(
      join(getNodetoolDataDir(), "transformers-js-cache")
    );
  });
});

describe("buildAssetUrl", () => {
  it("returns /api/storage/<key>", () => {
    expect(buildAssetUrl("abc.png")).toBe("/api/storage/abc.png");
    expect(buildAssetUrl("temp/uuid.png")).toBe("/api/storage/temp/uuid.png");
  });

  it("strips leading slashes from the key", () => {
    expect(buildAssetUrl("/abc.png")).toBe("/api/storage/abc.png");
    expect(buildAssetUrl("///temp/uuid.png")).toBe(
      "/api/storage/temp/uuid.png"
    );
  });

  it("percent-encodes reserved chars while preserving / separators", () => {
    expect(buildAssetUrl("my file.png")).toBe("/api/storage/my%20file.png");
    expect(buildAssetUrl("a#b.png")).toBe("/api/storage/a%23b.png");
    expect(buildAssetUrl("dir/my file#1.png")).toBe(
      "/api/storage/dir/my%20file%231.png"
    );
  });

  it("round-trips reserved chars through decodeURIComponent per segment", () => {
    const key = "dir/my file#1.png";
    const url = buildAssetUrl(key);
    const decoded = url
      .replace("/api/storage/", "")
      .split("/")
      .map(decodeURIComponent)
      .join("/");
    expect(decoded).toBe(key);
  });
});

describe("getHfHubCacheDir", () => {
  const KEYS = ["HF_HUB_CACHE", "HUGGINGFACE_HUB_CACHE", "HF_HOME", "XDG_CACHE_HOME"];
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function withEnv(env: Record<string, string>): string {
    for (const key of KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    Object.assign(process.env, env);
    return getHfHubCacheDir();
  }

  // The order Python huggingface_hub uses (huggingface_hub/constants.py).
  it.each([
    [{}, join(homedir(), ".cache", "huggingface", "hub")],
    [{ HF_HOME: "/x" }, join("/x", "hub")],
    [{ HF_HUB_CACHE: "/h" }, "/h"],
    [{ HUGGINGFACE_HUB_CACHE: "/h" }, "/h"],
    [{ XDG_CACHE_HOME: "/c" }, join("/c", "huggingface", "hub")],
    [{ HF_HUB_CACHE: "/a", HUGGINGFACE_HUB_CACHE: "/b", HF_HOME: "/x" }, "/a"],
    [{ HUGGINGFACE_HUB_CACHE: "/b", HF_HOME: "/x" }, "/b"],
    [{ HF_HOME: "/x", XDG_CACHE_HOME: "/c" }, join("/x", "hub")],
    [{ HF_HUB_CACHE: "  " }, join(homedir(), ".cache", "huggingface", "hub")],
    [{ HF_HUB_CACHE: "~/models" }, join(homedir(), "models")]
  ])("resolves %o to %s", (env, expected) => {
    expect(withEnv(env)).toBe(expected);
  });
});

describe("getLlamaCppCacheDir", () => {
  const saved: Record<string, string | undefined> = {};
  afterEach(() => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("honours LLAMA_CACHE on every platform", () => {
    saved.LLAMA_CACHE = process.env.LLAMA_CACHE;
    process.env.LLAMA_CACHE = "/models/llama";
    expect(getLlamaCppCacheDir()).toBe("/models/llama");
  });

  it("uses XDG_CACHE_HOME on Linux", () => {
    if (process.platform !== "linux") return;
    saved.LLAMA_CACHE = process.env.LLAMA_CACHE;
    saved.XDG_CACHE_HOME = process.env.XDG_CACHE_HOME;
    delete process.env.LLAMA_CACHE;
    process.env.XDG_CACHE_HOME = "/c";
    expect(getLlamaCppCacheDir()).toBe(join("/c", "llama.cpp"));
  });
});
