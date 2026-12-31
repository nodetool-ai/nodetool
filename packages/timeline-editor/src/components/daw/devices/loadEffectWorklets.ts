const loaded = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();

/** Effect-only previews load shared processors without linking the instruments. */
export async function loadEffectWorklets(ctx: BaseAudioContext): Promise<void> {
  const { EFFECT_WORKLET_URLS: urls } = await import("./effectWorkletUrls.js");
  return addWorkletModules(ctx, [urls.pauto, urls.ott, urls.lab, urls.fx]);
}

export async function addWorkletModules(ctx: BaseAudioContext, urls: readonly string[]): Promise<void> {
  let modules = loaded.get(ctx);
  if (!modules) {
    modules = new Map();
    loaded.set(ctx, modules);
  }
  for (const url of urls) {
    let pending = modules.get(url);
    if (!pending) {
      pending = ctx.audioWorklet.addModule(url);
      modules.set(url, pending);
    }
    await pending;
  }
}
