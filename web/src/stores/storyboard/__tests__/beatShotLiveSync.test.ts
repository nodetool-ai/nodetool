import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";

const BOARD_ID = "board-live-sync";

beforeEach(() => {
  useStoryboardStore.setState({ boards: {}, history: {} });
  const store = useStoryboardStore.getState();
  store.ensureBoard(BOARD_ID);
  store.setEntityIds(BOARD_ID, ["e-woman", "e-washer"]);
  store.setScreenplay(BOARD_ID, {
    type: "screenplay",
    id: "sp-1",
    title: "Midnight Laundry",
    shots: [
      {
        type: "shot",
        id: "shot-1",
        index: 0,
        slug: "Hook",
        action: "Ocean wave inside the drum",
        duration_seconds: 2,
        entity_ids: ["e-washer"],
        status: "planned"
      },
      {
        type: "shot",
        id: "shot-2",
        index: 1,
        slug: "Setup",
        action: "Woman sits on the yellow bench",
        duration_seconds: 4,
        entity_ids: ["e-woman"],
        status: "planned"
      }
    ]
  });
  store.setBeats(BOARD_ID, [
    {
      id: "beat-1",
      label: "Hook",
      line: "Ocean wave inside the drum",
      duration_seconds: 2,
      entity_ids: ["e-washer"],
      shot_id: "shot-1"
    },
    {
      id: "beat-2",
      label: "Setup",
      line: "Woman sits on the yellow bench",
      duration_seconds: 4,
      entity_ids: ["e-woman"],
      shot_id: "shot-2"
    }
  ]);
});

describe("Beat Sheet <-> Storyboard Shot live sync", () => {
  it("propagates beat edits to the linked shot and undoes atomically", () => {
    const store = useStoryboardStore.getState();
    store.updateBeat(BOARD_ID, "beat-1", {
      label: "Break",
      line: "Washer door swings open on its own",
      duration_seconds: 5,
      entity_ids: ["e-washer", "e-woman"]
    });

    const board = useStoryboardStore.getState().getBoard(BOARD_ID)!;
    expect(board.shots[0]).toMatchObject({
      slug: "Break",
      action: "Washer door swings open on its own",
      duration_seconds: 5,
      entity_ids: ["e-washer", "e-woman"]
    });

    store.undo(BOARD_ID);
    const undone = useStoryboardStore.getState().getBoard(BOARD_ID)!;
    expect(undone.beats?.[0].line).toBe("Ocean wave inside the drum");
    expect(undone.shots[0].action).toBe("Ocean wave inside the drum");
  });

  it("propagates shot edits back to the linked beat", () => {
    const store = useStoryboardStore.getState();
    store.updateShot(BOARD_ID, "shot-2", {
      slug: "Flood",
      action: "Seawater pours across the tile floor",
      duration_seconds: 6,
      entity_ids: ["e-woman", "e-washer"]
    });

    const board = useStoryboardStore.getState().getBoard(BOARD_ID)!;
    expect(board.beats?.[1]).toMatchObject({
      label: "Flood",
      line: "Seawater pours across the tile floor",
      duration_seconds: 6,
      entity_ids: ["e-woman", "e-washer"]
    });
  });

  it("keeps beat order and shot order in sync in both directions", () => {
    const store = useStoryboardStore.getState();
    store.moveBeat(BOARD_ID, "beat-2", 0);
    expect(
      useStoryboardStore.getState().getBoard(BOARD_ID)!.shots.map((s) => s.id)
    ).toEqual(["shot-2", "shot-1"]);

    store.reorderShots(BOARD_ID, ["shot-1", "shot-2"]);
    expect(
      useStoryboardStore
        .getState()
        .getBoard(BOARD_ID)!
        .beats?.map((b) => b.id)
    ).toEqual(["beat-1", "beat-2"]);
  });

  it("unlinks beat on removeShot, removes unrendered shot on removeBeat, and preserves rendered shots", () => {
    const store = useStoryboardStore.getState();

    // Removing a shot clears the beat's shot_id rather than leaving a dangling link.
    store.removeShot(BOARD_ID, "shot-1");
    expect(
      useStoryboardStore.getState().getBoard(BOARD_ID)!.beats?.[0].shot_id
    ).toBeNull();

    // Removing a beat whose linked shot has no rendered media removes that planned shot.
    store.removeBeat(BOARD_ID, "beat-2");
    expect(
      useStoryboardStore.getState().getBoard(BOARD_ID)!.shots
    ).toHaveLength(0);

    // Removing a beat whose linked shot already has rendered media keeps the shot intact.
    store.setScreenplay(BOARD_ID, {
      type: "screenplay",
      id: "sp-2",
      title: "Rendered",
      shots: [
        {
          type: "shot",
          id: "shot-rendered",
          index: 0,
          action: "Rendered frame",
          status: "keyframe_ready",
          keyframe: { type: "image", asset_id: "asset-1" }
        }
      ]
    });
    store.setBeats(BOARD_ID, [
      {
        id: "beat-rendered",
        label: "Hero",
        line: "Rendered frame",
        duration_seconds: 3,
        shot_id: "shot-rendered"
      }
    ]);
    store.removeBeat(BOARD_ID, "beat-rendered");
    expect(
      useStoryboardStore.getState().getBoard(BOARD_ID)!.shots.map((s) => s.id)
    ).toEqual(["shot-rendered"]);
  });

  it("removes dropped board entity ids from both shots and beats", () => {
    const store = useStoryboardStore.getState();
    store.setEntityIds(BOARD_ID, ["e-woman"]);
    const board = useStoryboardStore.getState().getBoard(BOARD_ID)!;
    expect(board.shots[0].entity_ids).toEqual([]);
    expect(board.beats?.[0].entity_ids).toEqual([]);
    expect(board.beats?.[1].entity_ids).toEqual(["e-woman"]);
  });
});
