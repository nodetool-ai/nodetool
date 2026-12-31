// @vitest-environment jsdom
/**
 * Regression tests for preview-session cancel/supersede/stale-session cleanup.
 *
 * These tests verify that:
 *   1. Cancelling a preview does not leave stale preview state
 *   2. Starting a new session properly supersedes the old one
 *   3. Rapid start/cancel cycles don't leak preview state
 *   4. Deactivating a tool properly clears all preview state
 *   5. Commit after cancel is a no-op
 */

import type { Mock } from "vitest";
import { createPreviewSession, type PreviewSession } from "../../src/components/tools/previewSession.js";
import { IDENTITY_AFFINE, makeAffineTransform } from "../../src/components/types/index.js";
import type { ToolContext } from "../../src/components/tools/types.js";
import { makeToolContext } from "./_toolContextFixture.js";

const I = () => ({ ...IDENTITY_AFFINE });
const T = (x: number, y: number, scaleX = 1, scaleY = 1) =>
  makeAffineTransform({ x, y, scaleX, scaleY });

function makeMockCtx(): ToolContext {
  return makeToolContext({ activeTool: "move" });
}

describe("previewSession — cancel/supersede/stale-session regression", () => {
  let session: PreviewSession;

  beforeEach(() => {
    session = createPreviewSession();
  });

  it("cancel does not leave stale preview state", () => {
    const ctx = makeMockCtx();
    session.start(ctx, "layer-1", I());
    session.update(ctx, T(100, 100));
    session.cancel(ctx);

    // After cancel: session is inactive, no further updates should apply
    expect(session.isActive()).toBe(false);
    expect(session.state.layerId).toBe("layer-1"); // layerId still set for reference
    expect(ctx.clearLayerTransformPreview).toHaveBeenCalledWith("layer-1");

    // Further updates should be no-ops
    (ctx.setLayerTransformPreview as Mock).mockClear();
    session.update(ctx, T(200, 200));
    expect(ctx.setLayerTransformPreview).not.toHaveBeenCalled();
  });

  it("supersede: new session on same layer clears previous properly", () => {
    const ctx = makeMockCtx();
    // First session
    session.start(ctx, "layer-1", I());
    session.update(ctx, T(50, 50));

    // Start new session on same layer — should not trigger clearLayerTransformPreview
    // since it's the same layer
    (ctx.clearLayerTransformPreview as Mock).mockClear();
    session.start(ctx, "layer-1", I());

    // No clear needed for same layer
    expect(ctx.clearLayerTransformPreview).not.toHaveBeenCalled();
    expect(session.state.baselineTransform).toEqual(I());
    expect(session.isActive()).toBe(true);
  });

  it("supersede: new session on different layer clears old layer preview", () => {
    const ctx = makeMockCtx();
    session.start(ctx, "layer-1", I());
    session.update(ctx, T(50, 50));

    (ctx.clearLayerTransformPreview as Mock).mockClear();
    session.start(ctx, "layer-2", T(10, 10));

    // Old preview for layer-1 should be cleared
    expect(ctx.clearLayerTransformPreview).toHaveBeenCalledWith("layer-1");
    expect(session.state.layerId).toBe("layer-2");
  });

  it("rapid start/cancel cycles don't leak preview state", () => {
    const ctx = makeMockCtx();

    for (let i = 0; i < 10; i++) {
      session.start(ctx, `layer-${i}`, T(i, i));
      session.update(ctx, T(i * 10, i * 10));
      session.cancel(ctx);
    }

    expect(session.isActive()).toBe(false);
    // The last clearLayerTransformPreview should have been called for the last layer
    expect(ctx.clearLayerTransformPreview).toHaveBeenLastCalledWith("layer-9");
  });

  it("deactivate (clear) properly cleans up all state", () => {
    const ctx = makeMockCtx();
    session.start(ctx, "layer-1", T(5, 10, 2, 2));
    session.update(ctx, T(50, 100, 2, 2));

    session.clear(ctx);

    expect(session.isActive()).toBe(false);
    expect(session.state.layerId).toBeNull();
    expect(session.state.baselineTransform).toEqual(I());
    expect(session.state.currentTransform).toEqual(I());
    expect(ctx.clearLayerTransformPreview).toHaveBeenCalledWith("layer-1");
  });

  it("commit after cancel is a no-op", () => {
    const ctx = makeMockCtx();
    session.start(ctx, "layer-1", I());
    session.update(ctx, T(100, 100));
    session.cancel(ctx);

    (ctx.onLayerTransformChange as Mock).mockClear();
    session.commit(ctx);

    expect(ctx.onLayerTransformChange).not.toHaveBeenCalled();
  });

  it("cancel after commit is a no-op", () => {
    const ctx = makeMockCtx();
    session.start(ctx, "layer-1", I());
    session.update(ctx, T(100, 100));
    session.commit(ctx);

    (ctx.clearLayerTransformPreview as Mock).mockClear();
    session.cancel(ctx);

    // clearLayerTransformPreview should NOT be called again
    expect(ctx.clearLayerTransformPreview).not.toHaveBeenCalled();
  });

  it("double-commit is a no-op", () => {
    const ctx = makeMockCtx();
    session.start(ctx, "layer-1", I());
    session.update(ctx, T(100, 100));
    session.commit(ctx);

    (ctx.onLayerTransformChange as Mock).mockClear();
    session.commit(ctx);

    expect(ctx.onLayerTransformChange).not.toHaveBeenCalled();
  });

  it("clear after cancel cleans up remaining state", () => {
    const ctx = makeMockCtx();
    session.start(ctx, "layer-1", I());
    session.cancel(ctx);

    // layerId is still set after cancel (for reference), clear removes it
    session.clear(ctx);
    expect(session.state.layerId).toBeNull();
  });

  it("start clears old layer preview even when session is inactive", () => {
    const ctx = makeMockCtx();
    session.start(ctx, "layer-1", I());
    session.cancel(ctx);
    // Session is now inactive but layerId is still "layer-1"

    (ctx.clearLayerTransformPreview as Mock).mockClear();
    session.start(ctx, "layer-2", T(10, 10));

    // Old preview for layer-1 should be cleared even though session was inactive
    expect(ctx.clearLayerTransformPreview).toHaveBeenCalledWith("layer-1");
    expect(session.state.layerId).toBe("layer-2");
  });
});
