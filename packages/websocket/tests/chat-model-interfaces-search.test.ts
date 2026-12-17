/**
 * Regression test verifying chatModelInterfaces().searchAssets forwards
 * pagination cursors and returns nextCursor (F20).
 */

import { beforeEach, describe, expect, it } from "vitest";
import { Asset, initTestDb } from "@nodetool-ai/models";
import { chatModelInterfaces } from "../src/session/chat-model-interfaces.js";

const USER = "user-chat-search-cursor";
const PROJECT = "proj-chat-search-cursor";

beforeEach(() => {
  initTestDb();
});

describe("chatModelInterfaces.searchAssets cursor propagation (F20)", () => {
  it("forwards cursor and returns nextCursor across pages", async () => {
    for (let i = 0; i < 4; i += 1) {
      await Asset.create({
        user_id: USER,
        project_id: PROJECT,
        name: `chat-frame-${i}.png`,
        content_type: "image/png"
      });
    }

    const api = chatModelInterfaces();
    const page1 = await api.searchAssets!({
      userId: USER,
      projectId: PROJECT,
      query: "chat-frame",
      limit: 2
    });
    expect(page1.assets).toHaveLength(2);
    expect(page1.total).toBe(4);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await api.searchAssets!({
      userId: USER,
      projectId: PROJECT,
      query: "chat-frame",
      limit: 2,
      cursor: page1.nextCursor
    });
    expect(page2.assets).toHaveLength(2);
    expect(page2.nextCursor).toBeNull();
    expect(
      new Set([...page1.assets.map((a) => a.id), ...page2.assets.map((a) => a.id)]).size
    ).toBe(4);
  });
});
