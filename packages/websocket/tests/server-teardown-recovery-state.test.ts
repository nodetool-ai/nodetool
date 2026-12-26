import { describe, expect, it } from "vitest";
import {
  isAwaitingTeardownRecovery,
  type ServerTeardownState
} from "../src/server.js";

describe("isAwaitingTeardownRecovery", () => {
  const cases: Array<[ServerTeardownState, boolean]> = [
    ["idle", false],
    ["tearing_down", false],
    ["awaiting_db_close", true],
    ["awaiting_indexer_exit", true],
    ["awaiting_discovery_cleanup", true],
    ["awaiting_writer_lock_release", true],
    ["completed", false]
  ];

  it.each(cases)("%s -> %s", (state, expected) => {
    expect(isAwaitingTeardownRecovery(state)).toBe(expected);
  });
});
