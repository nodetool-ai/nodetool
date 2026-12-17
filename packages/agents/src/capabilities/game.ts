import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { importPack } from "@nodetool-ai/node-catalog";
import { createLogger, getManagedWorkspaceDir, managedWorkspaceKey, workspaceStorageKind } from "@nodetool-ai/config";
import { AmbiguousGameIdError, MissingGameDraftSourceError, Asset, Game, Prediction, Project, Workspace } from "@nodetool-ai/models";
import { anyGameAssetBinding as gameAssetBinding, gameAssetBinding as legacyAssetBinding, gameAssetBinding3D, anyGameDocument as gameDocument, gameInputFrame, shortResourceId, type AnyGameAssetBinding, type AnyGameDocument as GameDocument, type GameDocument as LegacyGameDocument, type GameDocument3D, type GameInputFrame, type GameRenderFrame } from "@nodetool-ai/protocol";
import { autoplayNativeGame, MAX_GAME_ROUTE_TICKS, createMemoryGameSaveStorage, createScriptedGameSession, GamePlayerSaves, createTopDownRoomGame, createNative3DGame, decodePreparedGameCollider3D, validateAnyGame, trackGameAuthoringEdits, anyGameDocumentOp as gameDocumentOp, GameOpError, type GameAutoplayOptions } from "@nodetool-ai/game-runtime";
import { workspaceFromRow } from "@nodetool-ai/execution/service";
import { assetKeyCandidates, assetObjectKey } from "@nodetool-ai/storage";
import { loadCanvas, type Workspace as RunWorkspace, type StorageAdapter } from "@nodetool-ai/runtime";
import type { TauriAppMetadata } from "@nodetool-ai/game-renderer/build-tauri";
import type { ExpoAppMetadata } from "@nodetool-ai/game-renderer/build-expo";
import type { CapabilityExport, CapabilityModule, CapabilityRun } from "./types.js";
import { gameOutline3D, inputFrames3D, playtestGame3D, captureFrames3D, colliderBinding3D, stageModelGameAsset3D } from "./game3d.js";
import type { PublishNativeGameRequest } from "./GamePublishRequest.js";
import { gameSpecs } from "./game.specs.js";
import { gameAssertions2D } from "./gameAssertions.js";
import { persistOutput } from "../tools/asset-persist.js";
import { getExampleGameBundle, installExampleGameAssets, listExampleGames } from "../game-examples.js";
import { previewGameAuthoring, applyGameAuthoring } from "../game-authoring.js";
import { gameDocumentDigest } from "../game-code-bake.js";
import { previewGameAuthoringSpec, applyGameAuthoringSpec, browseGameAssetsSpec } from "./game.specs.js";
import { browseGameAssets } from "./game-asset-browser.js";
import { GAME_BUILD_INTEGRITY_FILE, gameBuildIntegrityManifest, readGameBuildManifest, verifiedGameBuildCache } from "../game-build-integrity.js";

const log = createLogger("capabilities.game");

const MAX_PLAYTEST_TICKS = MAX_GAME_ROUTE_TICKS;
const MAX_CAPTURE_FRAMES = 8;
const MAX_BUILD_ASSETS = 128;
const MAX_BUILD_ASSET_BYTES = 64 * 1024 * 1024;
const MAX_BUILD_BYTES = 256 * 1024 * 1024;
const MAX_BUILD_FILES = 256;

const MEDIA_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "font/ttf": "ttf",
  "font/otf": "otf",
  "model/gltf-binary": "glb",
  "application/json": "json"
};

function userId(run: CapabilityRun): string | null {
  return run.context.userId ?? null;
}

async function ownedGame(user: string, id: string): Promise<Game | null> {
  try {
    const game = await Game.findOwned(user, id);
    return game && (await Project.findOwned(user, game.project_id)) ? game : null;
  } catch (error) {
    if (error instanceof AmbiguousGameIdError) return null;
    throw error;
  }
}

function openWorkspace(row: Workspace): RunWorkspace | null {
  return workspaceFromRow(row);
}

async function workspaceOf(user: string, game: Game): Promise<RunWorkspace | null> {
  const row = await Workspace.find(user, game.workspace_id);
  return row && row.project_id === game.project_id ? openWorkspace(row) : null;
}

async function projectWorkspace(user: string, projectId: string): Promise<Workspace | null> {
  // The project folder belongs to the project. A game keeps its own row, so
  // its sources never land in the folder.
  const folderId = (await Project.findOwned(user, projectId))?.workspace_id ?? null;
  const existing = (await Workspace.listByProject(user, projectId))
    .find((row) => row.id !== folderId && row.isAccessible() && (process.env["NODETOOL_ENV"] !== "production" || row.isManaged()));
  if (existing) return existing;
  const defaultRow = await Workspace.ensureDefault(user);
  const managedPath = workspaceStorageKind() === "cloud"
    ? managedWorkspaceKey(user)
    : getManagedWorkspaceDir(user);
  const rootRow = defaultRow.isManaged() ? defaultRow : new Workspace({
    user_id: user,
    name: "Managed workspace",
    path: managedPath,
    is_default: false
  });
  const root = openWorkspace(rootRow);
  if (!root) return null;
  // A cloud project folder uses the same managed key shape, so take the
  // first segment no row holds yet.
  const path = await Workspace.freeManagedProjectPath(projectId, (segment) =>
    rootRow.isVirtual() ? `${rootRow.path}/projects/${segment}` : join(rootRow.path, "projects", segment));
  await root.mkdir(`projects/${basename(path)}`);
  return (await Workspace.create({
    user_id: user,
    project_id: projectId,
    name: "Game workspace",
    path,
    is_default: false
  })) as Workspace;
}

function revisionPath(game: Game, revision: string): string {
  return `${game.source_root}/revisions/${revision}/game.json`;
}

async function readDocument(workspace: RunWorkspace, game: Game, revision: string): Promise<GameDocument | null> {
  if (!/^[a-f0-9]{32}$/.test(revision)) return null;
  const raw = await workspace.readText(revisionPath(game, revision));
  if (raw === null) return null;
  const parsed = gameDocument.safeParse(JSON.parse(raw));
  return parsed.success && parsed.data.id === game.id && parsed.data.revision === revision
    ? parsed.data
    : null;
}

async function readSource(workspace: RunWorkspace, game: Game, source: unknown, revision: unknown): Promise<GameDocument | null> {
  if (source !== undefined && source !== "draft" && source !== "revision") return null;
  if (source === "revision" || revision !== undefined) {
    return readDocument(workspace, game, typeof revision === "string" ? revision : game.current_revision);
  }
  const draft = await Game.readDraft(game.user_id, game.id, workspace);
  return draft?.document ?? null;
}

function outline(document: GameDocument): Record<string, unknown> {
  if (document.schemaVersion === 3) { return gameOutline3D(document); }
  return {
    settings: {
      schemaVersion: document.schemaVersion,
      entrySceneId: document.entrySceneId,
      pixelsPerUnit: document.pixelsPerUnit,
      tickRate: document.tickRate,
      inputActions: document.inputActions,
      collisionLayers: document.collisionLayers,
      renderEffects: document.renderEffects,
      hudEffectOrder: document.hudEffectOrder,
      audio: document.audio
    },
    scenes: document.scenes.map((scene) => ({
      id: scene.id,
      name: scene.name,
      music: scene.music,
      lighting: scene.lighting,
      backgrounds: scene.backgrounds,
      entities: scene.entities.map((entity) => ({
        id: entity.id,
        name: entity.name,
        parentId: entity.parentId,
        components: Object.keys(entity).filter((key) => !["id", "name", "parentId", "behaviors", "templateOnly"].includes(key)),
        behaviorKinds: entity.behaviors.map((behavior) => behavior.kind),
        scriptBytes: entity.behaviors.reduce((total, behavior) => total + (behavior.kind === "script" ? Buffer.byteLength(behavior.source) : 0), 0)
      }))
    })),
    assets: Object.fromEntries(Object.entries(document.assets).map(([slot, asset]) => [slot, { mediaKind: asset.mediaKind, width: asset.width, height: asset.height, assetId: asset.assetId }]))
  };
}

function inputFrames(value: unknown, requiredTicks = 0): GameInputFrame[] | { error: string } {
  const items = value === undefined ? [] : value;
  if (!Array.isArray(items)) return { error: "inputs must be an array" };
  const tooManyTicks = { error: `inputs must total at most ${MAX_PLAYTEST_TICKS} ticks` };
  const frames: GameInputFrame[] = [];
  for (const item of items) {
    const parsed = gameInputFrame.safeParse(item);
    if (!parsed.success) return { error: "Invalid input frame" };
    const repeats = typeof item === "object" && item !== null && "ticks" in item ? item.ticks : 1;
    if (typeof repeats !== "number" || !Number.isSafeInteger(repeats) || repeats < 1 || frames.length + repeats > MAX_PLAYTEST_TICKS) {
      return tooManyTicks;
    }
    const { pressed, justPressed } = parsed.data;
    frames.push({ pressed, justPressed });
    for (let index = 1; index < repeats; index += 1) {
      frames.push({ pressed, justPressed: [] });
    }
  }
  if (requiredTicks > MAX_PLAYTEST_TICKS) return tooManyTicks;
  while (frames.length < requiredTicks) frames.push({ pressed: [], justPressed: [] });
  return frames;
}

