import { createScriptedGameSession, GamePlayerSaves, validateGame } from "@nodetool-ai/game-runtime";
import { gameInputFrame, gameSnapshot, type GameDocument, type GameInputFrame, type GameSnapshot, type GameRenderFrame } from "@nodetool-ai/protocol";
import { createGameRenderer, loadBrowserGameFonts } from "./browser.js";
import { GameAudioPlayer, gameAudioSpatialView2D } from "./audio.js";
import { mountTouchControls, touchLayout, type GameTouchControls } from "./touch-controls.js";
import { browserGamepads, GameInput } from "./input-bindings.js";
import { attachGameMouseInput } from "./mouse-input.js";
import { attachGameUiPointer, claimGameUiPointer, browserGameUiInsets, browserGameUiMeasure, GameUiController } from "./ui/controller.js";
import { gameUiViewport2D } from "./ui/hud2d.js";
import { resolveGameInputBindings } from "@nodetool-ai/protocol";
import { GameFrameBudgetMonitor, gameAudioVoiceCount } from "./frame-budget.js";
import { GameParticles2D } from "./particles/render2d.js";
import { createIndexedDbGameSaveStorage, loadQuickSave } from "./save-storage.js";
import { VerifiedStandaloneAssets } from "./standalone-assets.js";
import type { GamePlayerRenderedFrame } from "./standalone-frame.js";

declare global {
  interface Window {
    nativeGamePlayer: {
      readonly pause: () => void;
      readonly reset: () => Promise<GamePlayerRenderedFrame>;
      readonly step: (input: GameInputFrame) => Promise<GamePlayerRenderedFrame>;
      readonly snapshot: () => GameSnapshot;
      /** Progress and settings saves of this game in IndexedDB. */
      readonly saves: Pick<GamePlayerSaves, "save" | "load" | "remove" | "slots">;
    };
  }
}

const PLAYER_VERSIONS: readonly string[] = ["1", "3"];
/** A browser can stall a script past its time budget, so the player skips that call instead of stopping the game. */
const PLAYER_SESSION_OPTIONS = { scriptOverrun: "skip" } as const;

function element(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`Missing player element: ${id}`);
  }
  return found;
}

function showStatus(message: string): void {
  const status = element("status");
  status.textContent = message;
  // Touch layouts overlay the status on the game, so it fades out after each message.
  status.classList.remove("flash");
  void status.offsetWidth;
  status.classList.add("flash");
}

let touchMode = false;
function pauseLabel(paused: boolean): string {
  return touchMode ? (paused ? "\u25B6" : "\u275A\u275A") : (paused ? "Resume" : "Pause");
}

async function start(): Promise<void> {
  const response = await fetch("./game.json");
  if (!response.ok) {
    throw new Error(`Game document failed to load (${response.status})`);
  }
  const validation = validateGame(await response.json());
  if (!validation.valid || !validation.document) {
    throw new Error(`Game document is invalid: ${validation.errors.join("; ")}`);
  }
  const game = validation.document;
  if (!PLAYER_VERSIONS.includes(game.engineVersion)) {
    throw new Error(`This player supports engine versions ${PLAYER_VERSIONS.join(" and ")}`);
  }
  const verifiedAssets = new VerifiedStandaloneAssets(game.assets,
    Object.fromEntries(Object.entries(game.assets).map(([id, binding]) => [id, binding.assetId])));
  try { await startPlayer(game, verifiedAssets); }
  catch (error: unknown) { verifiedAssets.dispose(); throw error; }
}

