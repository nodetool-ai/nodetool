import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { Storyboard, initTestDb } from "@nodetool-ai/models";
import type { StoryboardDocument } from "@nodetool-ai/models";
import {
  directStoryboard,
  editStoryboard,
  getStoryboard
} from "../src/capabilities/storyboards.js";
import { createCapabilityRun, UNGATED } from "../src/capabilities/invoke.js";

function makeContext(onMessage?: (args: unknown) => void) {
  const generateMessage = vi.fn(async (args: unknown) => {
    onMessage?.(args);
    return {
      content: "",
      toolCalls: [
        {
          name: "screenplay",
          args: {
            title: "Midnight Laundry",
            shots: [
              { action: "Ocean wave inside the drum", duration_seconds: 2 },
              { action: "Woman sits on the bench", duration_seconds: 3 }
            ]
          }
        }
      ]
    };
  });
  return {
    context: {
      userId: "u1",
      getProvider: vi.fn(async () => ({ generateMessage }))
    } as unknown as ProcessingContext,
    generateMessage
  };
}

async function createBoard(overrides: Partial<StoryboardDocument> = {}) {
  return Storyboard.create<Storyboard>({
    user_id: "u1",
    project_id: "default",
    name: "Midnight Laundry",
    document: JSON.stringify({
      screenplay: null,
      shots: [],
      brief: "An ocean wave builds inside a washing machine at 2 a.m.",
      style: "35mm mint flash",
      entityIds: [],
      aspectRatio: "16:9",
      setupStage: "idea",
      genre: "surreal fashion",
      directorModel: {
        type: "language_model",
        id: "claude-sonnet-5",
        provider: "anthropic"
      },
      imageModel: null,
      videoModel: null,
      ...overrides
    })
  });
}

