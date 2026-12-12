import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildConfigureArgs,
  isCMakeBoolEnabled,
  needsEditorConfigure,
  readBuildCache
} from "../../native/game/scripts/run-editor.mjs";

describe("native/game/scripts/run-editor.mjs", () => {
  it("recognizes CMake truthy boolean values", () => {
    expect(isCMakeBoolEnabled("ON")).toBe(true);
    expect(isCMakeBoolEnabled("TRUE")).toBe(true);
    expect(isCMakeBoolEnabled("1")).toBe(true);
    expect(isCMakeBoolEnabled("YES")).toBe(true);
    expect(isCMakeBoolEnabled("OFF")).toBe(false);
    expect(isCMakeBoolEnabled("FALSE")).toBe(false);
    expect(isCMakeBoolEnabled("0")).toBe(false);
    expect(isCMakeBoolEnabled(undefined)).toBe(false);
  });

  it("requires configure when CMakeCache.txt is missing, incomplete, or disables player/editor", () => {
    const dir = mkdtempSync(join(tmpdir(), "run-editor-cache-"));
    try {
      expect(readBuildCache(dir)).toBeUndefined();
      expect(needsEditorConfigure(dir)).toBe(true);

      // Headless cache left by scripts/check-native-game.mjs
      writeFileSync(join(dir, "cmake_install.cmake"), "# generated\n");
      writeFileSync(
        join(dir, "CMakeCache.txt"),
        [
          "// Headless cache",
          "CMAKE_GENERATOR:INTERNAL=Ninja",
          "CMAKE_BUILD_TYPE:STRING=Debug",
          "GAME_BUILD_PLAYER:BOOL=OFF",
          "GAME_BUILD_EDITOR:BOOL=OFF"
        ].join("\n")
      );
      const headlessCache = readBuildCache(dir);
      expect(headlessCache?.CMAKE_GENERATOR).toBe("Ninja");
      expect(needsEditorConfigure(dir, headlessCache)).toBe(true);

      // Only editor enabled, player disabled
      writeFileSync(
        join(dir, "CMakeCache.txt"),
        "GAME_BUILD_PLAYER:BOOL=OFF\nGAME_BUILD_EDITOR:BOOL=ON\n"
      );
      expect(needsEditorConfigure(dir)).toBe(true);

      // Both enabled and cmake_install.cmake present
      writeFileSync(
        join(dir, "CMakeCache.txt"),
        "GAME_BUILD_PLAYER:BOOL=ON\nGAME_BUILD_EDITOR:BOOL=ON\n"
      );
      expect(needsEditorConfigure(dir)).toBe(false);

      // Both enabled, but cmake_install.cmake missing (aborted prior configure)
      rmSync(join(dir, "cmake_install.cmake"));
      expect(needsEditorConfigure(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves generator and build type on reconfigure while enabling editor targets", () => {
    const freshArgs = buildConfigureArgs({
      sourceDir: "/src/native/game",
      buildDir: "/src/native/game/build",
      cache: undefined,
      buildType: "RelWithDebInfo",
      explicitBuildType: false,
      prefix: "/opt/homebrew/opt/qt"
    });
    expect(freshArgs).toEqual([
      "-S", "/src/native/game",
      "-B", "/src/native/game/build",
      "-G", "Ninja",
      "-DCMAKE_BUILD_TYPE=RelWithDebInfo",
      "-DGAME_BUILD_PLAYER=ON",
      "-DGAME_BUILD_EDITOR=ON",
      "-DGAME_EDITOR_CHAT=ON",
      "-DCMAKE_PREFIX_PATH=/opt/homebrew/opt/qt"
    ]);

    const reconfigureArgs = buildConfigureArgs({
      sourceDir: "/src/native/game",
      buildDir: "/src/native/game/build",
      cache: { CMAKE_GENERATOR: "Unix Makefiles", GAME_BUILD_EDITOR: "OFF", GAME_BUILD_PLAYER: "OFF" },
      buildType: "RelWithDebInfo",
      explicitBuildType: false,
      prefix: "/opt/homebrew/opt/qt"
    });
    expect(reconfigureArgs).toEqual([
      "-S", "/src/native/game",
      "-B", "/src/native/game/build",
      "-DGAME_BUILD_PLAYER=ON",
      "-DGAME_BUILD_EDITOR=ON",
      "-DGAME_EDITOR_CHAT=ON",
      "-DCMAKE_PREFIX_PATH=/opt/homebrew/opt/qt"
    ]);

    const explicitBuildTypeArgs = buildConfigureArgs({
      sourceDir: "/src/native/game",
      buildDir: "/src/native/game/build",
      cache: { CMAKE_GENERATOR: "Ninja", GAME_BUILD_EDITOR: "OFF", GAME_BUILD_PLAYER: "OFF" },
      buildType: "Release",
      explicitBuildType: true,
      prefix: undefined
    });
    expect(explicitBuildTypeArgs).toEqual([
      "-S", "/src/native/game",
      "-B", "/src/native/game/build",
      "-DCMAKE_BUILD_TYPE=Release",
      "-DGAME_BUILD_PLAYER=ON",
      "-DGAME_BUILD_EDITOR=ON",
      "-DGAME_EDITOR_CHAT=ON"
    ]);
  });

  it.runIf(process.platform !== "win32")(
    "skips reconfigure and build when --no-build is passed and the binary exists",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "run-editor-nobuild-"));
      try {
        writeFileSync(join(dir, "CMakeCache.txt"), "GAME_BUILD_EDITOR:BOOL=OFF\nGAME_BUILD_PLAYER:BOOL=OFF\n");
        const stubEditor = join(dir, "game-editor");
        writeFileSync(stubEditor, "#!/bin/sh\necho launched \"$@\"\n");
        chmodSync(stubEditor, 0o755);
        // Put a failing cmake on PATH so any configure/build invocation fails the test.
        const stubCmake = join(dir, "cmake");
        writeFileSync(stubCmake, "#!/bin/sh\necho cmake-should-not-run >&2\nexit 99\n");
        chmodSync(stubCmake, 0o755);

        const result = spawnSync(
          process.execPath,
          [resolve("native/game/scripts/run-editor.mjs"), "--no-build", "--", "--quit-after", "500"],
          {
            cwd: resolve("."),
            encoding: "utf8",
            env: {
              ...process.env,
              NODETOOL_GAME_BUILD_DIR: dir,
              PATH: `${dir}${delimiter}${process.env.PATH}`
            }
          }
        );
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout.trim()).toBe("launched --quit-after 500");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );
});