function captureTicks(value: unknown, fallback: number[]): number[] | { error: string } {
  const ticks = value === undefined ? fallback : value;
  const isValidTick = (tick: unknown): boolean => Number.isSafeInteger(tick) && (tick as number) >= 0 && (tick as number) <= MAX_PLAYTEST_TICKS;
  if (!Array.isArray(ticks) || ticks.length > MAX_CAPTURE_FRAMES || !ticks.every(isValidTick)) {
    return { error: `ticks must contain at most ${MAX_CAPTURE_FRAMES} values between 0 and ${MAX_PLAYTEST_TICKS}` };
  }
  return [...new Set(ticks)].sort((a, b) => a - b);
}

function imageReference(saved: Awaited<ReturnType<typeof persistOutput>>): Record<string, unknown> {
  return { type: "image", asset_id: saved.asset_id, uri: saved.asset_uri ?? saved.path, path: saved.path, mime_type: saved.mime_type };
}

async function captureFrames(run: CapabilityRun, user: string, document: LegacyGameDocument, ticks: readonly number[], inputs: readonly GameInputFrame[], seed: number, options: { camera?: unknown; scale?: unknown; sheet?: unknown; overlays?: unknown; deadlineAt?: number }): Promise<unknown> {
  const started = Date.now();
  const deadlineAt = options.deadlineAt ?? started + 15_000;
  let cancelled = false;
  let wallTimeLimited = false;
  let simulatedTicks = 0;
  const budgetReached = (): boolean => {
    cancelled = run.context.signal?.aborted === true;
    wallTimeLimited = Date.now() >= deadlineAt;
    return cancelled || wallTimeLimited;
  };
  const { captureGameFrame } = await importPack<typeof import("@nodetool-ai/game-renderer/node")>("game", "@nodetool-ai/game-renderer/node");
  const { GameParticles2D } = await importPack<typeof import("@nodetool-ai/game-renderer")>("game", "@nodetool-ai/game-renderer");
  const particles = new GameParticles2D(document.tickRate);
  const diagnostics: string[] = [];
  const storage = run.context.assetStorage;
  const assetCache = new Map<string, Uint8Array | null>();
  const resolveAsset = async (slot: string): Promise<Uint8Array | null> => {
    const binding = document.assets[slot];
    const assetId = binding?.assetId;
    if (!assetId || !/^[a-f0-9]{32}$/.test(assetId) || !storage) return null;
    if (assetCache.has(assetId)) return assetCache.get(assetId) ?? null;
    const asset = await Asset.find(user, assetId);
    const extension = asset && MEDIA_EXTENSIONS[asset.content_type];
    let bytes: Uint8Array | null = null;
    if (extension) {
      for (const key of assetKeyCandidates(user, `${assetId}.${extension}`)) {
        bytes = await storage.retrieve(storage.uriForKey(key));
        if (bytes) break;
      }
    }
    assetCache.set(assetId, bytes);
    return bytes;
  };
  const cameraOption = options.camera !== null && typeof options.camera === "object" ? (options.camera as Record<string, unknown>) : undefined;
  const cameraOverride = cameraOption && [cameraOption.x, cameraOption.y, cameraOption.zoom].every((value) => typeof value === "number" && Number.isFinite(value)) && (cameraOption.zoom as number) > 0
    ? { x: cameraOption.x as number, y: cameraOption.y as number, zoom: cameraOption.zoom as number }
    : undefined;
  const scale = typeof options.scale === "number" && Number.isFinite(options.scale) && options.scale > 0 && options.scale <= 4 ? options.scale : 1;
  const overlays = Array.isArray(options.overlays) ? options.overlays.filter((value): value is string => typeof value === "string") : [];
  const session = await createScriptedGameSession(document, seed);
  const entries: Array<{ tick: number; png: Uint8Array; visible_entities: unknown[]; hud_texts: string[]; diagnostics: string[] }> = [];
  try {
    for (const tick of ticks) {
      if (budgetReached()) {
        break;
      }
      while (simulatedTicks < tick) {
        if (simulatedTicks % 240 === 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
        if (budgetReached()) {
          break;
        }
        const step = session.step(inputs[simulatedTicks] ?? { pressed: [], justPressed: [] });
        particles.tick(step.frame, session.takePresentationEvents());
        simulatedTicks = step.tick;
      }
      if (budgetReached()) {
        break;
      }
      const sessionFrame: GameRenderFrame = session.frame();
      const frame: GameRenderFrame = cameraOverride ? { ...sessionFrame, camera: cameraOverride } : sessionFrame;
      const start = diagnostics.length;
      let png: Uint8Array;
      try {
        png = await captureGameFrame(frame, { resolveAsset, scale, particles, effects: document.renderEffects, hudEffectOrder: document.hudEffectOrder, backend: document.renderEffects?.length ? "webgpu" : "canvas2d", onDiagnostic: (message: string) => diagnostics.push(message) });
      } catch (error) {
        diagnostics.push(`WebGPU capture failed: ${error instanceof Error ? error.message : String(error)}`);
        png = await captureGameFrame(frame, { resolveAsset, scale, particles, backend: "canvas2d", onDiagnostic: (message: string) => diagnostics.push(message) });
      }
      if (budgetReached()) {
        break;
      }
      const pixelScale = frame.pixelsPerUnit * frame.camera.zoom * scale;
      if (overlays.length > 0) {
        const { createCanvas, loadImage } = await loadCanvas();
        const source = await loadImage(Buffer.from(png));
        const canvas = createCanvas(source.width, source.height);
        const context = canvas.getContext("2d");
        context.drawImage(source, 0, 0);
        context.lineWidth = 2;
        context.strokeStyle = "#ffcc00";
        context.fillStyle = "#ffcc00";
        context.font = "14px sans-serif";
        const sx = (x: number): number => canvas.width / 2 + (x - frame.camera.x) * pixelScale;
        const sy = (y: number): number => canvas.height / 2 - (y - frame.camera.y) * pixelScale;
        const definitions = new Map(document.scenes.flatMap((scene) => scene.entities.map((entity) => [entity.id, entity] as const)));
        for (const sprite of frame.sprites) {
          const entity = definitions.get(sprite.entityId);
          if (overlays.includes("ids")) context.fillText(sprite.entityId, sx(sprite.x), sy(sprite.y));
          if (overlays.includes("colliders") && entity?.collider2d) {
            const collider = entity.collider2d;
            context.strokeRect(sx(sprite.x - collider.width / 2), sy(sprite.y + collider.height / 2), collider.width * pixelScale, collider.height * pixelScale);
          }
        }
        if (overlays.includes("lights") && frame.lighting) {
          for (const light of frame.lighting.points) {
            context.beginPath();
            context.arc(sx(light.x), sy(light.y), light.radius * pixelScale, 0, Math.PI * 2);
            context.stroke();
          }
        }
        if (overlays.includes("camera_bounds")) context.strokeRect(0, 0, canvas.width, canvas.height);
        png = canvas.toBuffer("image/png");
      }
      entries.push({ tick, png, visible_entities: frame.sprites.map((sprite) => ({
        id: sprite.entityId,
        x: Math.round(frame.width * frame.pixelsPerUnit * scale / 2 + (sprite.x - frame.camera.x) * pixelScale),
        y: Math.round(frame.height * frame.pixelsPerUnit * scale / 2 - (sprite.y - frame.camera.y) * pixelScale),
        width: Math.round(sprite.width * sprite.scaleX * pixelScale),
        height: Math.round(sprite.height * sprite.scaleY * pixelScale)
      })), hud_texts: frame.hud.map((label) => label.text), diagnostics: diagnostics.slice(start) });
    }
  } finally {
    session.dispose();
  }
  const outcome = {
    ticks: simulatedTicks,
    cancelled,
    wall_time_limited: wallTimeLimited,
    route_complete: !cancelled && !wallTimeLimited && entries.length === ticks.length,
    wall_time_ms: Date.now() - started
  };
  if (options.sheet && entries.length > 1) {
    const { composeContactSheet } = await import("../timeline-preview/sheet.js");
    const sheet = await composeContactSheet(entries.map((entry) => ({ label: `Tick ${entry.tick}`, png: entry.png })));
    const saved = await persistOutput(run.context, sheet.png, { namePrefix: `game-${document.id}-sheet`, mime: "image/png" });
    return { ...outcome, image: imageReference(saved), frames: entries.map(({ tick, visible_entities, hud_texts, diagnostics }) => ({ tick, visible_entities, hud_texts, diagnostics })) };
  }
  const frames = [];
  for (const entry of entries) {
    const saved = await persistOutput(run.context, entry.png, { namePrefix: `game-${document.id}-tick-${entry.tick}`, mime: "image/png" });
    frames.push({ tick: entry.tick, image: imageReference(saved), visible_entities: entry.visible_entities, hud_texts: entry.hud_texts, diagnostics: entry.diagnostics });
  }
  return { ...outcome, frames };
}

function validateSource(source: unknown, gameId: string, revision: string): GameDocument | { error: string } {
  const parsed = gameDocument.safeParse(source);
  if (!parsed.success) return { error: parsed.error.message };
  const result = validateAnyGame({ ...parsed.data, id: gameId, revision });
  return result.valid ? result.document : { error: result.diagnostics.map((issue) => `${issue.code} ${issue.path.join(".")}: ${issue.message}`).join("; ") };
}

function summary(game: Game): Record<string, string> {
  return {
    id: game.id,
    name: game.name,
    revision: game.current_revision,
    workspace_id: game.workspace_id
  };
}

async function publish(user: string, game: Game, request: PublishNativeGameRequest): Promise<unknown> {
  const baseRevision = request.base_revision;
  if (game.current_revision !== baseRevision) return { error: "Game was modified concurrently", current_revision: game.current_revision };
  const revision = randomUUID().replace(/-/g, "");
  const workspace = await workspaceOf(user, game);
  if (!workspace) return { error: "Game workspace is unavailable" };
  const draft = await Game.readDraft(user, game.id, workspace);
  if (!draft) return { error: "Game draft not found" };
  const draftToken = request.document ? request.base_updated_at : draft.game.draft_updated_at;
  if (draftToken !== draft.game.draft_updated_at) { return { error: "Game draft was modified concurrently" }; }
  let document = validateSource(request.document ?? draft.document, game.id, revision);
  if ("error" in document) return document;
  if ((document.schemaVersion === 3) !== (draft.document.schemaVersion === 3)) { return { error: "A game cannot change dimension" }; }
  if (gameDocumentDigest(document.authoring) !== gameDocumentDigest(draft.document.authoring)) {
    return { error: "Retained authoring metadata must be updated through construction preview and apply" };
  }
  document = trackGameAuthoringEdits(draft.document, document);
  const checked = validateAnyGame(document);
  if (!checked.valid) { return { error: "Game publication rejected", diagnostics: checked.diagnostics }; }
  await workspace.write(revisionPath(game, revision), JSON.stringify(document), "application/json");
  const updated = await Game.publish(user, game.id, baseRevision, revision, draftToken, workspace, request.message);
  if (!updated) {
    try {
      await workspace.delete(revisionPath(game, revision));
    } catch (error) {
      log.error("Losing game publication revision cleanup failed", { gameId: game.id, revision, error: String(error) });
    }
    return { error: "Game was modified concurrently" };
  }
  try {
    await Game.pruneRevisionFiles(user, game.id, workspace);
  } catch (error) {
    log.error("Game publication revision cleanup failed", { gameId: game.id, error: String(error) });
  }
  return { game: summary(updated), document };
}

const create: CapabilityExport = {
  spec: gameSpecs[0],
  impl: async (run, args) => {
    const user = userId(run);
    const projectId = args["project_id"];
    const name = args["name"];
    if (!user || typeof projectId !== "string" || typeof name !== "string" || !name.trim()) {
      return { error: "project_id and name are required in a user session" };
    }
    const dimension = args["dimension"];
    if (dimension !== undefined && dimension !== "2d" && dimension !== "3d") { return { error: "dimension must be 2d or 3d" }; }
    if (args["template"] !== undefined && args["template"] !== "exploration" && args["template"] !== "topdown") { return { error: "Unknown native game template" }; }
    if (args["template"] !== undefined && args["template"] !== (dimension === "3d" ? "exploration" : "topdown")) { return { error: "Template does not match the requested dimension" }; }
    const created = await createNativeGame(user, projectId, name.trim(), undefined, dimension ?? "2d");
    return "error" in created
      ? created
      : { game: summary(created.game), document: created.document };
  }
};

/** Shared by explicit game creation and the guided asset workflow builder. */
export function createNativeGame(user: string, projectId: string, name: string, source?: LegacyGameDocument): Promise<{ game: Game; document: LegacyGameDocument } | { error: string }>;
export function createNativeGame(user: string, projectId: string, name: string, source: GameDocument3D | undefined, dimension: "3d"): Promise<{ game: Game; document: GameDocument3D } | { error: string }>;
export function createNativeGame(user: string, projectId: string, name: string, source: GameDocument | undefined, dimension: "2d" | "3d"): Promise<{ game: Game; document: GameDocument } | { error: string }>;
export async function createNativeGame(user: string, projectId: string, name: string, source?: GameDocument, dimension: "2d" | "3d" = "2d"): Promise<{ game: Game; document: GameDocument } | { error: string }> {
    if (source?.authoring) { return { error: "Attach retained construction through preview and apply after creating the game" }; }
    const project = await Project.findOwned(user, projectId);
    if (!project) return { error: "Project not found" };
    const workspaceRow = await projectWorkspace(user, project.id);
    const workspace = workspaceRow && openWorkspace(workspaceRow);
    if (!workspace || !workspaceRow) return { error: "Project workspace is unavailable" };
    const id = randomUUID().replace(/-/g, "");
    const revision = randomUUID().replace(/-/g, "");
    const document = validateSource(source ?? (dimension === "3d" ? createNative3DGame(id) : { ...createTopDownRoomGame(id), schemaVersion: 4, engineVersion: "3" }), id, revision);
    if ("error" in document) return document;
    if (source && ((document.schemaVersion === 3) !== (dimension === "3d"))) { return { error: "Supplied document does not match the requested dimension" }; }
    const game = new Game({
      id,
      user_id: user,
      project_id: project.id,
      workspace_id: workspaceRow.id,
      name: name.trim(),
      current_revision: revision
    });
    await workspace.write(revisionPath(game, revision), JSON.stringify(document), "application/json");
    const inserted = await Game.insertNew({
      id,
      userId: user,
      projectId: project.id,
      workspaceId: workspaceRow.id,
      name: name.trim(),
      revision
    });
    return inserted ? { game: inserted, document } : { error: "Game id collision" };
}

const get: CapabilityExport = {
  spec: gameSpecs[1],
  impl: async (run, args) => {
    const user = userId(run);
    const id = args["game_id"];
    if (!user || typeof id !== "string") return { error: "game_id is required in a user session" };
    let game = await ownedGame(user, id);
    if (!game) return { error: "Game not found" };
    const workspace = await workspaceOf(user, game);
    if (!workspace) return { error: "Game workspace is unavailable" };
    const readsDraft = (args["source"] === undefined || args["source"] === "draft") && args["revision"] === undefined;
    const draft = readsDraft ? await Game.readDraft(user, game.id, workspace) : null;
    const document = readsDraft ? draft?.document : await readSource(workspace, game, args["source"], args["revision"]);
    if (draft) { game = draft.game; }
    if (!document) return { error: "Game source not found" };
    const view = args["view"] ?? "outline";
    if (view === "full") return { game: summary(game), draft_updated_at: game.draft_updated_at, document };
    if (view === "outline") return { game: summary(game), draft_updated_at: game.draft_updated_at, outline: outline(document) };
    if (view === "entity") {
      const entityId = args["entity_id"];
      if (typeof entityId !== "string") return { error: "entity_id is required for entity view" };
      const matches = document.scenes.flatMap((scene) => scene.entities.filter((entity) => entity.id === entityId).map((entity) => ({ scene_id: scene.id, entity })));
      return matches.length ? { game: summary(game), draft_updated_at: game.draft_updated_at, matches } : { error: "Entity not found" };
    }
    return { error: "Unknown game view" };
  }
};

const save: CapabilityExport = {
  spec: gameSpecs[2],
  impl: async (run, args) => {
    const user = userId(run);
    const id = args["game_id"];
    const base = args["base_revision"];
    if (!user || typeof id !== "string" || typeof base !== "string") return { error: "game_id and base_revision are required" };
    const game = await ownedGame(user, id);
    if (!game) return { error: "Game not found" };
    const request = { game_id: id, base_revision: base, message: typeof args["message"] === "string" ? args["message"] : undefined };
    if (args["document"] !== undefined) {
      const token = args["base_updated_at"];
      if (typeof token !== "string" || !token) { return { error: "base_updated_at is required with an explicit document" }; }
      const parsed = gameDocument.safeParse(args["document"]);
      if (!parsed.success) { return { error: parsed.error.message }; }
      return publish(user, game, { ...request, document: parsed.data, base_updated_at: token });
    }
    return publish(user, game, request);
  }
};

const edit: CapabilityExport = {
  spec: gameSpecs[6],
  impl: async (run, args) => {
    const user = userId(run);
    const id = args["game_id"];
    if (!user || typeof id !== "string") return { error: "game_id is required in a user session" };
    const game = await ownedGame(user, id);
    if (!game) return { error: "Game not found" };
    const workspace = await workspaceOf(user, game);
    if (!workspace) return { error: "Game workspace is unavailable" };
    const parsed = gameDocumentOp.array().min(1).safeParse(args["ops"]);
    if (!parsed.success) return { error: "Invalid game ops", issues: parsed.error.issues.map((issue) => ({ op_index: typeof issue.path[0] === "number" ? issue.path[0] : 0, path: issue.path, message: issue.message })) };
    const base = args["base_updated_at"];
    if (base !== undefined && typeof base !== "string") return { error: "base_updated_at must be a string" };
    for (let attempt = 0; attempt < (base ? 1 : 2); attempt += 1) {
      const fresh = attempt === 0 ? game : await ownedGame(user, id);
      if (!fresh) return { error: "Game not found" };
      try {
        const updated = await Game.updateDraft(user, fresh.id, base ?? fresh.draft_updated_at, parsed.data, workspace, { actor: "agent", threadId: run.context.threadId ?? undefined, messageId: run.context.get?.<string>("chat_message_id") ?? undefined });
        if (updated) return { game: summary(updated.game), draft_updated_at: updated.game.draft_updated_at, document: updated.document };
      } catch (error) {
        if (error instanceof GameOpError) return { error: "Game edit rejected", issues: error.issues.map((issue) => ({ op_index: issue.opIndex, path: issue.path, message: issue.message })) };
        throw error;
      }
    }
    return { error: "Game draft was modified concurrently", draft_updated_at: (await ownedGame(user, id))?.draft_updated_at };
  }
};

const install: CapabilityExport = {
  spec: gameSpecs[3],
  impl: async (run, args) => {
    const user = userId(run);
    const id = args["game_id"];
    const base = args["base_revision"];
    const slot = args["slot"];
    if (!user || typeof id !== "string" || typeof slot !== "string" || !slot) {
      return { error: "game_id and slot are required" };
    }
    const game = await ownedGame(user, id);
    if (!game) return { error: "Game not found" };
    const parsed = gameAssetBinding.safeParse(args["binding"]);
    if (!parsed.success || !/^[a-f0-9]{64}$/.test(parsed.data.digest)) {
      return { error: "Invalid asset binding or digest" };
    }
    if (parsed.data.mediaKind === "font" && !parsed.data.fontFormat) {
      return { error: "Font binding needs a TrueType or OpenType format" };
    }
    if (parsed.data.mediaKind === "hdri") {
      return { error: "HDRI candidates cannot be installed until HDRI preparation verifies their bytes and dimensions" };
    }
    const workspace = await workspaceOf(user, game);
    if (!workspace) return { error: "Game workspace is unavailable" };
    const candidateId = args["candidate_workspace_id"];
    let candidateWorkspace = workspace;
    if (candidateId !== undefined) {
      if (typeof candidateId !== "string") return { error: "candidate_workspace_id must be a string" };
      const row = await Workspace.find(user, candidateId);
      if (!row || row.project_id !== game.project_id) return { error: "Candidate workspace not found" };
      const resolved = openWorkspace(row);
      if (!resolved) return { error: "Candidate workspace is unavailable" };
      candidateWorkspace = resolved;
    }
    const formats = parsed.data.mediaKind === "model" ? [["glb", "model/gltf-binary"]]
      : parsed.data.mediaKind === "collider" ? [["json", "application/json"]]
      : parsed.data.mediaKind === "audio"
      ? [["wav", "audio/wav"], ["mp3", "audio/mpeg"], ["ogg", "audio/ogg"]]
      : parsed.data.mediaKind === "font"
        ? [[parsed.data.fontFormat, `font/${parsed.data.fontFormat}`]]
        : [["png", "image/png"], ["jpg", "image/jpeg"], ["webp", "image/webp"]];
    let candidate: { path: string; extension: string; contentType: string; bytes: Uint8Array } | null = null;
    for (const [extension, contentType] of formats) {
      if (!extension) continue;
      const path = `${game.source_root}/assets/${parsed.data.digest}.${extension}`;
      const bytes = await candidateWorkspace.read(path);
      if (bytes) { candidate = { path, extension, contentType: contentType ?? "application/octet-stream", bytes }; break; }
    }
    if (!candidate || createHash("sha256").update(candidate.bytes).digest("hex") !== parsed.data.digest) {
      return { error: "Candidate asset is missing or changed" };
    }
    const { path, bytes } = candidate;
    let { extension, contentType } = candidate;
    let targetPath = path;
    if (base !== undefined && base !== game.current_revision) return { error: "Game was modified concurrently" };
    const draft = await Game.readDraft(user, game.id, workspace);
    if (!draft) return { error: "Game draft is missing" };
    const expectedUpdatedAt = typeof args["base_updated_at"] === "string" ? args["base_updated_at"] : draft.game.draft_updated_at;
    let binding: AnyGameAssetBinding = parsed.data;
    try {
      if (draft.document.schemaVersion === 3 && binding.mediaKind === "image") {
        const { prepareGameImage3D } = await importPack<typeof import("@nodetool-ai/game-renderer/preparation3d")>("game", "@nodetool-ai/game-renderer/preparation3d");
        const prepared = await prepareGameImage3D(bytes, { assetId: binding.assetId, expectedDigest: binding.digest, signal: run.context.signal });
        if (!prepared.ok) { return { error: "Image preparation failed", diagnostics: prepared.diagnostics }; }
        binding = { ...prepared.image.binding, required: binding.required ?? true };
        extension = prepared.image.binding.format === "jpeg" ? "jpg" : prepared.image.binding.format;
        contentType = `image/${prepared.image.binding.format}`;
        targetPath = `${game.source_root}/assets/${binding.digest}.${extension}`;
      } else if (binding.mediaKind === "model") {
        const { prepareGameModelBinding3D } = await importPack<typeof import("@nodetool-ai/game-renderer/preparation3d")>("game", "@nodetool-ai/game-renderer/preparation3d");
        const prepared = await prepareGameModelBinding3D(bytes, { assetId: binding.assetId, expectedDigest: binding.digest, signal: run.context.signal });
        if (!prepared.ok) { return { error: "Model preparation failed", diagnostics: prepared.diagnostics }; }
        const sourceAsset = binding.sourceAssetId ? await Asset.find(user, binding.sourceAssetId) : null;
        if (binding.sourceAssetId && !sourceAsset) { return { error: "Model source asset is not owned" }; }
        const canonical = { ...prepared.binding, required: binding.required };
        if (binding.provenance) { canonical.provenance = binding.provenance; }
        if (binding.importSettings) { canonical.importSettings = binding.importSettings; }
        if (binding.sourceDigest) { canonical.sourceDigest = binding.sourceDigest; }
        if (sourceAsset) { canonical.sourceAssetId = sourceAsset.id; }
        binding = canonical;
      } else if (binding.mediaKind === "collider") {
        binding = colliderBinding3D(bytes, binding);
        await decodePreparedGameCollider3D(bytes, gameAssetBinding3D.options[1].parse(binding));
      }
    } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
    const targetBinding = draft.document.schemaVersion === 3 ? gameAssetBinding3D.safeParse(binding) : legacyAssetBinding.safeParse(binding);
    if (!targetBinding.success) { return { error: "Asset binding does not match the game dimension" }; }
    const storage = run.context.assetStorage;
    if (!storage) return { error: "Asset storage is unavailable" };
    if (candidateWorkspace !== workspace || targetPath !== path) await workspace.write(targetPath, bytes, contentType);
    const installed = await Asset.create({
      user_id: user,
      project_id: game.project_id,
      parent_id: user,
      name: `${slot}.${extension}`,
      content_type: contentType,
      size: bytes.byteLength,
      metadata: { game_source_asset_id: parsed.data.assetId, game_digest: parsed.data.digest }
    });
    if (!(installed instanceof Asset)) return { error: "Failed to create installed asset" };
    const key = assetObjectKey(user, `${installed.id}.${extension}`);
    let uri: string | null = null;
    try {
      uri = await storage.store(key, bytes, contentType);
      let result: unknown;
      try {
        const op = gameDocumentOp.parse({ op: "bind_asset", slot, binding: { ...targetBinding.data, assetId: installed.id } });
        const updated = await Game.updateDraft(user, game.id, expectedUpdatedAt, [op], workspace, { actor: "agent", threadId: run.context.threadId ?? undefined, messageId: run.context.get?.<string>("chat_message_id") ?? undefined });
        result = updated ? { game: summary(updated.game), draft_updated_at: updated.game.draft_updated_at, document: updated.document } : { error: "Game draft was modified concurrently" };
      } catch (error) {
        if (error instanceof GameOpError) result = { error: error.message, op_index: error.opIndex, path: error.path };
        else throw error;
      }
      if (typeof result === "object" && result !== null && "error" in result) {
        await storage.delete(uri);
        await installed.delete();
      }
      return result;
    } catch (error) {
      if (uri) await storage.delete(uri);
      await installed.delete();
      throw error;
    }
  }
};

const playtest: CapabilityExport = {
  spec: gameSpecs[4],
  impl: async (run, args) => {
    const user = userId(run);
    const id = args["game_id"];
    if (!user || typeof id !== "string") return { error: "game_id is required in a user session" };
    const game = await ownedGame(user, id);
    if (!game) return { error: "Game not found" };
    const workspace = await workspaceOf(user, game);
    if (!workspace) return { error: "Game workspace is unavailable" };
    const document = await readSource(workspace, game, args["source"], args["revision"]);
    if (!document) return { error: "Game source not found" };
    if (document.schemaVersion === 3) {
      try { return await playtestGame3D(run, user, document, args); }
      catch (error) { run.context.signal?.throwIfAborted(); return { error: error instanceof Error ? error.message : String(error), code: "game3d_preparation_failed" }; }
    }
    const captures = captureTicks(args["capture_ticks"], []);
    if ("error" in captures) return captures;
    const parsedAssertions = gameAssertions2D.safeParse(args["assertions"] === undefined ? [] : args["assertions"]);
    if (!parsedAssertions.success) {
      return { error: "Invalid 2D assertions", diagnostics: parsedAssertions.error.issues };
    }
    const assertions = parsedAssertions.data;
    const assertionHorizon = assertions.reduce((maximum, assertion) => {
      const tick = "at_tick" in assertion ? assertion.at_tick : "before_tick" in assertion ? assertion.before_tick : undefined;
      return Math.max(maximum, tick ?? 0);
    }, 0);
    const inputs = inputFrames(args["inputs"], Math.max(0, ...captures, assertionHorizon));
    if ("error" in inputs) return inputs;
    const seed = typeof args["seed"] === "number" && Number.isSafeInteger(args["seed"])
      ? args["seed"]
      : 1;
    const session = await createScriptedGameSession(document, seed);
    const events: unknown[] = [];
    const contacts = new Map<string, number>();
    const inspectionTicks = new Set(assertions.flatMap((assertion) =>
      "at_tick" in assertion && assertion.at_tick !== undefined ? [assertion.at_tick] : []));
    let state = session.inspect();
    const inspections = new Map<number, ReturnType<typeof session.inspect>>([[0, state]]);
    const started = Date.now();
    let wallTimeLimited = false;
    let cancelled = false;
    let scriptError: { tick: number; message: string } | null = null;
    // Script saves stay in memory for the playtest, so a run never reads or writes a player's saves.
    const saves = new GamePlayerSaves(createMemoryGameSaveStorage());
    try {
      for (const input of inputs) {
        if (state.tick % 240 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (run.context.signal?.aborted) { cancelled = true; break; }
        if (Date.now() - started > 15_000) { wallTimeLimited = true; break; }
        let result;
        try {
          result = session.step(saves.withLoaded(input));
          if (result.saveRequests) { saves.handle(result.saveRequests, () => session.snapshot()); await saves.idle(); }
        } catch (error) {
          scriptError = { tick: state.tick + 1, message: error instanceof Error ? error.message : String(error) };
          break;
        }
        state = session.inspect();
        if (inspectionTicks.has(result.tick)) inspections.set(result.tick, state);
        for (const event of result.events) {
          if (event.kind === "contact") {
            const pair = [event.entityId, event.otherId].sort().join("|");
            const key = `${pair}:${event.phase ?? "stay"}`;
            contacts.set(key, (contacts.get(key) ?? 0) + 1);
          } else {
            events.push({ tick: result.tick, ...event });
          }
        }
      }
      const assertion_results = assertions.map((assertion) => {
        if ("no_script_errors" in assertion) {
          return { passed: scriptError === null, assertion, observed: scriptError };
        }
        if ("event" in assertion) {
          const observed = events.find((event) => {
            if (typeof event !== "object" || event === null || !("kind" in event)) {
              return false;
            }
            if (event.kind === assertion.event) {
              return true;
            }
            return event.kind === "trigger" && "event" in event && (event.event === assertion.event || assertion.event === "win" && event.event === "victory");
          });
          const tick = typeof observed === "object" && observed !== null && "tick" in observed && typeof observed.tick === "number" ? observed.tick : Infinity;
          return { passed: observed !== undefined && (assertion.before_tick === undefined || tick <= assertion.before_tick), assertion, observed: observed ?? null };
        }
        const observed = assertion.at_tick === undefined ? state : inspections.get(assertion.at_tick);
        const entity = observed?.entities.find((candidate) => candidate.id === assertion.entity_id);
        const passed = !!entity && Math.hypot(entity.x - assertion.near.x, entity.y - assertion.near.y) <= (assertion.near.tolerance ?? 0);
        return { passed, assertion, observed: entity ?? null };
      });
      const images = captures.length && scriptError === null && !cancelled && !wallTimeLimited && state.tick === inputs.length
        ? await captureFrames(run, user, document, captures, inputs, seed, { sheet: true, deadlineAt: started + 15_000 })
        : undefined;
      return {
        game_id: shortResourceId(game.id),
        revision: document.revision,
        ticks: state.tick,
        state,
        events,
        contacts: [...contacts].map(([pair_phase, count]) => ({ pair_phase, count })),
        assertion_results,
        wall_time_limited: wallTimeLimited,
        cancelled,
        route_complete: state.tick === inputs.length,
        wall_time_ms: Date.now() - started,
        script_error: scriptError,
        captures: images
      };
    } finally {
      session.dispose();
    }
  }
};

const capture: CapabilityExport = {
  spec: gameSpecs[7],
  impl: async (run, args) => {
    const user = userId(run);
    const id = args["game_id"];
    if (!user || typeof id !== "string") return { error: "game_id is required in a user session" };
    const game = await ownedGame(user, id);
    if (!game) return { error: "Game not found" };
    const workspace = await workspaceOf(user, game);
    if (!workspace) return { error: "Game workspace is unavailable" };
    const document = await readSource(workspace, game, args["source"], args["revision"]);
    if (!document) return { error: "Game source not found" };
    const ticks = captureTicks(args["ticks"], [0]);
    if ("error" in ticks) return ticks;
    if (document.schemaVersion === 3) {
      const inputs = inputFrames3D(args["inputs"], Math.max(0, ...ticks));
      if ("error" in inputs) { return inputs; }
      const seed = typeof args["seed"] === "number" && Number.isSafeInteger(args["seed"]) ? args["seed"] : 1;
      try { return await captureFrames3D(run, user, document, ticks, inputs, seed, args); }
      catch (error) { run.context.signal?.throwIfAborted(); return { error: error instanceof Error ? error.message : String(error), code: "game3d_capture_failed" }; }
    }
    const inputs = inputFrames(args["inputs"], Math.max(0, ...ticks));
    if ("error" in inputs) return inputs;
    const seed = typeof args["seed"] === "number" && Number.isSafeInteger(args["seed"]) ? args["seed"] : 1;
    const options: { camera?: unknown; scale?: unknown; sheet?: unknown; overlays?: unknown } = {};
    for (const key of ["camera", "scale", "sheet", "overlays"] as const) {
      if (args[key] !== undefined) {
        options[key] = args[key];
      }
    }
    return captureFrames(run, user, document, ticks, inputs, seed, options);
  }
};

const generateAsset: CapabilityExport = {
  spec: gameSpecs[8],
  impl: async (run, args) => {
    const user = userId(run);
    const id = args["game_id"];
    const slot = args["slot"];
    const kind = args["kind"];
    const prompt = args["prompt"];
    const inputFile = args["input_file"];
    if (!user || typeof id !== "string" || typeof slot !== "string" || !slot || !["image", "audio", "music", "sfx", "font", "model", "collider"].includes(String(kind))) {
      return { error: "game_id, slot, and kind are required" };
    }
    if (inputFile !== undefined && (typeof inputFile !== "string" || !inputFile.trim())) { return { error: "input_file must be a nonempty string" }; }
    const game = await ownedGame(user, id);
    if (!game) { return { error: "Game not found" }; }
    const workspace = await workspaceOf(user, game);
    if (!workspace) { return { error: "Game workspace is unavailable" }; }
    const draft = await Game.readDraft(user, game.id, workspace);
    if (!draft) { return { error: "Game draft not found" }; }
    if (kind === "model" || kind === "collider") {
      if (draft.document.schemaVersion !== 3) { return { error: "Model and collider assets require a 3D game" }; }
      try { return await stageModelGameAsset3D(run, game, workspace, draft.document, args); }
      catch (error) { run.context.signal?.throwIfAborted(); return { error: error instanceof Error ? error.message : String(error) }; }
    }
    if (draft.document.schemaVersion === 3 && kind === "image" && args["preparation"] !== undefined) {
      const preparation = z.record(z.string(), z.unknown()).safeParse(args["preparation"]);
      if (!preparation.success || Object.keys(preparation.data).length > 0) {
        return { error: "3D images do not support sprite preparation. Set UV tiling and offset on the material's texture slots." };
      }
    }
    const reference = typeof args["reference_slot"] === "string" ? draft.document.assets[args["reference_slot"]] : undefined;
    if (args["reference_slot"] !== undefined && !reference) { return { error: "reference_slot is not bound" }; }
    if (reference && kind !== "image") { return { error: "reference_slot requires kind image" }; }
    const { imagePreparationSettings, prepareGameImage, imagePreparationMetadata, gameFontFormat } = await importPack<typeof import("@nodetool-ai/game-nodes")>("game", "@nodetool-ai/game-nodes");
    const settings = kind === "image" ? imagePreparationSettings.safeParse(args["preparation"] ?? {}) : null;
    if (settings && !settings.success) { return { error: "Invalid image preparation", issues: settings.error.issues }; }
    if (kind !== "image" && args["preparation"] !== undefined) { return { error: "preparation requires kind image" }; }
    const { readGameAssetInput, generateGameSoundEffect, gameGenerationResult, gameModelResult } = await import("./game-asset-source.js");
    let provider = args["provider"];
    let model = args["model"];
    let generated: { error?: string; asset_uri?: string; path?: string; generation_id?: string; mime_type?: string; background?: boolean } = {};
    let sourceBytes: Uint8Array | null;
    const makeLut = settings?.success && settings.data.lut !== undefined;
    if (makeLut && (inputFile !== undefined || reference || args["generation_id"] !== undefined)) {
      return { error: "LUT preparation creates a color cube directly and cannot use input_file, reference_slot or generation_id" };
    }
    if (makeLut) {
      sourceBytes = new Uint8Array();
    } else if (typeof inputFile === "string") {
      if (args["generation_id"] !== undefined) { return { error: "input_file and generation_id cannot be combined" }; }
      try {
        sourceBytes = await readGameAssetInput(run, workspace, inputFile);
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
      if (!sourceBytes) { return { error: "input_file is unavailable in this user's assets or workspace" }; }
    } else if (kind === "font") {
      return { error: "Font assets require input_file naming an owned TTF or OTF asset or workspace file" };
    } else if (kind === "sfx") {
      const sound = await generateGameSoundEffect(run, args);
      if ("error" in sound) { return sound; }
      sourceBytes = sound.bytes;
      generated.mime_type = sound.mime_type;
    } else {
      if (typeof prompt !== "string" || !prompt.trim()) { return { error: "prompt is required for generation" }; }
      const capability = kind === "image" ? reference ? "image_to_image" : "text_to_image" : kind === "music" ? "text_to_music" : "text_to_speech";
      const resumedId = args["generation_id"];
      if (typeof resumedId === "string") {
        const row = await Prediction.findForUser(user, resumedId);
        if (!row || row.capability !== capability) { return { error: "Generation not found for this game asset kind" }; }
        const { generationRecord } = await import("./generations.js");
        const record = generationRecord(row);
        if (record.status !== "completed") { return { generation_id: resumedId, status: record.status, error: record.generation_error ?? undefined }; }
        const assetId = record.asset_ids[0];
        if (!assetId) { return { error: "Generation completed without an asset", generation_id: resumedId }; }
        const asset = await Asset.find(user, assetId);
        if (!asset) { return { error: "Generated asset is unavailable", generation_id: resumedId }; }
        generated = { asset_uri: `asset://${assetId}`, generation_id: resumedId, mime_type: asset.content_type };
        provider = row.provider;
        model = row.model;
      } else {
        if (typeof provider !== "string" || typeof model !== "string") {
          const { findModel } = await import("./models.js");
          const found = gameModelResult.safeParse(await findModel.impl(run, { capability }));
          provider = found.success ? found.data.ref?.provider : undefined;
          model = found.success ? found.data.ref?.id : undefined;
        }
        if (typeof provider !== "string" || typeof model !== "string") { return { error: `No ${capability} model is available; pass provider and model` }; }
        const media = await import("./media.js");
        const generator = kind === "music" ? media.generateMusic : kind === "audio" ? media.generateSpeech : reference ? media.editImage : media.generateImage;
        const generationArgs: Record<string, unknown> = { provider, model, prompt };
        if (kind === "audio") { generationArgs["text"] = prompt; }
        if (args["background"] === true) { generationArgs["background"] = true; }
        if (reference) {
          const referenceAsset = await Asset.find(user, reference.assetId);
          const suffix = referenceAsset && MEDIA_EXTENSIONS[referenceAsset.content_type];
          if (!suffix) { return { error: "Reference asset is unavailable" }; }
          generationArgs["input_file"] = `asset://${reference.assetId}.${suffix}`;
        }
        const result = gameGenerationResult.safeParse(await generator.impl(run, generationArgs));
        if (!result.success) { return { error: "Generation returned an invalid asset result" }; }
        generated = result.data;
      }
      if (generated.error) { return generated; }
      if (generated.background) { return { ...generated, next: "Call await_generation, then call generate_game_asset again with generation_id and the same game_id, slot, kind, prompt, and preparation." }; }
      const handle = generated.asset_uri ?? generated.path;
      if (!handle) { return { error: "Generation returned no readable asset", generation_id: generated.generation_id }; }
      sourceBytes = handle.startsWith("asset://") ? (await run.context.resolveAssetBytes(handle)).bytes : await run.context.workspace?.read(handle) ?? null;
      if (!sourceBytes) { return { error: "Generated asset bytes are unavailable", generation_id: generated.generation_id }; }
    }
    if (sourceBytes.byteLength > MAX_BUILD_ASSET_BYTES) { return { error: "Game asset exceeds the supported asset size" }; }
    if (draft.document.schemaVersion === 3 && kind === "image") {
      const { prepareGameImage3D } = await importPack<typeof import("@nodetool-ai/game-renderer/preparation3d")>("game", "@nodetool-ai/game-renderer/preparation3d");
      const digest = createHash("sha256").update(sourceBytes).digest("hex");
      const prepared = await prepareGameImage3D(sourceBytes, { assetId: `generated:${digest}`, expectedDigest: digest, signal: run.context.signal });
      if (!prepared.ok) { return { error: "Image preparation failed", diagnostics: prepared.diagnostics }; }
      const binding = prepared.image.binding;
      const extension = binding.format === "jpeg" ? "jpg" : binding.format;
      await workspace.write(`${game.source_root}/assets/${binding.digest}.${extension}`, prepared.image.bytes, `image/${binding.format}`);
      return { game_id: shortResourceId(game.id), slot, binding, candidate_workspace_id: game.workspace_id,
        draft_updated_at: draft.game.draft_updated_at, installed: false,
        next: "Call install_native_game_asset with this binding to install the verified candidate." };
    }
    let bytes = sourceBytes;
    let width = 1;
    let height = 1;
    const previous = draft.document.assets[slot];
    const binding: Record<string, unknown> = {
      width, height, pivot: previous && "pivot" in previous ? previous.pivot : { x: 0.5, y: 0.5 }, sampling: previous && "sampling" in previous ? previous.sampling : "nearest"
    };
    let frames: readonly { readonly x: number; readonly y: number; readonly width: number; readonly height: number }[] | undefined;
    let tiles: readonly { readonly mask: number; readonly frame: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } }[] | undefined;
    let lutSize: number | undefined;
    let extension: string;
    let contentType: string;
    if (kind === "image" && settings?.success) {
      let prepared;
      try {
        prepared = await prepareGameImage(bytes, settings.data);
      } catch (error) {
        return { error: `Image preparation failed: ${error instanceof Error ? error.message : String(error)}` };
      }
      bytes = prepared.bytes;
      width = prepared.width;
      height = prepared.height;
      extension = "png";
      contentType = "image/png";
      binding.mediaKind = "image";
      binding.pivot = settings.data.pivot;
      binding.sampling = settings.data.sampling;
      frames = prepared.frames;
      tiles = prepared.tiles;
      lutSize = prepared.lutSize;
      if (frames?.[0]) { binding.frame = frames[0]; }
      if (prepared.baseline !== undefined && frames?.[0]) { binding.pivot = { x: 0.5, y: (prepared.baseline + 1) / frames[0].height }; }
      if (draft.document.schemaVersion !== 1) {
        binding.preparation = imagePreparationMetadata(settings.data);
        binding.originalDimensions = { width: prepared.originalWidth, height: prepared.originalHeight };
        if (prepared.trim) { binding.trim = prepared.trim; }
        if (reference) { binding.referenceAssetId = reference.assetId; }
      }
    } else if (kind === "font") {
      const format = gameFontFormat(bytes);
      if (!format) { return { error: "input_file must contain a valid TrueType or OpenType font" }; }
      extension = format;
      contentType = `font/${format}`;
      binding.mediaKind = "font";
      binding.fontFormat = format;
    } else {
      const { sniffAudioMimeOrNull } = await import("@nodetool-ai/runtime");
      const mime = generated.mime_type ?? sniffAudioMimeOrNull(bytes);
      extension = mime === "audio/wav" || mime === "audio/x-wav" ? "wav" : mime === "audio/ogg" ? "ogg"
        : mime === "audio/mpeg" || mime === "audio/mp3" ? "mp3" : "";
      if (!extension) { return { error: "Audio assets must be encoded WAV, Ogg or MP3" }; }
      contentType = extension === "wav" ? "audio/wav" : extension === "ogg" ? "audio/ogg" : "audio/mpeg";
      binding.mediaKind = "audio";
    }
    const digest = createHash("sha256").update(bytes).digest("hex");
    await workspace.write(`${game.source_root}/assets/${digest}.${extension}`, bytes, contentType);
    binding.assetId = `generated:${digest}`;
    binding.digest = digest;
    binding.width = width;
    binding.height = height;
    if (draft.document.schemaVersion !== 1 && draft.document.schemaVersion !== 3) { binding.provenance = typeof inputFile === "string" ? `import:${inputFile}`
      : makeLut ? "generated:color-cube" : kind === "sfx" ? `node:${args["node_type"]}` : `${provider}:${model}:${generated.generation_id ?? ""}`; }
    if (draft.document.schemaVersion === 3) {
      delete binding.width; delete binding.height; delete binding.pivot; delete binding.sampling;
      const parsedBinding = gameAssetBinding3D.safeParse(binding);
      if (!parsedBinding.success) { return { error: "Invalid 3D asset binding", diagnostics: parsedBinding.error.issues }; }
      return { game_id: shortResourceId(game.id), slot, binding: parsedBinding.data, candidate_workspace_id: game.workspace_id,
        draft_updated_at: draft.game.draft_updated_at, installed: false, next: "Call install_native_game_asset with this binding to install the candidate." };
    }
    if (args["install"] === false) {
      const parsedBinding = legacyAssetBinding.safeParse(binding);
      if (!parsedBinding.success) { return { error: "Invalid asset binding", diagnostics: parsedBinding.error.issues }; }
      const staged: Record<string, unknown> = { game_id: shortResourceId(game.id), slot, binding: parsedBinding.data, candidate_workspace_id: game.workspace_id,
        draft_updated_at: draft.game.draft_updated_at, installed: false, generation_id: generated.generation_id,
        next: "Call install_native_game_asset with this binding to install the candidate." };
      if (frames) { staged.frames = frames; }
      if (tiles) { staged.tiles = tiles; }
      if (lutSize) { staged.lut_size = lutSize; }
      return staged;
    }
    const installed = await install.impl(run, { game_id: game.id, slot, binding, base_updated_at: draft.game.draft_updated_at });
    if (typeof installed !== "object" || installed === null) { return { generation_id: generated.generation_id, result: installed }; }
    const extras: Record<string, unknown> = {};
    if (!("error" in installed) && "document" in installed) {
      const parsedDocument = gameDocument.safeParse(installed.document);
      const asset = parsedDocument.success ? parsedDocument.data.assets[slot] : undefined;
      if (asset && (frames || tiles)) {
        extras.bindings = Object.fromEntries(frames ? frames.map((frame, index) => [`${slot}.frame.${index}`, { ...asset, frame }])
          : (tiles ?? []).map((tile) => [`${slot}.tile.${tile.mask}`, { ...asset, frame: tile.frame }]));
        extras.next = "Bind the returned atlas frame bindings with one edit_native_game ops array or registerAssets in the game builder.";
      }
    }
    if (frames) { extras.frames = frames; }
    if (tiles) { extras.tiles = tiles; }
    if (lutSize) { extras.lut_size = lutSize; }
    return { generation_id: generated.generation_id, ...installed, ...extras };
  }
};

export type NativeGameBuildTarget = "web" | "tauri" | "expo";

export interface NativeGameBuildRequest {
  readonly userId: string;
  readonly gameId: string;
  readonly revision?: string;
  readonly target?: NativeGameBuildTarget;
  readonly storage: StorageAdapter | null | undefined;
  readonly signal?: AbortSignal;
}

export type NativeGameBuildResult =
  | { readonly error: string }
  | { readonly game_id: string; readonly revision: string; readonly target: NativeGameBuildTarget; readonly build_path: string;
    readonly entry_path: string; readonly cached: boolean; readonly workspace: RunWorkspace;
    /** The desktop app's name, identifier and binary name for a `tauri` build, the mobile app's for an `expo` build, else null. */
    readonly app: TauriAppMetadata | ExpoAppMetadata | null };

const BUILD_CONTENT_TYPES: Readonly<Record<string, string>> = {
  js: "text/javascript", css: "text/css", json: "application/json", html: "text/html", png: "image/png", jpg: "image/jpeg",
  webp: "image/webp", wav: "audio/wav", ogg: "audio/ogg", mp3: "audio/mpeg", ttf: "font/ttf", otf: "font/otf",
  glb: "model/gltf-binary", wasm: "application/wasm", md: "text/markdown", toml: "text/plain", rs: "text/plain",
  ico: "image/vnd.microsoft.icon", icns: "image/icns"
};

/** The file whose presence marks a finished build of each target. It is written last. */
const BUILD_ENTRY_FILES: Readonly<Record<NativeGameBuildTarget, string>> = {
  web: "index.html", tauri: "src-tauri/tauri.conf.json", expo: "app.json"
};

/**
 * Builds an owned, published game revision into its project workspace: a static web player under
 * `game-builds/<game-id>/<revision>-<target>-<runtime-fingerprint>`.
 * The capability and the editor's export download share this path.
 */
export async function buildOwnedNativeGame(request: NativeGameBuildRequest): Promise<NativeGameBuildResult> {
  const user = request.userId;
  const target = request.target ?? "web";
  const game = await ownedGame(user, request.gameId);
  if (!game) return { error: "Game not found" };
  const workspace = await workspaceOf(user, game);
  if (!workspace) return { error: "Game workspace is unavailable" };
  const revision = request.revision ?? game.current_revision;
  const document = await readDocument(workspace, game, revision);
  if (!document) return { error: "Game revision not found" };
  if (Object.keys(document.assets).length > MAX_BUILD_ASSETS) {
    return { error: `A standalone build supports at most ${MAX_BUILD_ASSETS} assets` };
  }
  const expectedDigests = new Map<string, Set<string>>();
  for (const binding of Object.values(document.assets)) {
    if (binding.assetId.startsWith("builtin:")) continue;
    const digests = expectedDigests.get(binding.assetId) ?? new Set<string>();
    digests.add(binding.digest);
    expectedDigests.set(binding.assetId, digests);
  }
  if ([...expectedDigests.values()].some((digests) => digests.size !== 1)) {
    return { error: "One source asset has conflicting digests in this revision" };
  }
  let tauriApp: { name: string } | undefined;
  let expoApp: { name: string } | undefined;
  let metadata: TauriAppMetadata | ExpoAppMetadata | undefined;
  let fingerprint: string;
  try {
    request.signal?.throwIfAborted();
    if (target === "tauri") {
      tauriApp = { name: game.name };
      const renderer = await importPack<typeof import("@nodetool-ai/game-renderer/build-tauri")>("game", "@nodetool-ai/game-renderer/build-tauri");
      metadata = renderer.tauriAppMetadata(document, tauriApp);
      fingerprint = await renderer.tauriGameRuntimeFingerprint(document, tauriApp);
    } else if (target === "expo") {
      expoApp = { name: game.name };
      const renderer = await importPack<typeof import("@nodetool-ai/game-renderer/build-expo")>("game", "@nodetool-ai/game-renderer/build-expo");
      metadata = renderer.expoAppMetadata(document, expoApp);
      fingerprint = await renderer.expoGameRuntimeFingerprint(document, expoApp);
    } else if (document.schemaVersion === 3) {
      const renderer = await importPack<typeof import("@nodetool-ai/game-renderer/build3d")>("game", "@nodetool-ai/game-renderer/build3d");
      fingerprint = await renderer.standaloneGame3DRuntimeFingerprint();
    } else {
      const renderer = await importPack<typeof import("@nodetool-ai/game-renderer/build")>("game", "@nodetool-ai/game-renderer/build");
      fingerprint = await renderer.standaloneGameRuntimeFingerprint();
    }
    request.signal?.throwIfAborted();
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  const buildPath = `game-builds/${game.id}/${revision}-${target}-${fingerprint}`;
  const entryFile = BUILD_ENTRY_FILES[target];
  const entryPath = `${buildPath}/${entryFile}`;
  const done = { game_id: game.id, revision, target, build_path: buildPath, entry_path: entryPath, workspace, app: metadata ?? null };
  try {
    const cached = await verifiedGameBuildCache(workspace, buildPath, fingerprint, entryFile, { files: MAX_BUILD_FILES, bytes: MAX_BUILD_BYTES }, request.signal);
    request.signal?.throwIfAborted();
    if (cached) {
      return { ...done, cached: true };
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  const storage = request.storage;
  const cache = new Map<string, { bytes: Uint8Array; mimeType: string }>();
  let totalAssetBytes = 0;
  const resolveAsset = async (assetId: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> => {
    const cached = cache.get(assetId);
    if (cached) return cached;
    if (!/^[a-f0-9]{32}$/.test(assetId)) return null;
    const asset = await Asset.find(user, assetId);
    if (!asset || !storage) return null;
    const extension = MEDIA_EXTENSIONS[asset.content_type];
    if (!extension || (asset.size !== null && asset.size > MAX_BUILD_ASSET_BYTES)) return null;
    const keys = assetKeyCandidates(user, `${asset.id}.${extension}`);
    let bytes: Uint8Array | null = null;
    for (const key of keys) {
      bytes = await storage.retrieve(storage.uriForKey(key));
      if (bytes) break;
    }
    if (!bytes || bytes.byteLength > MAX_BUILD_ASSET_BYTES) return null;
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (!expectedDigests.get(assetId)?.has(digest)) {
      throw new Error(`Asset digest changed for ${assetId}`);
    }
    totalAssetBytes += bytes.byteLength;
    if (totalAssetBytes > MAX_BUILD_BYTES) {
      throw new Error(`A standalone build supports at most ${MAX_BUILD_BYTES} asset bytes`);
    }
    const resolved = { bytes, mimeType: asset.content_type };
    cache.set(assetId, resolved);
    return resolved;
  };
  const scratch = await workspace.scratchDir();
  const staging = await mkdtemp(join(scratch, ".native-game-build-"));
  try {
    const output = join(staging, "player");
    if (tauriApp) {
      const { buildTauriGameProject } = await importPack<typeof import("@nodetool-ai/game-renderer/build-tauri")>("game", "@nodetool-ai/game-renderer/build-tauri");
      await buildTauriGameProject({ document, outputDir: output, resolveAsset, app: tauriApp, signal: request.signal });
    } else if (expoApp) {
      const { buildExpoGameProject } = await importPack<typeof import("@nodetool-ai/game-renderer/build-expo")>("game", "@nodetool-ai/game-renderer/build-expo");
      await buildExpoGameProject({ document, outputDir: output, resolveAsset, app: expoApp, signal: request.signal });
    } else if (document.schemaVersion === 3) {
      const { buildStandaloneGame3D } = await importPack<typeof import("@nodetool-ai/game-renderer/build3d")>("game", "@nodetool-ai/game-renderer/build3d");
      await buildStandaloneGame3D({ document, outputDir: output, resolveAsset, signal: request.signal });
    } else {
      const { buildStandaloneGame } = await importPack<typeof import("@nodetool-ai/game-renderer/build")>("game", "@nodetool-ai/game-renderer/build");
      await buildStandaloneGame({ document, outputDir: output, resolveAsset, signal: request.signal });
    }
    const files: Array<{ path: string; bytes: Uint8Array }> = [];
    const pending = [""];
    let totalBytes = 0;
    while (pending.length > 0) {
      const directory = pending.pop() ?? "";
      for (const entry of await readdir(join(output, directory), { withFileTypes: true })) {
        const path = directory ? `${directory}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          pending.push(path);
        } else if (entry.isFile()) {
          const bytes = await readFile(join(output, path));
          totalBytes += bytes.byteLength;
          if (files.length >= MAX_BUILD_FILES || totalBytes > MAX_BUILD_BYTES) {
            throw new Error("Standalone build exceeds file or byte limits");
          }
          files.push({ path, bytes });
        }
      }
    }
    const entry = files.find((file) => file.path === entryFile);
    if (!entry) throw new Error("Standalone build entry is missing");
    const integrity = gameBuildIntegrityManifest(buildPath, fingerprint, entryFile, files);
    if (files.length + 1 > MAX_BUILD_FILES || totalBytes + Buffer.byteLength(integrity) > MAX_BUILD_BYTES) {
      throw new Error("Standalone build exceeds file or byte limits");
    }
    const contentType = (path: string): string => BUILD_CONTENT_TYPES[path.slice(path.lastIndexOf(".") + 1)] ?? "application/octet-stream";
    // Publish the integrity manifest only after all of its files have been written successfully.
    for (const file of files.filter((item) => item !== entry)) {
      await workspace.write(`${buildPath}/${file.path}`, file.bytes, contentType(file.path));
    }
    await workspace.write(entryPath, entry.bytes, contentType(entry.path));
    await workspace.write(`${buildPath}/${GAME_BUILD_INTEGRITY_FILE}`, integrity, "application/json");
    return { ...done, cached: false };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export interface NativeGameBuildFileRequest {
  readonly userId: string;
  readonly gameId: string;
  /** A `build_path` that `buildOwnedNativeGame` returned for this game. */
  readonly buildPath: string;
  /** A path relative to the build, as its integrity manifest lists it. */
  readonly path: string;
  readonly signal?: AbortSignal;
}

/**
 * One file of an owned game's finished web build. It answers null unless the caller still owns the game, the build
 * belongs to it, the integrity manifest lists the path, and the stored bytes match the manifest's digest. A path the
 * manifest does not list is never read, so no request reaches another file in the workspace.
 */
export async function readOwnedNativeGameBuildFile(request: NativeGameBuildFileRequest): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const game = await ownedGame(request.userId, request.gameId);
  if (!game || !request.buildPath.startsWith(`game-builds/${game.id}/`)) return null;
  const workspace = await workspaceOf(request.userId, game);
  if (!workspace) return null;
  const manifest = await readGameBuildManifest(workspace, request.buildPath, request.signal);
  const file = manifest?.files.find((entry) => entry.path === request.path);
  if (!file) return null;
  const bytes = await workspace.read(`${request.buildPath}/${file.path}`);
  if (!bytes || bytes.byteLength !== file.byteLength || createHash("sha256").update(bytes).digest("hex") !== file.digest) return null;
  return { bytes, contentType: BUILD_CONTENT_TYPES[file.path.slice(file.path.lastIndexOf(".") + 1)] ?? "application/octet-stream" };
}

const buildGame: CapabilityExport = {
  spec: gameSpecs[5],
  impl: async (run, args) => {
    const user = userId(run);
    const id = args["game_id"];
    if (!user || typeof id !== "string") return { error: "game_id is required in a user session" };
    const target = args["target"] ?? "web";
    if (target !== "web" && target !== "tauri" && target !== "expo") return { error: "target must be web, tauri or expo" };
    const revision = args["revision"];
    const result = await buildOwnedNativeGame({ userId: user, gameId: id, revision: typeof revision === "string" ? revision : undefined,
      target, storage: run.context.assetStorage, signal: run.context.signal });
    if ("error" in result) return { error: result.error };
    const report = { game_id: result.game_id, revision: result.revision, target: result.target, build_path: result.build_path,
      entry_path: result.entry_path, cached: result.cached };
    if (target === "tauri") {
      return { ...report, next: "The project builds desktop installers with `npm install && npm run build` in a checkout that has Rust and the Tauri prerequisites." };
    }
    if (target === "expo") {
      return { ...report, next: "Run `npm install && npx expo start` in the project to play it in Expo Go, or `eas build` to make store apps." };
    }
    return report;
  }
};

const listExamples: CapabilityExport = {
  spec: gameSpecs[9],
  impl: async (_run, args) => {
    const query = args["query"];
    const limit = args["limit"] ?? 20;
    if (query !== undefined && typeof query !== "string") return { error: "query must be a string" };
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return { error: "limit must be between 1 and 100" };
    const needle = typeof query === "string" ? query.toLowerCase().trim() : "";
    return { examples: listExampleGames({}).filter((example) => !needle || `${example.slug} ${example.name} ${example.description}`.toLowerCase().includes(needle)).slice(0, limit) };
  }
};

const getExample: CapabilityExport = {
  spec: gameSpecs[10],
  impl: async (_run, args) => {
    const slug = args["slug"];
    if (typeof slug !== "string") return { error: "slug is required" };
    const bundle = getExampleGameBundle({}, slug);
    if (!bundle) return { error: "Example game not found" };
    const { document, ...metadata } = bundle;
    const view = args["view"] ?? "outline";
    if (view === "full") return { slug, ...metadata, document };
    if (view === "entity") {
      const entityId = args["entity_id"];
      if (typeof entityId !== "string") return { error: "entity_id is required for entity view" };
      const matches = document.scenes.flatMap((scene) => scene.entities.filter((entity) => entity.id === entityId).map((entity) => ({ scene_id: scene.id, entity })));
      return matches.length ? { slug, ...metadata, matches } : { error: "Entity not found" };
    }
    return view === "outline" ? { slug, ...metadata, outline: outline(document) } : { error: "Unknown example game view" };
  }
};

const installExample: CapabilityExport = {
  spec: gameSpecs[11],
  impl: async (run, args) => {
    const user = userId(run);
    const projectId = args["project_id"];
    const slug = args["slug"];
    const name = args["name"];
    if (!user || typeof projectId !== "string" || typeof slug !== "string") return { error: "project_id and slug are required in a user session" };
    if (name !== undefined && (typeof name !== "string" || !name.trim())) return { error: "name must be a nonempty string" };
    if (!(await Project.findOwned(user, projectId))) return { error: "Project not found" };
    const storage = run.context.assetStorage;
    if (!storage) return { error: "Asset storage is unavailable" };
    if (!getExampleGameBundle({}, slug)) return { error: "Example game not found" };
    const installed = await installExampleGameAssets(user, projectId, {}, slug, storage);
    let created: Awaited<ReturnType<typeof createNativeGame>>;
    try {
      created = await createNativeGame(user, projectId, typeof name === "string" ? name.trim() : installed.bundle.name, installed.document, installed.document.schemaVersion === 3 ? "3d" : "2d");
    } catch (error) {
      await installed.rollback(error);
      throw error;
    }
    if ("error" in created) {
      await installed.rollback(new Error(created.error));
      return created;
    }
    return { game: summary(created.game), document: created.document };
  }
};

const autoplay: CapabilityExport = {
  spec: gameSpecs[12],
  impl: async (run, args) => {
    const user = userId(run);
    const id = args["game_id"];
    if (!user || typeof id !== "string") return { error: "game_id is required in a user session" };
    const game = await ownedGame(user, id);
    if (!game) return { error: "Game not found" };
    const workspace = await workspaceOf(user, game);
    if (!workspace) return { error: "Game workspace is unavailable" };
    const document = await readSource(workspace, game, args["source"], args["revision"]);
    if (!document) return { error: "Game source not found" };
    if (document.schemaVersion === 3) { return { status: "unsupported", dimension: "3d", code: "autoplay_3d_unsupported", message: "Use playtest_native_game with a recorded 3D route" }; }
    const targetPrefix = args["target_prefix"];
    const playerId = args["player_id"];
    const win = args["win"];
    const maxTicks = args["max_ticks"];
    const seed = args["seed"];
    if (targetPrefix !== undefined && (typeof targetPrefix !== "string" || !targetPrefix.trim())) return { error: "target_prefix must be a nonempty string" };
    if (playerId !== undefined && typeof playerId !== "string") return { error: "player_id must be a string" };
    if (win !== undefined && typeof win !== "boolean") return { error: "win must be a boolean" };
    if (targetPrefix !== undefined && win === true) return { error: "Choose target_prefix or win, not both" };
    if (maxTicks !== undefined && (typeof maxTicks !== "number" || !Number.isSafeInteger(maxTicks) || maxTicks < 1 || maxTicks > MAX_PLAYTEST_TICKS)) return { error: `max_ticks must be between 1 and ${MAX_PLAYTEST_TICKS}` };
    if (seed !== undefined && (typeof seed !== "number" || !Number.isSafeInteger(seed))) return { error: "seed must be an integer" };
    const options: { -readonly [Key in keyof GameAutoplayOptions]: GameAutoplayOptions[Key] } = { signal: run.context.signal };
    if (typeof targetPrefix === "string") options.targetPrefix = targetPrefix;
    else options.win = true;
    if (typeof playerId === "string") options.playerId = playerId;
    if (typeof seed === "number") options.seed = seed;
    if (typeof maxTicks === "number") options.maxTicks = maxTicks;
    const result = await autoplayNativeGame(document, options);
    const { winTick, reachedTargets, levelStats, snapshot, ...route } = result;
    return { game_id: shortResourceId(game.id), revision: document.revision, ...route, win_tick: winTick, reached_targets: reachedTargets, level_stats: levelStats, state: snapshot };
  }
};

function withDraftRecovery(capability: CapabilityExport): CapabilityExport {
  return { ...capability, impl: async (run, args) => {
    try {
      return await capability.impl(run, args);
    } catch (error) {
      if (error instanceof MissingGameDraftSourceError) {
        return { error: error.message, code: "game_draft_source_unavailable" };
      }
      throw error;
    }
  } };
}

const MAX_LISTED_GAMES = 200;

const list: CapabilityExport = {
  spec: gameSpecs[13],
  impl: async (run, args) => {
    const user = userId(run);
    if (!user) return { error: "No user is bound to this session." };
    const rawLimit = Math.floor(Number(args["limit"] ?? 50));
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, MAX_LISTED_GAMES) : 50;
    const projectId = args["project_id"];
    let games: Game[];
    if (projectId !== undefined) {
      if (typeof projectId !== "string" || !projectId.trim()) return { error: "project_id must be a project id (use list_projects to find one)." };
      if (!(await Project.findOwned(user, projectId.trim()))) return { error: "Project not found" };
      games = await Game.listByProject(user, projectId.trim());
    } else {
      // The router's listAll applies the same rule: a game counts only while
      // the caller still owns the project it sits in.
      const owned = new Map<string, boolean>();
      games = [];
      for (const game of await Game.listByUser(user)) {
        let projectOwned = owned.get(game.project_id);
        if (projectOwned === undefined) {
          projectOwned = (await Project.findOwned(user, game.project_id)) !== null;
          owned.set(game.project_id, projectOwned);
        }
        if (projectOwned) games.push(game);
      }
    }
    const newest = [...games].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return {
      games: newest.slice(0, limit).map((game) => ({
        ...summary(game),
        project_id: game.project_id,
        draft_updated_at: game.draft_updated_at,
        updated_at: game.updated_at
      })),
      truncated: newest.length > limit
    };
  }
};

export const module: CapabilityModule = {
  module: "game",
  exports: [create, get, save, install, playtest, buildGame, edit, capture, generateAsset, listExamples, getExample, installExample, autoplay, list,
    { spec: previewGameAuthoringSpec, impl: previewGameAuthoring },
    { spec: applyGameAuthoringSpec, impl: applyGameAuthoring },
    { spec: browseGameAssetsSpec, impl: browseGameAssets }].map(withDraftRecovery)
};
