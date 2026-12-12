import { chmod, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { NativeGameDocument } from "@nodetool-ai/protocol/native-game";
import {
  buildContentManifest,
  collectDirectoryInventory,
  commitStagedExport,
  pathExists,
  sha256Hex,
  validateAndStageContent,
  verifyAndLoadDependencyLicenses,
  writeStagedFiles,
  type ExportFileDigest
} from "./common.js";
import {
  assertToolchainReady,
  checkServerToolchain,
  type ToolchainCheckReport,
  type ToolchainProbe
} from "./toolchain.js";

export interface ExportServerOptions {
  readonly assetsDir: string;
  readonly out: string;
  readonly force?: boolean;
  readonly requireTools?: boolean;
  readonly buildDir?: string;
  readonly serverBinary?: string;
  readonly noticesPath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly toolchainProbe?: ToolchainProbe;
}

export interface ExportServerReport {
  readonly engine: string;
  readonly schemaVersion: number;
  readonly dimension: "2d" | "3d";
  readonly target: "server";
  readonly output: string;
  readonly entry: string;
  readonly mode: "prebuilt-binary" | "container-source";
  readonly serverBinaryDigest?: string;
  readonly documentDigest: string;
  readonly assetManifestDigest: string;
  readonly assetBytes: number;
  readonly licenses: readonly string[];
  readonly toolchain: ToolchainCheckReport;
  readonly files: readonly ExportFileDigest[];
}

function buildPrebuiltDockerfile(): string {
  return `# Reproducible Linux dedicated game server container (prebuilt binary bundle).
FROM debian:bookworm-slim AS runtime

RUN useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin gameserver

COPY bin/game-server /usr/local/bin/game-server
COPY content /srv/match
COPY THIRD_PARTY_NOTICES.txt /usr/share/doc/nodetool-game-server/THIRD_PARTY_NOTICES.txt
RUN chmod 0755 /usr/local/bin/game-server

USER gameserver
WORKDIR /srv/match
EXPOSE 7777/tcp

ENTRYPOINT ["/usr/local/bin/game-server"]
CMD ["--document", "/srv/match/game.json", "--manifest", "/srv/match/content-manifest.json", "--host", "0.0.0.0", "--port", "7777"]
`;
}

function buildSourceDockerfile(): string {
  return `# Reproducible Linux dedicated game server container (source build + exported match content).
# Build from the NodeTool repository root with --build-context bundle=<this-export-dir>:
#   docker build -f <this-export-dir>/Dockerfile --build-context bundle=<this-export-dir> -t nodetool-game-server:latest .

FROM debian:bookworm-slim AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \\
    ca-certificates \\
    cmake \\
    g++ \\
    git \\
    ninja-build \\
    xz-utils \\
  && rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY native/game /src/native/game

RUN cmake -S /src/native/game -B /build -G Ninja \\
    -DCMAKE_BUILD_TYPE=Release \\
    -DGAME_BUILD_PLAYER=OFF \\
    -DGAME_BUILD_EDITOR=OFF \\
    -DGAME_BUILD_DEPENDENCY_PROBES=OFF \\
    -DBUILD_TESTING=OFF \\
  && cmake --build /build --target game-server -j "$(nproc)" \\
  && strip /build/game-server

FROM debian:bookworm-slim AS runtime

RUN useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin gameserver

COPY --from=builder /build/game-server /usr/local/bin/game-server
COPY --from=bundle content /srv/match
COPY --from=bundle THIRD_PARTY_NOTICES.txt /usr/share/doc/nodetool-game-server/THIRD_PARTY_NOTICES.txt

USER gameserver
WORKDIR /srv/match
EXPOSE 7777/tcp

ENTRYPOINT ["/usr/local/bin/game-server"]
CMD ["--document", "/srv/match/game.json", "--manifest", "/srv/match/content-manifest.json", "--host", "0.0.0.0", "--port", "7777"]
`;
}

function buildRunServerScript(hasPrebuiltBinary: boolean): string {
  const binaryResolve = hasPrebuiltBinary
    ? 'SERVER_BIN="${GAME_SERVER_BIN:-$ROOT_DIR/bin/game-server}"'
    : 'SERVER_BIN="${GAME_SERVER_BIN:-game-server}"';
  return `#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
${binaryResolve}
HOST="\${GAME_SERVER_HOST:-0.0.0.0}"
PORT="\${GAME_SERVER_PORT:-7777}"

if [[ ! -x "$SERVER_BIN" ]] && ! command -v "$SERVER_BIN" >/dev/null 2>&1; then
  echo "Dedicated game-server binary not found: $SERVER_BIN" >&2
  exit 1
fi

exec "$SERVER_BIN" \\
  --document "$ROOT_DIR/content/game.json" \\
  --manifest "$ROOT_DIR/content/content-manifest.json" \\
  --host "$HOST" \\
  --port "$PORT" \\
  "$@"
`;
}

function buildContainerScript(hasPrebuiltBinary: boolean): string {
  if (hasPrebuiltBinary) {
    return `#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TAG="\${1:-nodetool-game-server:latest}"
if ! command -v docker >/dev/null 2>&1; then
  echo "Missing required tool: docker" >&2
  exit 1
fi
exec docker build -f "$ROOT_DIR/Dockerfile" -t "$TAG" "$ROOT_DIR"
`;
  }
  return `#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="\${1:-}"
TAG="\${2:-nodetool-game-server:latest}"
if ! command -v docker >/dev/null 2>&1; then
  echo "Missing required tool: docker" >&2
  exit 1
fi
if [[ -z "$REPO_ROOT" ]]; then
  echo "Usage: $0 <path-to-nodetool-repo-root> [image-tag]" >&2
  exit 2
fi
exec docker build -f "$ROOT_DIR/Dockerfile" --build-context "bundle=$ROOT_DIR" -t "$TAG" "$REPO_ROOT"
`;
}

function buildServerReadme(title: string, hasPrebuiltBinary: boolean): string {
  return `# ${title} — Dedicated Linux Game Server Bundle

## Contents

- \`content/game.json\` — Validated native game document
- \`content/assets/\` and \`content/content-manifest.json\` — Bundled content with SHA-256 digests
- \`server-config.json\` — Server match defaults and content digests
- \`Dockerfile\` — Reproducible Linux container recipe (non-root \`gameserver\` user, port \`7777/tcp\`)
- \`THIRD_PARTY_NOTICES.txt\` — Required third-party dependency license notices
- \`scripts/run-server.sh\` and \`scripts/build-container.sh\` — Launch and container build helpers
${hasPrebuiltBinary ? "- `bin/game-server` — Prebuilt dedicated server binary\n" : ""}
## Running

\`\`\`sh
./scripts/run-server.sh
\`\`\`
`;
}

async function resolveOptionalServerBinary(options: ExportServerOptions): Promise<string | undefined> {
  if (options.serverBinary) {
    const resolved = resolve(options.serverBinary);
    if (!await pathExists(resolved) || !(await stat(resolved)).isFile()) {
      throw new Error(`Dedicated server binary not found: ${resolved}`);
    }
    return resolved;
  }
  if (options.buildDir) {
    const candidate = join(resolve(options.buildDir), "game-server");
    if (await pathExists(candidate) && (await stat(candidate)).isFile()) {
      return candidate;
    }
  }
  return undefined;
}

const serverMultiplayerSchema = z.object({
  maxPlayers: z.number().int().min(1).max(16).optional(),
  tickRate: z.number().int().min(1).max(240).optional(),
  snapshotRate: z.number().int().min(1).max(240).optional(),
  reconnectGraceSeconds: z.number().min(0).max(600).optional()
});

function readDocumentMultiplayerConfig(document: NativeGameDocument): z.infer<typeof serverMultiplayerSchema> | undefined {
  const candidate = (document as Readonly<Record<string, unknown>>).multiplayer;
  if (candidate === undefined) {
    return undefined;
  }
  const parsed = serverMultiplayerSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

export async function exportNativeServerBundle(
  document: NativeGameDocument,
  options: ExportServerOptions
): Promise<ExportServerReport> {
  const toolchain = checkServerToolchain(options.env, options.toolchainProbe);
  if (options.requireTools) {
    assertToolchainReady(toolchain);
  }

  const content = await validateAndStageContent(document, options.assetsDir);
  const licenses = await verifyAndLoadDependencyLicenses(options.noticesPath);
  const serverBinaryPath = await resolveOptionalServerBinary(options);
  const serverBinaryBytes = serverBinaryPath ? await readFile(serverBinaryPath) : undefined;
  const serverBinaryDigest = serverBinaryBytes ? sha256Hex(serverBinaryBytes) : undefined;
  const hasPrebuilt = serverBinaryBytes !== undefined;

  const mp = readDocumentMultiplayerConfig(content.document);
  const serverConfig = {
    schemaVersion: 1,
    host: "0.0.0.0",
    port: 7777,
    maxPlayers: mp?.maxPlayers ?? 4,
    tickRate: mp?.tickRate ?? 60,
    snapshotRate: mp?.snapshotRate ?? 20,
    reconnectGraceSeconds: mp?.reconnectGraceSeconds ?? 30,
    documentPath: "content/game.json",
    manifestPath: "content/content-manifest.json",
    documentDigest: content.documentDigest,
    assetManifestDigest: content.assetManifestDigest
  };

  return commitStagedExport(options.out, options.force === true, async (stageDir) => {
    const files = new Map<string, string | Uint8Array>();
    files.set("content/game.json", content.documentBytes);
    files.set("content/assets.manifest.json", content.assetsManifestBytes);
    for (const [assetRelPath, bytes] of content.stagedAssetFiles) {
      files.set(`content/assets/${assetRelPath}`, bytes);
    }
    const contentManifest = buildContentManifest(content, "server", {
      serverConfig: {
        maxPlayers: serverConfig.maxPlayers,
        tickRate: serverConfig.tickRate,
        snapshotRate: serverConfig.snapshotRate
      }
    });
    files.set("content/content-manifest.json", `${JSON.stringify(contentManifest, null, 2)}\n`);
    files.set("server-config.json", `${JSON.stringify(serverConfig, null, 2)}\n`);
    files.set("Dockerfile", hasPrebuilt ? buildPrebuiltDockerfile() : buildSourceDockerfile());
    files.set("THIRD_PARTY_NOTICES.txt", licenses.noticesText);
    files.set("scripts/run-server.sh", buildRunServerScript(hasPrebuilt));
    files.set("scripts/build-container.sh", buildContainerScript(hasPrebuilt));
    files.set("README.md", buildServerReadme(content.document.title, hasPrebuilt));
    if (serverBinaryBytes) {
      files.set("bin/game-server", serverBinaryBytes);
    }

    await writeStagedFiles(stageDir, files);
    await chmod(join(stageDir, "scripts", "run-server.sh"), 0o755);
    await chmod(join(stageDir, "scripts", "build-container.sh"), 0o755);
    if (hasPrebuilt) {
      await chmod(join(stageDir, "bin", "game-server"), 0o755);
    }

    const inventory = await collectDirectoryInventory(stageDir);
    const reportBase: { -readonly [K in keyof ExportServerReport]: ExportServerReport[K] } = {
      engine: content.document.engine,
      schemaVersion: content.document.schemaVersion,
      dimension: content.document.dimension,
      target: "server",
      output: options.out,
      entry: "Dockerfile",
      mode: hasPrebuilt ? "prebuilt-binary" : "container-source",
      documentDigest: content.documentDigest,
      assetManifestDigest: content.assetManifestDigest,
      assetBytes: content.assetBytes,
      licenses: licenses.verifiedLicenses,
      toolchain,
      files: inventory
    };
    if (serverBinaryDigest) {
      reportBase.serverBinaryDigest = serverBinaryDigest;
    }
    const report: ExportServerReport = reportBase;

    await writeStagedFiles(
      stageDir,
      new Map<string, string | Uint8Array>([["bundle.json", `${JSON.stringify(report, null, 2)}\n`]])
    );
    return report;
  });
}