describe("storyboard beat sheet agent flow", () => {
  beforeEach(async () => {
    await initTestDb();
  });

  it("writes, updates, adds, removes, and reads timecoded beats via edit_storyboard and get_storyboard", async () => {
    const { context } = makeContext();
    const run = createCapabilityRun({ context, gate: UNGATED });
    const board = await createBoard();

    const setRes = (await editStoryboard.impl(run, {
      storyboard_id: board.id,
      ops: [
        { op: "set_setup", stage: "beats" },
        {
          op: "set_beats",
          beats: [
            {
              label: "Hook",
              line: "An ocean wave curls inside the Chrome Washer drum.",
              duration_seconds: 2
            },
            {
              label: "Setup",
              line: "Woman leans forward in 2 a.m. Laundromat.",
              duration_seconds: 3
            }
          ]
        }
      ]
    })) as { failed?: number; applied?: number };

    expect(setRes.failed).toBe(0);
    expect(setRes.applied).toBe(2);

    const addedRes = (await editStoryboard.impl(run, {
      storyboard_id: board.id,
      ops: [
        {
          op: "add_beat",
          label: "Break",
          line: "The door swings open on its own.",
          duration_seconds: 4
        },
        {
          op: "update_beat",
          target: "1",
          line: "Woman stays seated in 2 a.m. Laundromat."
        }
      ]
    })) as { failed?: number; applied?: number };
    expect(addedRes.failed).toBe(0);
    expect(addedRes.applied).toBe(2);

    const read = (await getStoryboard.impl(run, {
      storyboard_id: board.id
    })) as {
      beats: Array<{
        id: string;
        index: number;
        start_seconds: number;
        timecode: string;
        label: string;
        line: string;
      }>;
    };

    expect(read.beats).toHaveLength(3);
    expect(read.beats.map((b) => [b.timecode, b.label, b.line])).toEqual([
      ["0:00", "Hook", "An ocean wave curls inside the Chrome Washer drum."],
      ["0:02", "Setup", "Woman stays seated in 2 a.m. Laundromat."],
      ["0:05", "Break", "The door swings open on its own."]
    ]);

    const removeRes = (await editStoryboard.impl(run, {
      storyboard_id: board.id,
      ops: [{ op: "remove_beat", target: read.beats[1].id }]
    })) as { failed?: number; applied?: number };
    expect(removeRes.failed).toBe(0);
    expect(removeRes.applied).toBe(1);

    const afterRemove = (await getStoryboard.impl(run, {
      storyboard_id: board.id
    })) as { beats: Array<{ timecode: string; label: string }> };
    expect(afterRemove.beats.map((b) => [b.timecode, b.label])).toEqual([
      ["0:00", "Hook"],
      ["0:02", "Break"]
    ]);
  });

  it("includes the beat sheet in direct_storyboard prompt context", async () => {
    let seenPrompt = "";
    const { context } = makeContext((args) => {
      const rec = args as { messages?: Array<{ content?: string }> };
      seenPrompt = rec.messages?.map((m) => m.content ?? "").join("\n") ?? "";
    });
    const run = createCapabilityRun({ context, gate: UNGATED });
    const board = await createBoard({
      beats: [
        {
          id: "b1",
          label: "Hook",
          line: "Wave forms inside the washing machine.",
          duration_seconds: 2
        },
        {
          id: "b2",
          label: "Loop",
          line: "Whirlpool drains into the tile floor.",
          duration_seconds: 3
        }
      ]
    });

    const result = (await directStoryboard.impl(run, {
      storyboard_id: board.id
    })) as { error?: string; shots?: unknown[] };

    expect(result.error).toBeUndefined();
    expect(result.shots?.length).toBeGreaterThan(0);
    expect(seenPrompt).toContain("Beat sheet");
    expect(seenPrompt).toContain("[0:00] Hook (2s): Wave forms inside the washing machine.");
    expect(seenPrompt).toContain("[0:02] Loop (3s): Whirlpool drains into the tile floor.");

    const afterDirect = (await getStoryboard.impl(run, {
      storyboard_id: board.id
    })) as {
      beats: Array<{ id: string; shot_id?: string | null }>;
      shots: Array<{ id: string }>;
    };
    expect(afterDirect.beats.map((b) => b.shot_id)).toEqual(
      afterDirect.shots.map((s) => s.id)
    );

    // Live sync in edit_storyboard: update_beat updates linked shot,
    // update_shot updates linked beat, remove_shot clears beat.shot_id.
    await editStoryboard.impl(run, {
      storyboard_id: board.id,
      ops: [
        {
          op: "update_beat",
          target: "0",
          label: "Break",
          line: "Door swings open on its own.",
          duration_seconds: 5
        }
      ]
    });
    const afterBeatEdit = (await getStoryboard.impl(run, {
      storyboard_id: board.id
    })) as {
      shots: Array<{ id: string; slug?: string; action: string; duration_seconds?: number }>;
      beats: Array<{ id: string; label: string; line: string; duration_seconds?: number; shot_id?: string | null }>;
    };
    expect(afterBeatEdit.shots[0]).toMatchObject({
      slug: "Break",
      action: "Door swings open on its own.",
      duration_seconds: 5
    });

    await editStoryboard.impl(run, {
      storyboard_id: board.id,
      ops: [
        {
          op: "update_shot",
          target: afterBeatEdit.shots[1].id,
          action: "Whirlpool spins into the drain.",
          duration_seconds: 6
        },
        {
          op: "remove_shot",
          target: afterBeatEdit.shots[0].id
        }
      ]
    });
    const afterShotEdits = (await getStoryboard.impl(run, {
      storyboard_id: board.id
    })) as {
      beats: Array<{ line: string; duration_seconds?: number; shot_id?: string | null }>;
    };
    expect(afterShotEdits.beats[0].shot_id).toBeNull();
    expect(afterShotEdits.beats[1]).toMatchObject({
      line: "Whirlpool spins into the drain.",
      duration_seconds: 6
    });
  });
});