async function startPlayer(game: GameDocument, verifiedAssets: VerifiedStandaloneAssets): Promise<void> {
  const playbackControls = ["pause", "step", "reset", "save", "load"].map(element);
  for (const control of playbackControls) { control.setAttribute("disabled", ""); }
  const fonts = await loadBrowserGameFonts(game, async (assetId) => {
    const logicalId = Object.keys(game.assets).find((id) => game.assets[id]?.assetId === assetId);
    return logicalId === undefined ? null : verifiedAssets.url(logicalId);
  });
  const canvas = element("game");
  if (!(canvas instanceof HTMLCanvasElement)) {
    throw new Error("Game viewport is not a canvas");
  }
  const audio = new GameAudioPlayer({
    assets: game.assets,
    scenes: game.scenes,
    tickRate: game.tickRate,
    resolveAsset: (binding) => verifiedAssets.bindingUrl(binding),
    status: showStatus,
    mixer: game.audio?.mixer
  });
  audio.preload();
  const budget = new GameFrameBudgetMonitor();
  const particles = new GameParticles2D(game.tickRate);
  function unlockAudio(): void { void audio.unlock(); }
  const renderer = await createGameRenderer({
    canvas,
    assets: async (logicalId) => {
      const bytes = await verifiedAssets.bytes(logicalId);
      return bytes ? createImageBitmap(new Blob([bytes]), { premultiplyAlpha: "none" }) : null;
    },
  });
  const effects = game.renderEffects ?? [];
  let effectNotice = "";
  if (effects.length > 0) {
    if (renderer.capabilities.gpuEffects) {
      renderer.setEffects(effects, game.hudEffectOrder);
    } else if (effects.some((effect) => effect.required)) {
      throw new Error("This game requires WebGPU effects, which are unavailable on this device");
    } else {
      effectNotice = "GPU effect omitted on this device";
    }
  }
  let session = await createScriptedGameSession(game, 1, undefined, undefined, PLAYER_SESSION_OPTIONS);
  audio.sync(session.snapshot());
  let latest: GameRenderFrame = session.frame();
  renderer.resize(latest.width * latest.pixelsPerUnit, latest.height * latest.pixelsPerUnit);
  document.documentElement.style.setProperty("--game-aspect", String(latest.width / latest.height));
  document.body.classList.toggle("landscape-game", latest.width > latest.height);
  let paused = false;
  // Keyboard, gamepad and touch reach the simulation through the document's input bindings.
  const input = new GameInput();
  // HUD buttons press their input actions on the same input, by pointer, touch or gamepad focus.
  const hud = new GameUiController(input, browserGameUiMeasure(game.id));
  let activeCanvas: HTMLCanvasElement = renderer.canvas ?? canvas;
  let detachHud: () => void = () => undefined;
  let detachMouse: () => void = () => undefined;
  let hudInsets = { top: 0, right: 0, bottom: 0, left: 0 };
  function updateHudInsets(): void {
    hudInsets = browserGameUiInsets(activeCanvas, gameUiViewport2D(latest));
  }
  function attachCanvas(next: HTMLCanvasElement): void {
    detachMouse();
    detachHud();
    activeCanvas = next;
    detachHud = attachGameUiPointer(activeCanvas, hud, () => gameUiViewport2D(latest), () => !paused);
    detachMouse = attachGameMouseInput(activeCanvas, input, { active: () => !paused && !document.hidden });
    updateHudInsets();
  }
  function syncCanvas(): void {
    if (disposed) { return; }
    const current = renderer.canvas;
    if (current && current !== activeCanvas) {
      attachCanvas(current);
    }
  }
  attachCanvas(activeCanvas);
  window.addEventListener("resize", () => {
    syncCanvas();
    updateHudInsets();
  });
  let touchControls: GameTouchControls | undefined;
  function releaseAll(): void {
    touchControls?.release();
    hud.release();
    input.release();
  }
  const touchRoot = element("touch");
  function enableTouch(): void {
    if (touchMode) return;
    touchMode = true;
    document.body.classList.add("touch");
    // The touch toolbar is a narrow column of icon buttons in the screen margin.
    for (const [id, icon, label] of [["reset", "\u21BA", "Reset"], ["fullscreen", "\u26F6", "Fullscreen"]] as const) {
      element(id).textContent = icon;
      element(id).setAttribute("aria-label", label);
    }
    element("pause").setAttribute("aria-label", "Pause");
    element("pause").textContent = pauseLabel(paused);
    touchControls = mountTouchControls(touchRoot, {
      layout: touchLayout(resolveGameInputBindings(game)), onChange: (state) => input.setTouch(state),
      active: () => !paused && !document.hidden,
      claimPointer: (event) => {
        syncCanvas();
        return claimGameUiPointer(activeCanvas, hud, gameUiViewport2D(latest), event);
      },
      releasePointer: (id) => hud.pointerUp(id)
    });
  }
  if (window.matchMedia("(pointer: coarse)").matches) enableTouch();
  window.addEventListener("touchstart", enableTouch, { passive: true });
  for (const type of ["pointerdown", "touchend", "keydown"] as const) window.addEventListener(type, unlockAudio, { passive: true, capture: true });
  const fullscreen = element("fullscreen");
  if (!document.fullscreenEnabled) fullscreen.hidden = true;
  fullscreen.addEventListener("click", () => {
    const request = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI: "hide" });
    void request.then(() => {
      const orientation = screen.orientation as ScreenOrientation & { lock?: (value: string) => Promise<void> };
      if (document.fullscreenElement && latest.width > latest.height) void orientation.lock?.("landscape").catch(() => undefined);
    }).catch(() => showStatus("Fullscreen is unavailable"));
  });
  let disposed = false;
  let replacement = new AbortController();
  let replacing: AbortSignal | undefined;
  function beginReplacement(): AbortSignal {
    if (disposed) { throw new DOMException("Game player is disposed", "AbortError"); }
    replacement.abort();
    replacement = new AbortController();
    replacing = replacement.signal;
    return replacement.signal;
  }
  function finishReplacement(signal: AbortSignal): void {
    if (replacing === signal) { replacing = undefined; }
  }
  async function replaceSession(signal: AbortSignal, snapshot?: GameSnapshot): Promise<boolean> {
    const restored = await createScriptedGameSession(game, 1, snapshot, undefined, PLAYER_SESSION_OPTIONS);
    if (signal.aborted || disposed) { restored.dispose(); return false; }
    while (rendering) {
      try { await rendering; } catch { /* A reset can recover from an earlier failed render. */ }
    }
    if (signal.aborted || disposed) { restored.dispose(); return false; }
    session.dispose();
    session = restored;
    saves.clear();
    audio.reset(session.snapshot());
    latest = session.frame();
    particles.clear();
    releaseAll();
    accumulator = 0;
    return true;
  }
  let rendering: Promise<unknown> | undefined;
  let frameNumber = 0;
  let commands = Promise.resolve();
  function queueCommand(action: () => Promise<GamePlayerRenderedFrame>): Promise<GamePlayerRenderedFrame> {
    const result = commands.then(action);
    commands = result.then(() => undefined, () => undefined);
    return result;
  }
  function requireCurrent(signal: AbortSignal): void {
    if (signal.aborted || disposed) { throw new DOMException("Game command was superseded", "AbortError"); }
  }
  async function renderExplicit(signal: AbortSignal): Promise<GamePlayerRenderedFrame> {
    while (rendering) { await rendering; }
    requireCurrent(signal);
    audio.updateSpatial(gameAudioSpatialView2D(latest, 1));
    hud.update(latest.ui, gameUiViewport2D(latest), hudInsets);
    const frame = hud.annotate(latest);
    const pending = renderer.render(frame, 1, particles);
    rendering = pending;
    try {
      const stats = await pending;
      requireCurrent(signal);
      frameNumber += 1;
      budget.observe({ drawCalls: stats.drawCalls, particles: particles.count, voices: gameAudioVoiceCount(audio.mixerState()) });
      return { tick: frame.tick, frameNumber };
    } finally {
      if (rendering === pending) { rendering = undefined; }
      syncCanvas();
    }
  }
  let accumulator = 0;
  let lastTime = performance.now();
  let animationFrame = 0;
  const tickMs = 1000 / game.tickRate;
  function setPaused(next: boolean): void {
    paused = next;
    releaseAll();
    input.setEnabled(!next);
    accumulator = 0;
    lastTime = performance.now();
    if (next) { audio.pause(); } else { audio.resume(); }
    element("pause").textContent = pauseLabel(next);
  }
  // Script saves and the Save button share per-game IndexedDB storage. Loaded data reaches scripts on the next frame.
  const saves = new GamePlayerSaves(createIndexedDbGameSaveStorage(game.id), { onError: (error) => showStatus(error.message) });
  const QUICK_SAVE = "quicksave";
  // Quick saves from before IndexedDB storage, moved into the quicksave slot on the first load.
  const legacyQuickSave = {
    get storage(): Storage {
      try { return localStorage; }
      catch (cause: unknown) { throw new Error("Legacy game save storage is unavailable", { cause }); }
    },
    key: `nodetool-game:${game.id}:${game.revision}:save`
  };
  function stepSession(frame: GameInputFrame, replay = false) {
    const result = session.step(replay ? frame : saves.withLoaded(frame));
    if (!replay) { saves.handle(result.saveRequests, () => session.snapshot()); }
    return result;
  }

  function render(interpolation: number): void {
    if (rendering) {
      return;
    }
    audio.updateSpatial(gameAudioSpatialView2D(latest, interpolation));
    hud.update(latest.ui, gameUiViewport2D(latest), hudInsets);
    rendering = renderer.render(hud.annotate(latest), interpolation, particles)
      .then((stats) => {
        if (disposed) { return; }
        syncCanvas();
        frameNumber += 1;
        budget.observe({ drawCalls: stats.drawCalls, particles: particles.count, voices: gameAudioVoiceCount(audio.mixerState()) });
        if (effects.some((effect) => !effect.required) && renderer.capabilities.fallbackReason) {
          showStatus("GPU effect omitted after WebGPU failure");
        }
      })
      .catch((error: unknown) => {
        if (!disposed) {
          syncCanvas();
          setPaused(true);
          showStatus(error instanceof Error ? error.message : "Rendering failed");
        }
      })
      .finally(() => { rendering = undefined; });
  }

  function step(): boolean {
    try {
      input.pollGamepads(hud.pollGamepads(browserGamepads()));
      const result = stepSession(input.sample2D(game));
      latest = result.frame;
      particles.tick(result.frame, session.takePresentationEvents());
      result.events.forEach((event) => audio.handle(event));
      audio.sync(session.snapshot());
      return true;
    } catch (error) {
      setPaused(true);
      showStatus(error instanceof Error ? error.message : "Game script failed");
      return false;
    }
  }

  function tick(now: number): void {
    if (!paused && !replacing && !document.hidden) {
      accumulator += Math.min(250, now - lastTime);
      let steps = 0;
      while (accumulator >= tickMs && steps < 5) {
        if (!step()) {
          accumulator = 0;
          break;
        }
        accumulator -= tickMs;
        steps++;
      }
      if (steps === 5 && accumulator >= tickMs) {
        accumulator = 0;
      }
      render(accumulator / tickMs);
    }
    lastTime = now;
    animationFrame = requestAnimationFrame(tick);
  }

  window.addEventListener("keydown", (event) => {
    if (!input.handlesKey(game, event.code, event.key)) {
      return;
    }
    event.preventDefault();
    input.keyDown(event.code, event.key);
  });
  window.addEventListener("keyup", (event) => input.keyUp(event.code));
  window.addEventListener("blur", releaseAll);
  document.addEventListener("visibilitychange", () => {
    releaseAll();
    accumulator = 0;
    lastTime = performance.now();
  });
  element("pause").addEventListener("click", () => {
    setPaused(!paused);
  });
  element("step").addEventListener("click", () => {
    if (paused) {
      void window.nativeGamePlayer.step(input.sample2D(game)).catch((error: unknown) => {
        showStatus(error instanceof Error ? error.message : "Game could not step");
      });
    }
  });
  element("reset").addEventListener("click", () => {
    if (disposed) { return; }
    const wasPaused = paused;
    const signal = beginReplacement();
    setPaused(true);
    void replaceSession(signal).then(async (replaced) => {
      if (!replaced) { return; }
      await renderExplicit(signal);
      setPaused(wasPaused);
      showStatus("Game reset");
    }).catch((error: unknown) => {
      if (!signal.aborted && !disposed) { showStatus(error instanceof Error ? error.message : "Game could not reset"); }
    }).finally(() => finishReplacement(signal));
  });
  element("save").addEventListener("click", () => {
    void saves.save("progress", QUICK_SAVE, {}, session.snapshot())
      .then(() => showStatus("Game saved"))
      .catch((error) => showStatus(error instanceof Error ? error.message : "Game could not be saved"));
  });
  element("load").addEventListener("click", () => {
    if (disposed) { return; }
    const wasPaused = paused;
    const signal = beginReplacement();
    setPaused(true);
    void loadQuickSave(saves, QUICK_SAVE, legacyQuickSave).then(async (record) => {
      if (signal.aborted || disposed) { return; }
      if (record?.snapshot === undefined) {
        setPaused(wasPaused);
        showStatus("No saved game");
        return;
      }
      if (!await replaceSession(signal, gameSnapshot.parse(record.snapshot))) { return; }
      await renderExplicit(signal);
      setPaused(wasPaused);
      showStatus("Game loaded");
    }).catch((error: unknown) => {
      if (!signal.aborted && !disposed) {
        setPaused(wasPaused);
        showStatus(error instanceof Error ? error.message : "Save could not be loaded");
      }
    }).finally(() => finishReplacement(signal));
  });
  function disposePlayer(): void {
    if (disposed) { return; }
    disposed = true;
    replacement.abort();
    touchControls?.dispose();
    detachMouse();
    detachHud();
    cancelAnimationFrame(animationFrame);
    session.dispose();
    renderer.dispose();
    fonts.dispose();
    audio.dispose();
    verifiedAssets.dispose();
  }
  window.addEventListener("beforeunload", disposePlayer);
  try { await renderExplicit(replacement.signal); }
  catch (error: unknown) {
    setPaused(true);
    disposePlayer();
    throw error;
  }
  lastTime = performance.now();
  for (const control of playbackControls) { control.removeAttribute("disabled"); }
  window.nativeGamePlayer = Object.freeze({
    pause: () => setPaused(true),
    reset: async () => {
      const signal = beginReplacement();
      setPaused(true);
      return queueCommand(async () => {
        requireCurrent(signal);
        if (!await replaceSession(signal)) { throw new DOMException("Game reset was superseded", "AbortError"); }
        return renderExplicit(signal);
      }).finally(() => finishReplacement(signal));
    },
    step: async (input: GameInputFrame) => {
      const frame = gameInputFrame.parse(input);
      if (replacing) { throw new Error("Game session replacement is still loading"); }
      const signal = replacement.signal;
      requireCurrent(signal);
      setPaused(true);
      return queueCommand(async () => {
        requireCurrent(signal);
        while (rendering) { await rendering; }
        requireCurrent(signal);
        const result = stepSession(frame, true);
        latest = result.frame;
        particles.tick(result.frame, session.takePresentationEvents());
        result.events.forEach(event => audio.handle(event));
        audio.sync(session.snapshot());
        return renderExplicit(signal);
      });
    },
    snapshot: () => session.snapshot(),
    saves: Object.freeze({
      save: saves.save.bind(saves), load: saves.load.bind(saves), remove: saves.remove.bind(saves), slots: saves.slots.bind(saves)
    })
  });
  showStatus(`Ready (${renderer.backend})${effectNotice ? ` · ${effectNotice}` : ""}${fonts.diagnostics.length ? ` · ${fonts.diagnostics.join("; ")}` : ""}`);
  animationFrame = requestAnimationFrame(tick);
}

void start().catch((error) => {
  showStatus(error instanceof Error ? error.message : "Game could not start");
});
