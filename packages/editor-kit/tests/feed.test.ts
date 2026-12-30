import { expect, it, vi } from "vitest";
import { createDocumentFeed } from "../src/feed.js";

const event = { kind: "script", id: "a", revision: 3, baseRevision: 2 } as const;

it("delivers once to each mounted view, independently of other ids, kinds and hosts", () => {
  const feed = createDocumentFeed();
  const otherHost = createDocumentFeed();
  const sibling = vi.fn();
  const unrelated = vi.fn();
  const first = vi.fn();
  otherHost.subscribe("script", "a", unrelated);
  feed.subscribe("workflow", "a", unrelated);
  feed.subscribe("script", "b", unrelated);
  const release = feed.subscribe("script", "a", first);
  const closeSibling = feed.subscribe("script", "a", sibling);
  expect(feed.publish("script", "a", event)).toBe(true);
  release();
  release();
  expect(feed.publish("script", "a", event)).toBe(true);
  expect(first).toHaveBeenCalledExactlyOnceWith(event);
  expect(sibling).toHaveBeenCalledTimes(2);
  expect(unrelated).not.toHaveBeenCalled();
  feed.reconnect();
  expect(sibling).toHaveBeenLastCalledWith(null);
  expect(unrelated).toHaveBeenCalledTimes(2);
  closeSibling();
  expect(feed.publish("script", "a", event)).toBe(false);
  feed.clear();
  expect(feed.publish("script", "b", null)).toBe(false);
});

it("keeps subscriptions independent when a view remounts during delivery", () => {
  const feed = createDocumentFeed();
  const view = vi.fn();
  const release = feed.subscribe("script", "a", () => {
    release();
    feed.subscribe("script", "a", view);
  });
  feed.publish("script", "a", event);
  expect(view).not.toHaveBeenCalled();
  release();
  feed.publish("script", "a", event);
  expect(view).toHaveBeenCalledExactlyOnceWith(event);
});
