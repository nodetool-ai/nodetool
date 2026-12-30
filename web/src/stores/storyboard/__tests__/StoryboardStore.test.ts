/**
 * @jest-environment node
 *
 * Two things: version-preserving media on shots (every generated still/clip is
 * kept in `keyframe_versions` / `clip_versions`, and the select* actions switch
 * the active one), and the ordering contract of PRD § 7.7.3 — `shot.index` is
 * `0..n-1` and every scene one unbroken run after each structural operation.
 */

import type {
  ClipEdit,
  ClipVersion,
  Entity,
  ImageRef,
  OneTakeDirection,
  Scene,
  Shot,
  VideoRef
} from "@nodetool-ai/protocol";
import { shotSources } from "@nodetool-ai/timeline";
import {
  sceneOrder,
  scenesAreContiguous
} from "@nodetool-ai/storyboard-editor/sceneOrder";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";

const BOARD = "board-versions";
const SHOT = "shot-1";

const image = (n: number): ImageRef => ({
  type: "image",
  uri: `http://example.com/still-${n}.png`,
  asset_id: `img-${n}`
});

const video = (n: number): VideoRef => ({
  type: "video",
  uri: `http://example.com/clip-${n}.mp4`,
  asset_id: `vid-${n}`
});

const seed = (): void => {
  const store = useStoryboardStore.getState();
  store.ensureBoard(BOARD);
  store.upsertShot(BOARD, {
    type: "shot",
    id: SHOT,
    index: 0,
    action: "test shot",
    status: "planned"
  });
};

const getShot = () =>
  useStoryboardStore.getState().boards[BOARD]?.shots.find((s) => s.id === SHOT);

afterEach(() => {
  useStoryboardStore.getState().removeBoard(BOARD);
});

describe("setShotStatus failure reason", () => {
  it("saves the reason with a failed status", () => {
    seed();
    useStoryboardStore
      .getState()
      .setShotStatus(BOARD, SHOT, "failed", " Out of credits ");

    expect(getShot()).toMatchObject({
      status: "failed",
      failure_reason: "Out of credits"
    });
  });

  it("drops the reason once the shot leaves the failed status", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.setShotStatus(BOARD, SHOT, "failed", "Out of credits");

    store.setShotStatus(BOARD, SHOT, "keyframe_generating");

    expect(getShot()?.status).toBe("keyframe_generating");
    expect(getShot()).not.toHaveProperty("failure_reason");
  });
});

describe("setShotKeyframe", () => {
  it("selects a sole legacy candidate when loading a finished board", () => {
    seed();
    const board = useStoryboardStore.getState().getBoard(BOARD);
    if (!board) {
      throw new Error("Expected a seeded board");
    }
    useStoryboardStore.getState().loadBoard(BOARD, {
      ...board,
      setupStage: "done",
      shots: [
        {
          ...board.shots[0],
          status: "planned",
          keyframe_versions: [image(1)]
        }
      ]
    });

    expect(getShot()?.keyframe).toEqual(image(1));
    expect(getShot()?.status).toBe("keyframe_ready");
  });

  it("leaves multiple unselected legacy takes for the creator to choose", () => {
    seed();
    const board = useStoryboardStore.getState().getBoard(BOARD);
    if (!board) {
      throw new Error("Expected a seeded board");
    }
    useStoryboardStore.getState().loadBoard(BOARD, {
      ...board,
      setupStage: "done",
      shots: [{ ...board.shots[0], keyframe_versions: [image(1), image(2)] }]
    });

    expect(getShot()?.keyframe).toBeUndefined();
    expect(getShot()?.keyframe_versions).toHaveLength(2);
  });

  it("accumulates every still into keyframe_versions", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.setShotKeyframe(BOARD, SHOT, image(1));
    store.setShotKeyframe(BOARD, SHOT, image(2));

    const shot = getShot();
    expect(shot?.keyframe).toEqual(image(2));
    expect(shot?.keyframe_versions).toEqual([image(1), image(2)]);
  });

  it("does not duplicate an already-known still", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.setShotKeyframe(BOARD, SHOT, image(1));
    store.setShotKeyframe(BOARD, SHOT, image(2));
    store.setShotKeyframe(BOARD, SHOT, image(1));

    const shot = getShot();
    expect(shot?.keyframe).toEqual(image(1));
    expect(shot?.keyframe_versions).toEqual([image(1), image(2)]);
  });

  it("seeds versions from a pre-existing single keyframe", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.updateShot(BOARD, SHOT, { keyframe: image(1) });
    store.setShotKeyframe(BOARD, SHOT, image(2));

    expect(getShot()?.keyframe_versions).toEqual([image(1), image(2)]);
  });
});

describe("acceptKeyframeVersion", () => {
  it("switches the selected still without dropping versions", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.setShotKeyframe(BOARD, SHOT, image(1));
    store.setShotKeyframe(BOARD, SHOT, image(2));

    store.acceptKeyframeVersion(BOARD, SHOT, 0);

    const shot = getShot();
    expect(shot?.keyframe).toEqual(image(1));
    expect(shot?.keyframe_versions).toEqual([image(1), image(2)]);
  });

  it("ignores an out-of-range index", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.setShotKeyframe(BOARD, SHOT, image(1));

    store.acceptKeyframeVersion(BOARD, SHOT, 5);

    expect(getShot()?.keyframe).toEqual(image(1));
  });
});

describe("media acceptance", () => {
  it("restores a sole unselected clip take on an existing board", () => {
    seed();
    const board = useStoryboardStore.getState().getBoard(BOARD);
    if (!board) {
      throw new Error("Expected a seeded board");
    }
    useStoryboardStore.getState().loadBoard(BOARD, {
      ...board,
      setupStage: "done",
      shots: [{ ...board.shots[0], clip_versions: [video(1)] }]
    });

    expect(getShot()).toMatchObject({
      clip: video(1),
      status: "rendered"
    });
  });

  it("leaves multiple unselected clip takes for the creator to choose", () => {
    seed();
    const board = useStoryboardStore.getState().getBoard(BOARD);
    if (!board) {
      throw new Error("Expected a seeded board");
    }
    useStoryboardStore.getState().loadBoard(BOARD, {
      ...board,
      setupStage: "done",
      shots: [
        { ...board.shots[0], clip_versions: [video(1), video(2)] }
      ]
    });

    expect(getShot()?.clip).toBeUndefined();
    expect(getShot()?.clip_versions).toHaveLength(2);
  });

  it("keeps a generated still inactive until the creator accepts it", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.setShotKeyframe(BOARD, SHOT, image(1));
    store.setShotStatus(BOARD, SHOT, "keyframe_ready");

    store.appendShotKeyframeVersion(BOARD, SHOT, image(2));

    expect(getShot()).toMatchObject({
      keyframe: image(1),
      keyframe_versions: [image(1), image(2)],
      status: "keyframe_ready"
    });
  });

  it("accepts a clip and makes the shot assembly-ready atomically", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.appendShotClipVersion(BOARD, SHOT, video(1));

    store.acceptClipVersion(BOARD, SHOT, 0);

    expect(getShot()).toMatchObject({
      clip: video(1),
      clip_versions: [video(1)],
      status: "rendered"
    });
  });

  it("repairs readiness when the accepted clip is already current", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.setShotClip(BOARD, SHOT, video(1));

    store.acceptClipVersion(BOARD, SHOT, 0);

    expect(getShot()).toMatchObject({ clip: video(1), status: "rendered" });
  });
});

describe("nudgeShot", () => {
  const seedThree = (): void => {
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD);
    for (let i = 0; i < 3; i++) {
      store.upsertShot(BOARD, {
        type: "shot",
        id: `s${i}`,
        index: i,
        action: `shot ${i}`,
        status: "planned"
      });
    }
  };

  const order = () =>
    useStoryboardStore.getState().boards[BOARD]?.shots.map((s) => s.id);

  it("moves a shot later and re-stamps index to match order", () => {
    seedThree();
    useStoryboardStore.getState().nudgeShot(BOARD, "s0", "down");

    expect(order()).toEqual(["s1", "s0", "s2"]);
    const shots = useStoryboardStore.getState().boards[BOARD]?.shots;
    expect(shots?.map((s) => s.index)).toEqual([0, 1, 2]);
  });

  it("moves a shot earlier", () => {
    seedThree();
    useStoryboardStore.getState().nudgeShot(BOARD, "s2", "up");
    expect(order()).toEqual(["s0", "s2", "s1"]);
  });

  it("is a no-op at the ends", () => {
    seedThree();
    const store = useStoryboardStore.getState();
    store.nudgeShot(BOARD, "s0", "up");
    store.nudgeShot(BOARD, "s2", "down");
    expect(order()).toEqual(["s0", "s1", "s2"]);
  });
});

describe("addShot", () => {
  it("appends a blank planned shot at the end and selects it", () => {
    seed();
    const id = useStoryboardStore.getState().addShot(BOARD);

    const board = useStoryboardStore.getState().boards[BOARD];
    expect(id).not.toBeNull();
    expect(board?.shots.map((s) => s.id)).toEqual([SHOT, id]);
    expect(board?.shots[1]).toMatchObject({
      index: 1,
      action: "",
      status: "planned"
    });
    expect(board?.activeShotId).toBe(id);
  });

  // Study 11: on a board with scenes, "Add shot" opened a second, nameless
  // "Scene 2" header for the blank shot.
  it("ends the last scene on a board whose shots have scenes", () => {
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD);
    store.upsertShot(BOARD, {
      type: "shot",
      id: "a",
      index: 0,
      action: "first",
      status: "planned",
      scene_id: "scene-1"
    });
    store.upsertShot(BOARD, {
      type: "shot",
      id: "b",
      index: 1,
      action: "second",
      status: "planned",
      scene_id: "scene-2"
    });
    const id = store.addShot(BOARD);

    const added = useStoryboardStore
      .getState()
      .boards[BOARD]?.shots.find((s) => s.id === id);
    expect(added?.scene_id).toBe("scene-2");
  });

  it("returns null for a board the store does not carry", () => {
    expect(useStoryboardStore.getState().addShot("no-such-board")).toBeNull();
  });

  it("is one undo step", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.addShot(BOARD);
    store.undo(BOARD);
    expect(
      useStoryboardStore.getState().boards[BOARD]?.shots.map((s) => s.id)
    ).toEqual([SHOT]);
  });
});

describe("setShotClip / acceptClipVersion", () => {
  it("accumulates takes and switches between them", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.setShotClip(BOARD, SHOT, video(1));
    store.setShotClip(BOARD, SHOT, video(2));

    let shot = getShot();
    expect(shot?.clip).toEqual(video(2));
    expect(shot?.clip_versions).toEqual([video(1), video(2)]);

    store.acceptClipVersion(BOARD, SHOT, 0);
    shot = getShot();
    expect(shot?.clip).toEqual(video(1));
    expect(shot?.clip_versions).toEqual([video(1), video(2)]);
  });
});

describe("undo/redo", () => {
  const board = () => useStoryboardStore.getState().boards[BOARD];
  const seedShots = (): void => {
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD);
    for (let i = 0; i < 3; i++) {
      store.upsertShot(BOARD, {
        type: "shot",
        id: `s${i}`,
        index: i,
        action: `shot ${i}`,
        status: "planned"
      });
    }
  };

  it("undoes and redoes a shot removal", () => {
    seedShots();
    const store = useStoryboardStore.getState();
    store.removeShot(BOARD, "s1");
    expect(board()?.shots.map((s) => s.id)).toEqual(["s0", "s2"]);

    store.undo(BOARD);
    expect(board()?.shots.map((s) => s.id)).toEqual(["s0", "s1", "s2"]);

    store.redo(BOARD);
    expect(board()?.shots.map((s) => s.id)).toEqual(["s0", "s2"]);
  });

  it("keeps selection and shot status live across undo", () => {
    seedShots();
    const store = useStoryboardStore.getState();
    // A tracked content edit, then transient changes that must survive undo.
    store.updateShot(BOARD, "s0", { action: "revised" });
    store.selectShot(BOARD, "s2");
    store.setShotStatus(BOARD, "s0", "keyframe_ready");

    store.undo(BOARD);
    const b = board();
    // Content reverts…
    expect(b?.shots.find((s) => s.id === "s0")?.action).toBe("shot 0");
    // …but selection and generation status stay where they are now.
    expect(b?.activeShotId).toBe("s2");
    expect(b?.shots.find((s) => s.id === "s0")?.status).toBe("keyframe_ready");
  });

  it("does not record selection or status as undo steps", () => {
    seedShots();
    const store = useStoryboardStore.getState();
    const before =
      useStoryboardStore.getState().history[BOARD]?.past.length ?? 0;
    store.selectShot(BOARD, "s1");
    store.setShotStatus(BOARD, "s1", "keyframe_generating");
    const after =
      useStoryboardStore.getState().history[BOARD]?.past.length ?? 0;
    expect(after).toBe(before);
  });

  it("folds rapid edits to one shot field into a single undo step", () => {
    seedShots();
    const store = useStoryboardStore.getState();
    store.updateShot(BOARD, "s0", { action: "a" });
    store.updateShot(BOARD, "s0", { action: "ab" });
    store.updateShot(BOARD, "s0", { action: "abc" });

    store.undo(BOARD);
    expect(board()?.shots.find((s) => s.id === "s0")?.action).toBe("shot 0");
  });

  it("keeps an external shot addition through undo and redo", () => {
    seedShots();
    const store = useStoryboardStore.getState();
    store.updateShot(BOARD, "s0", { action: "mine" });
    store.updateShot(BOARD, "s1", { action: "mine too" });
    store.undo(BOARD);

    const before = board();
    expect(before).toBeDefined();
    store.applyMerged(BOARD, {
      ...before!,
      shots: [
        {
          type: "shot",
          id: "agent-shot",
          index: 0,
          action: "agent shot",
          status: "planned"
        },
        ...before!.shots
      ]
    });

    store.undo(BOARD);
    expect(board()?.shots.map((shot) => shot.id)).toContain("agent-shot");
    store.redo(BOARD);
    expect(board()?.shots.map((shot) => shot.id)).toContain("agent-shot");
    store.redo(BOARD);
    expect(board()?.shots.find((shot) => shot.id === "s1")?.action).toBe(
      "mine too"
    );
    expect(board()?.shots.map((shot) => shot.id)).toContain("agent-shot");
  });

  it("rebases an insertion without overwriting local reorder and deletion history", () => {
    seedShots();
    const store = useStoryboardStore.getState();
    store.reorderShots(BOARD, ["s2", "s0", "s1"]);
    store.removeShot(BOARD, "s1");

    const before = board();
    expect(before).toBeDefined();
    store.applyMerged(BOARD, {
      ...before!,
      shots: [
        {
          type: "shot",
          id: "agent-shot",
          index: 0,
          action: "agent shot",
          status: "planned"
        },
        ...before!.shots
      ]
    });

    store.undo(BOARD);
    expect(board()?.shots.map((shot) => shot.id)).toEqual([
      "agent-shot",
      "s2",
      "s0",
      "s1"
    ]);
    expect(board()?.shots.map((shot) => shot.index)).toEqual([0, 1, 2, 3]);

    store.redo(BOARD);
    expect(board()?.shots.map((shot) => shot.id)).toEqual([
      "agent-shot",
      "s2",
      "s0"
    ]);
    expect(board()?.shots.map((shot) => shot.index)).toEqual([0, 1, 2]);
  });

  it("selectShot is idempotent, and null clears the selection", () => {
    seedShots();
    const store = useStoryboardStore.getState();
    store.selectShot(BOARD, "s1");
    expect(board()?.activeShotId).toBe("s1");

    // Programmatic re-select (focus jump, agent bridge) must not toggle.
    store.selectShot(BOARD, "s1");
    expect(board()?.activeShotId).toBe("s1");

    store.selectShot(BOARD, null);
    expect(board()?.activeShotId).toBeNull();
  });

  it("removeBoard drops the board's history", () => {
    seedShots();
    expect(
      useStoryboardStore.getState().history[BOARD]?.past.length
    ).toBeGreaterThan(0);
    useStoryboardStore.getState().removeBoard(BOARD);
    expect(useStoryboardStore.getState().history[BOARD]).toBeUndefined();
  });
});

describe("removeBoard cleanup", () => {
  it("clears a lingering server revision even when no board exists", () => {
    const store = useStoryboardStore.getState();
    // Autosave can set the CAS token before loadBoard ever runs.
    store.setServerRevision(BOARD, "rev-1");
    expect(useStoryboardStore.getState().serverRevisions[BOARD]).toBe("rev-1");

    store.removeBoard(BOARD);
    expect(
      useStoryboardStore.getState().serverRevisions[BOARD]
    ).toBeUndefined();
  });
});

describe("undo selection safety", () => {
  it("clears activeShotId when undo removes the selected shot", () => {
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD);
    // upsertShot is tracked, so its checkpoint predates the shot's existence.
    store.upsertShot(BOARD, {
      type: "shot",
      id: "s0",
      index: 0,
      action: "shot 0",
      status: "planned"
    });
    store.selectShot(BOARD, "s0");
    expect(useStoryboardStore.getState().boards[BOARD]?.activeShotId).toBe(
      "s0"
    );

    // Undo the creation of the selected shot: the selection must not dangle.
    store.undo(BOARD);
    const board = useStoryboardStore.getState().boards[BOARD];
    expect(board?.shots).toHaveLength(0);
    expect(board?.activeShotId).toBeNull();
  });
});

describe("setScreenplay", () => {
  const play = (extra: Record<string, unknown> = {}) => ({
    type: "shot" as const,
    id: "sp-shot-1",
    index: 0,
    action: "A lighthouse at dusk",
    status: "planned" as const,
    ...extra
  });

  it("keeps rendered stills and takes when a revised screenplay edits another shot", () => {
    const store = useStoryboardStore.getState();
    const screenplay = {
      type: "screenplay" as const,
      id: "sp-1",
      title: "Two shots",
      shots: [play(), play({ id: "sp-shot-2", index: 1, action: "The keeper" })]
    };
    store.setScreenplay(BOARD, screenplay);
    store.setShotKeyframe(BOARD, "sp-shot-1", image(1));
    store.setShotKeyframe(BOARD, "sp-shot-1", image(2));
    store.acceptKeyframeVersion(BOARD, "sp-shot-1", 0);
    store.setShotClip(BOARD, "sp-shot-1", video(1));
    store.setShotClip(BOARD, "sp-shot-1", video(2));
    store.acceptClipVersion(BOARD, "sp-shot-1", 0);
    store.setShotStatus(BOARD, "sp-shot-1", "rendered");
    const rendered = useStoryboardStore.getState().boards[BOARD]?.shots[0];

    store.setScreenplay(BOARD, {
      ...screenplay,
      shots: [
        screenplay.shots[0],
        { ...screenplay.shots[1], action: "The keeper waves" }
      ]
    });

    const board = useStoryboardStore.getState().boards[BOARD];
    expect(board?.shots[0]).toEqual(rendered);
    expect(board?.shots[1].action).toBe("The keeper waves");
    expect(board?.shots[0].keyframe_versions).toEqual([image(1), image(2)]);
    expect(board?.shots[0].clip_versions).toEqual([video(1), video(2)]);
  });

  it("keeps newer renders and selections over stale screenplay media", () => {
    const store = useStoryboardStore.getState();
    const screenplay = {
      type: "screenplay" as const,
      id: "sp-1",
      title: "One shot",
      shots: [play({ keyframe: image(1), keyframe_versions: [image(1)] })]
    };
    store.setScreenplay(BOARD, screenplay);
    store.setShotKeyframe(BOARD, "sp-shot-1", image(2));
    store.setShotStatus(BOARD, "sp-shot-1", "keyframe_ready");
    store.setScreenplay(BOARD, screenplay);
    const shot = useStoryboardStore.getState().boards[BOARD]?.shots[0];
    expect(shot?.keyframe).toEqual(image(2));
    expect(shot?.keyframe_versions).toEqual([image(1), image(2)]);
    expect(shot?.status).toBe("keyframe_ready");

    store.removeKeyframeVersion(BOARD, "sp-shot-1", 1);
    store.removeKeyframeVersion(BOARD, "sp-shot-1", 0);
    store.setScreenplay(BOARD, screenplay);
    expect(
      useStoryboardStore.getState().boards[BOARD]?.shots[0].keyframe
    ).toBeNull();
  });

  it("retains a render in progress and attaches its result after the screenplay edit", () => {
    const store = useStoryboardStore.getState();
    const screenplay = {
      type: "screenplay" as const,
      id: "sp-1",
      title: "One shot",
      shots: [play()]
    };
    store.setScreenplay(BOARD, screenplay);
    store.setShotStatus(BOARD, "sp-shot-1", "keyframe_generating");
    store.setScreenplay(BOARD, { ...screenplay, title: "New title" });
    expect(useStoryboardStore.getState().boards[BOARD]?.shots[0].status).toBe(
      "keyframe_generating"
    );
    store.setShotKeyframe(BOARD, "sp-shot-1", image(1));
    expect(
      useStoryboardStore.getState().boards[BOARD]?.shots[0].keyframe
    ).toEqual(image(1));
  });

  it("does not transfer media to new shot ids when replacing the screenplay", () => {
    const store = useStoryboardStore.getState();
    seed();
    store.setShotKeyframe(BOARD, SHOT, image(1));
    store.setScreenplay(BOARD, {
      type: "screenplay",
      id: "sp-2",
      title: "New direction",
      shots: [play()]
    });
    expect(useStoryboardStore.getState().boards[BOARD]?.shots).toEqual([
      play()
    ]);
  });

  it("takes brief, style and shots from the screenplay", () => {
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD);
    store.setScreenplay(BOARD, {
      type: "screenplay",
      id: "sp-1",
      title: "Lighthouse Dawn",
      brief: "A keeper's last night",
      style_bible: "noir, high contrast",
      shots: [play({ duration_seconds: 4 })]
    });

    const board = useStoryboardStore.getState().boards[BOARD];
    expect(board?.brief).toBe("A keeper's last night");
    expect(board?.style).toBe("noir, high contrast");
    expect(board?.title).toBe("Lighthouse Dawn");
    expect(board?.shots[0].duration_seconds).toBe(4);
  });

  it("casts the screenplay's entity_ids on the board", () => {
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD);
    store.setScreenplay(BOARD, {
      type: "screenplay",
      id: "sp-1",
      title: "Four Dogs",
      entity_ids: ["ent-buddy", "ent-winston"],
      shots: [play()]
    });

    // `entityIds` is what seasons each shot prompt — a screenplay that names
    // its cast and leaves the board empty generates the entities out.
    expect(useStoryboardStore.getState().boards[BOARD]?.entityIds).toEqual([
      "ent-buddy",
      "ent-winston"
    ]);
  });

  it("keeps the board's cast when the screenplay names none", () => {
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD);
    store.setEntityIds(BOARD, ["ent-buddy"]);
    store.setScreenplay(BOARD, {
      type: "screenplay",
      id: "sp-1",
      title: "T",
      shots: [play()]
    });

    expect(useStoryboardStore.getState().boards[BOARD]?.entityIds).toEqual([
      "ent-buddy"
    ]);
  });

  it("fills an empty brief from the logline but never overwrites one", () => {
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD);
    store.setScreenplay(BOARD, {
      type: "screenplay",
      id: "sp-1",
      title: "T",
      logline: "The light goes dark",
      shots: [play()]
    });
    expect(useStoryboardStore.getState().boards[BOARD]?.brief).toBe(
      "The light goes dark"
    );

    store.setBrief(BOARD, "My own brief");
    store.setScreenplay(BOARD, {
      type: "screenplay",
      id: "sp-2",
      title: "T",
      logline: "A different logline",
      shots: [play()]
    });
    expect(useStoryboardStore.getState().boards[BOARD]?.brief).toBe(
      "My own brief"
    );
  });
});

describe("applyTextEdit", () => {
  const edit = (action: string) => ({
    screenplay: null,
    shots: [{ type: "shot" as const, id: SHOT, index: 0, action, status: "planned" as const }],
    brief: "A brief",
    style: "",
    entityIds: [],
    aspectRatio: "16:9",
    genre: "",
    look_preset_ids: []
  });

  it("writes the parts the text owns and keeps the rest of the board", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.setTitle(BOARD, "Kept title");
    store.applyTextEdit(BOARD, edit("Typed in the text"));
    const board = useStoryboardStore.getState().boards[BOARD];
    expect(board?.shots[0].action).toBe("Typed in the text");
    expect(board?.brief).toBe("A brief");
    expect(board?.title).toBe("Kept title");
  });

  it("folds consecutive text edits into one undo step", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.applyTextEdit(BOARD, edit("T"));
    store.applyTextEdit(BOARD, edit("Ty"));
    store.applyTextEdit(BOARD, edit("Typed"));
    store.undo(BOARD);
    expect(getShot()?.action).toBe("test shot");
  });
});

// ── Ordering contract (PRD § 7.7.3) ─────────────────────────────────────────

const SCENE_BOARD = "board-scenes";

const sceneShot = (id: string, index: number, sceneId?: string): Shot => {
  const shot: Shot = {
    type: "shot",
    id,
    index,
    action: `shot ${id}`,
    status: "planned"
  };
  if (sceneId) {
    shot.scene_id = sceneId;
  }
  return shot;
};

const sceneOf = (id: string, slugline: string): Scene => ({
  type: "scene",
  id,
  slugline
});

/** Three scenes, five shots: sc-a [a1 a2], sc-b [b1 b2], sc-c [c1]. */
const seedScenes = (): void => {
  const scenes = [
    sceneOf("sc-a", "INT. FLAT"),
    sceneOf("sc-b", "EXT. STREET"),
    sceneOf("sc-c", "INT. CAR")
  ];
  const shots = [
    sceneShot("a1", 0, "sc-a"),
    sceneShot("a2", 1, "sc-a"),
    sceneShot("b1", 2, "sc-b"),
    sceneShot("b2", 3, "sc-b"),
    sceneShot("c1", 4, "sc-c")
  ];
  useStoryboardStore.getState().loadBoard(SCENE_BOARD, {
    screenplay: {
      type: "screenplay",
      id: "play-1",
      title: "Fixture",
      shots,
      scenes
    },
    shots,
    title: "Fixture",
    brief: "",
    style: "",
    entityIds: [],
    aspectRatio: "16:9",
    setupStage: "done",
    genre: "",
    directorModel: null,
    imageModel: null,
    videoModel: null,
    activeShotId: null,
    timelineId: null
  });
};

/** Three legacy shots with no `scene_id` and no scenes. */
const seedLegacy = (): void => {
  const shots = [sceneShot("s0", 0), sceneShot("s1", 1), sceneShot("s2", 2)];
  useStoryboardStore.getState().loadBoard(SCENE_BOARD, {
    screenplay: null,
    shots,
    title: "Legacy",
    brief: "",
    style: "",
    entityIds: [],
    aspectRatio: "16:9",
    setupStage: "done",
    genre: "",
    directorModel: null,
    imageModel: null,
    videoModel: null,
    activeShotId: null,
    timelineId: null
  });
};

const sceneBoard = () => useStoryboardStore.getState().boards[SCENE_BOARD];

/** The document fields a structural operation is allowed to move. */
const shape = () => ({
  shots: sceneBoard()?.shots.map((s) => ({
    id: s.id,
    index: s.index,
    scene: s.scene_id ?? null
  })),
  scenes: sceneBoard()?.screenplay?.scenes?.map((s) => ({
    id: s.id,
    slugline: s.slugline,
    lighting: s.lighting ?? null
  }))
});

const undoDepth = (): number =>
  useStoryboardStore.getState().history[SCENE_BOARD]?.past.length ?? 0;

/** The ordering invariant: `0..n-1`, and every scene one unbroken run. */
const expectOrdered = (): void => {
  const shots = sceneBoard()?.shots ?? [];
  expect(shots.map((s) => s.index)).toEqual(shots.map((_, i) => i));
  expect(scenesAreContiguous(shots)).toBe(true);
};

afterEach(() => {
  useStoryboardStore.getState().removeBoard(SCENE_BOARD);
});

describe("structural operations", () => {
  const operations: Array<[string, () => void]> = [
    [
      "moveShot",
      () => useStoryboardStore.getState().moveShot(SCENE_BOARD, "a1", "sc-c", 0)
    ],
    [
      "insertShot",
      () => useStoryboardStore.getState().insertShot(SCENE_BOARD, "b1")
    ],
    [
      "duplicateShot",
      () => useStoryboardStore.getState().duplicateShot(SCENE_BOARD, "a1")
    ],
    [
      "removeShot",
      () => useStoryboardStore.getState().removeShot(SCENE_BOARD, "b1")
    ],
    [
      "reorderShots",
      () =>
        useStoryboardStore
          .getState()
          .reorderShots(SCENE_BOARD, ["a2", "a1", "b1", "b2", "c1"])
    ],
    [
      "updateScene",
      () =>
        useStoryboardStore
          .getState()
          .updateScene(SCENE_BOARD, "sc-b", { lighting: "sodium" })
    ],
    [
      "createScene",
      () => useStoryboardStore.getState().createScene(SCENE_BOARD, "sc-a")
    ],
    [
      "mergeSceneIntoPrevious",
      () =>
        useStoryboardStore
          .getState()
          .mergeSceneIntoPrevious(SCENE_BOARD, "sc-b")
    ]
  ];

  it.each(operations)(
    "%s reindexes and keeps scenes contiguous",
    (_name, run) => {
      seedScenes();
      run();
      expectOrdered();
    }
  );

  it.each(operations)("%s is exactly one undo entry", (_name, run) => {
    seedScenes();
    const before = shape();
    expect(undoDepth()).toBe(0);

    run();
    expect(shape()).not.toEqual(before);
    expect(undoDepth()).toBe(1);

    useStoryboardStore.getState().undo(SCENE_BOARD);
    expect(shape()).toEqual(before);
    expect(undoDepth()).toBe(0);
  });
});

describe("moveShot", () => {
  it("moves a shot into another scene at the given position", () => {
    seedScenes();
    useStoryboardStore.getState().moveShot(SCENE_BOARD, "a1", "sc-b", 1);

    expect(sceneBoard()?.shots.map((s) => s.id)).toEqual([
      "a2",
      "b1",
      "a1",
      "b2",
      "c1"
    ]);
    expect(sceneBoard()?.shots.find((s) => s.id === "a1")?.scene_id).toBe(
      "sc-b"
    );
    expectOrdered();
  });

  it("clamps a position past the end of the target scene", () => {
    seedScenes();
    useStoryboardStore.getState().moveShot(SCENE_BOARD, "c1", "sc-a", 99);

    expect(sceneBoard()?.shots.map((s) => s.id)).toEqual([
      "a1",
      "a2",
      "c1",
      "b1",
      "b2"
    ]);
    expectOrdered();
  });

  it("reorders within a scene without touching the others", () => {
    seedScenes();
    useStoryboardStore.getState().moveShot(SCENE_BOARD, "b2", "sc-b", 0);

    expect(sceneBoard()?.shots.map((s) => s.id)).toEqual([
      "a1",
      "a2",
      "b2",
      "b1",
      "c1"
    ]);
  });

  it("drops the scene its last shot leaves", () => {
    seedScenes();
    useStoryboardStore.getState().moveShot(SCENE_BOARD, "c1", "sc-a", 0);

    expect(sceneBoard()?.screenplay?.scenes?.map((s) => s.id)).toEqual([
      "sc-a",
      "sc-b"
    ]);
  });

  it("ignores a shot the board does not carry", () => {
    seedScenes();
    useStoryboardStore.getState().moveShot(SCENE_BOARD, "ghost", "sc-a", 0);
    expect(undoDepth()).toBe(0);
  });
});

describe("legacy boards", () => {
  it("renders unscened shots under the implicit header", () => {
    seedLegacy();
    const groups = sceneOrder(
      sceneBoard()?.shots ?? [],
      sceneBoard()?.screenplay?.scenes
    );

    expect(groups).toHaveLength(1);
    expect(groups[0].sceneId).toBeNull();
    expect(groups[0].shots.map((s) => s.id)).toEqual(["s0", "s1", "s2"]);
  });

  it("assigns every unscened shot to one new scene on the first move", () => {
    seedLegacy();
    useStoryboardStore.getState().moveShot(SCENE_BOARD, "s2", null, 0);

    const shots = sceneBoard()?.shots ?? [];
    const sceneIds = new Set(shots.map((s) => s.scene_id));
    expect(sceneIds.size).toBe(1);
    expect([...sceneIds][0]).toBeDefined();
    expect(sceneBoard()?.screenplay?.scenes).toHaveLength(1);
    expect(shots.map((s) => s.id)).toEqual(["s2", "s0", "s1"]);
    expectOrdered();
  });

  it("assigns them in index order when a new scene is created", () => {
    seedLegacy();
    const created = useStoryboardStore.getState().createScene(SCENE_BOARD);

    const shots = sceneBoard()?.shots ?? [];
    const legacyScene = shots[0].scene_id;
    expect(shots.slice(0, 3).map((s) => s.id)).toEqual(["s0", "s1", "s2"]);
    expect(shots.slice(0, 3).every((s) => s.scene_id === legacyScene)).toBe(
      true
    );
    expect(shots[3].scene_id).toBe(created);
    expect(sceneBoard()?.screenplay?.scenes).toHaveLength(2);
  });

  it("does not materialize a scene for a non-scene operation", () => {
    seedLegacy();
    useStoryboardStore.getState().insertShot(SCENE_BOARD, "s0");

    expect(sceneBoard()?.screenplay).toBeNull();
    expect(sceneBoard()?.shots.every((s) => !s.scene_id)).toBe(true);
  });
});

describe("insertShot", () => {
  it("inserts a blank shot after the source, in its scene", () => {
    seedScenes();
    const id = useStoryboardStore.getState().insertShot(SCENE_BOARD, "b1");

    const shots = sceneBoard()?.shots ?? [];
    expect(shots.map((s) => s.id)).toEqual(["a1", "a2", "b1", id, "b2", "c1"]);
    expect(shots[3]).toMatchObject({
      action: "",
      status: "planned",
      scene_id: "sc-b"
    });
    expect(sceneBoard()?.activeShotId).toBe(id);
  });

  it("appends when no shot is named", () => {
    seedScenes();
    const id = useStoryboardStore.getState().insertShot(SCENE_BOARD);
    expect(sceneBoard()?.shots.at(-1)?.id).toBe(id);
  });
});

describe("duplicateShot", () => {
  it("copies the direction and media but not the script link", () => {
    seedScenes();
    const store = useStoryboardStore.getState();
    store.updateShot(SCENE_BOARD, "a1", {
      dialogue: "Say it again",
      notes: "hold the beat",
      duration_seconds: 4,
      duration_source: "audio",
      entity_ids: ["e-marta"],
      keyframe: image(1),
      keyframe_versions: [image(1), image(2)],
      script_line_ids: ["line-1"],
      script_text_snapshot: "Say it again",
      covered_by: { shot_id: "b1", start_seconds: 0 }
    });

    const id = store.duplicateShot(SCENE_BOARD, "a1");
    const shots = sceneBoard()?.shots ?? [];
    const copy = shots.find((s) => s.id === id);

    expect(shots.map((s) => s.id)).toEqual(["a1", id, "a2", "b1", "b2", "c1"]);
    expect(copy).toMatchObject({
      action: "shot a1",
      dialogue: "Say it again",
      notes: "hold the beat",
      duration_seconds: 4,
      duration_source: "manual",
      entity_ids: ["e-marta"],
      scene_id: "sc-a",
      status: "planned"
    });
    expect(copy?.keyframe).toEqual(image(1));
    expect(copy?.keyframe_versions).toEqual([image(1), image(2)]);
    expect(copy?.script_line_ids).toBeUndefined();
    expect(copy?.script_text_snapshot).toBeUndefined();
    expect(copy?.covered_by).toBeUndefined();
    // The source keeps its link.
    expect(shots.find((s) => s.id === "a1")?.script_line_ids).toEqual([
      "line-1"
    ]);
  });

  it("returns null for a shot the board does not carry", () => {
    seedScenes();
    expect(
      useStoryboardStore.getState().duplicateShot(SCENE_BOARD, "ghost")
    ).toBeNull();
  });
});

describe("reorderShots", () => {
  it("refuses an order that splits a scene", () => {
    seedScenes();
    const before = shape();

    useStoryboardStore
      .getState()
      .reorderShots(SCENE_BOARD, ["a1", "b1", "a2", "b2", "c1"]);

    expect(shape()).toEqual(before);
    expect(undoDepth()).toBe(0);
  });

  it("accepts an order that keeps every scene whole", () => {
    seedScenes();
    useStoryboardStore
      .getState()
      .reorderShots(SCENE_BOARD, ["c1", "b1", "b2", "a1", "a2"]);

    expect(sceneBoard()?.shots.map((s) => s.id)).toEqual([
      "c1",
      "b1",
      "b2",
      "a1",
      "a2"
    ]);
    expectOrdered();
  });
});

describe("scene operations", () => {
  it("updateScene patches the slugline and lighting", () => {
    seedScenes();
    useStoryboardStore.getState().updateScene(SCENE_BOARD, "sc-b", {
      slugline: "EXT. PIER",
      lighting: "dusk"
    });

    expect(
      sceneBoard()?.screenplay?.scenes?.find((s) => s.id === "sc-b")
    ).toMatchObject({ slugline: "EXT. PIER", lighting: "dusk" });
  });

  it("updateScene ignores a scene the board does not carry", () => {
    seedScenes();
    useStoryboardStore
      .getState()
      .updateScene(SCENE_BOARD, "sc-gone", { slugline: "X" });
    expect(undoDepth()).toBe(0);
  });

  it("createScene lands after the named scene with one blank shot", () => {
    seedScenes();
    const id = useStoryboardStore.getState().createScene(SCENE_BOARD, "sc-a");

    const shots = sceneBoard()?.shots ?? [];
    expect(shots.map((s) => s.scene_id)).toEqual([
      "sc-a",
      "sc-a",
      id,
      "sc-b",
      "sc-b",
      "sc-c"
    ]);
    expect(shots[2]).toMatchObject({ action: "", status: "planned" });
    expect(sceneBoard()?.activeShotId).toBe(shots[2].id);
    expectOrdered();
  });

  it("mergeSceneIntoPrevious folds shots up and drops the scene", () => {
    seedScenes();
    useStoryboardStore.getState().mergeSceneIntoPrevious(SCENE_BOARD, "sc-b");

    expect(sceneBoard()?.shots.map((s) => s.scene_id)).toEqual([
      "sc-a",
      "sc-a",
      "sc-a",
      "sc-a",
      "sc-c"
    ]);
    expect(sceneBoard()?.screenplay?.scenes?.map((s) => s.id)).toEqual([
      "sc-a",
      "sc-c"
    ]);
    expectOrdered();
  });

  it("mergeSceneIntoPrevious is a no-op on the first scene", () => {
    seedScenes();
    useStoryboardStore.getState().mergeSceneIntoPrevious(SCENE_BOARD, "sc-a");
    expect(undoDepth()).toBe(0);
  });
});

describe("setStylePreset", () => {
  const entity = (
    id: string,
    kind: Entity["kind"],
    descriptor: string
  ): Entity => ({
    type: "entity",
    id,
    kind,
    name: id,
    descriptor
  });

  const ENTITIES: Entity[] = [
    entity("e-marta", "character", "a tall woman"),
    entity("e-pier", "location", "a wooden pier"),
    entity("e-noir", "style", "high-contrast noir"),
    entity("e-comic", "style", "inked comic panels")
  ];

  const seedStyled = (): void => {
    seedScenes();
    const store = useStoryboardStore.getState();
    store.setEntityIds(SCENE_BOARD, ["e-marta", "e-pier", "e-noir"]);
    // a1 excludes the board style; a2 excludes a character.
    store.updateShot(SCENE_BOARD, "a1", { entity_ids: ["e-marta", "e-pier"] });
    store.updateShot(SCENE_BOARD, "a2", { entity_ids: ["e-pier", "e-noir"] });
  };

  it("swaps the style entity and takes its descriptor", () => {
    seedStyled();
    useStoryboardStore
      .getState()
      .setStylePreset(SCENE_BOARD, "e-comic", ENTITIES);

    const board = sceneBoard();
    expect(board?.entityIds).toEqual(["e-marta", "e-pier", "e-comic"]);
    expect(board?.style).toBe("inked comic panels");
  });

  it("leaves character and location selections untouched", () => {
    seedStyled();
    useStoryboardStore
      .getState()
      .setStylePreset(SCENE_BOARD, "e-comic", ENTITIES);

    const shots = sceneBoard()?.shots ?? [];
    // The style exclusion is dropped; the character/location picks stand.
    expect(shots.find((s) => s.id === "a1")?.entity_ids).toEqual([
      "e-marta",
      "e-pier",
      "e-comic"
    ]);
    expect(shots.find((s) => s.id === "a2")?.entity_ids).toEqual([
      "e-pier",
      "e-comic"
    ]);
    // A shot with no explicit list keeps none.
    expect(shots.find((s) => s.id === "b1")?.entity_ids).toBeUndefined();
  });

  it("is one undo entry", () => {
    seedStyled();
    const store = useStoryboardStore.getState();
    const before = {
      entityIds: sceneBoard()?.entityIds,
      style: sceneBoard()?.style,
      a1: sceneBoard()?.shots.find((s) => s.id === "a1")?.entity_ids
    };
    const depth = undoDepth();

    store.setStylePreset(SCENE_BOARD, "e-comic", ENTITIES);
    expect(undoDepth()).toBe(depth + 1);

    store.undo(SCENE_BOARD);
    expect({
      entityIds: sceneBoard()?.entityIds,
      style: sceneBoard()?.style,
      a1: sceneBoard()?.shots.find((s) => s.id === "a1")?.entity_ids
    }).toEqual(before);
  });

  it("ignores an entity that is not a style", () => {
    seedStyled();
    useStoryboardStore
      .getState()
      .setStylePreset(SCENE_BOARD, "e-marta", ENTITIES);
    expect(sceneBoard()?.entityIds).toEqual(["e-marta", "e-pier", "e-noir"]);
  });
});

describe("setOneTake", () => {
  const direction = (prompt: string): OneTakeDirection => ({ prompt });
  const pastLength = (): number =>
    useStoryboardStore.getState().history[BOARD]?.past.length ?? 0;

  it("merges rapid edits, as typing makes them, into one undo step", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.setOneTake(BOARD, direction("One take."));
    store.setOneTake(BOARD, direction("One continuous take."));
    expect(store.getBoard(BOARD)?.oneTake).toEqual(
      direction("One continuous take.")
    );

    store.undo(BOARD);
    expect(store.getBoard(BOARD)?.oneTake).toBeUndefined();
    store.redo(BOARD);
    expect(store.getBoard(BOARD)?.oneTake).toEqual(
      direction("One continuous take.")
    );
  });

  it("ignores a deep-equal direction", () => {
    seed();
    const store = useStoryboardStore.getState();
    store.setOneTake(BOARD, direction("One take."));
    const before = store.getBoard(BOARD);
    const past = pastLength();

    store.setOneTake(BOARD, direction("One take."));
    expect(useStoryboardStore.getState().getBoard(BOARD)).toBe(before);
    expect(pastLength()).toBe(past);
  });
});

describe("removeShot coverage", () => {
  it("releases the shots a removed shot's clip covered", () => {
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD);
    store.upsertShot(BOARD, {
      type: "shot",
      id: "owner",
      index: 0,
      action: "owner",
      status: "rendered",
      clip: video(1)
    });
    store.upsertShot(BOARD, {
      type: "shot",
      id: "covered",
      index: 1,
      action: "covered",
      status: "rendered",
      keyframe: image(1),
      covered_by: { shot_id: "owner", start_seconds: 2, end_seconds: 4 }
    });
    store.upsertShot(BOARD, {
      type: "shot",
      id: "other",
      index: 2,
      action: "other",
      status: "rendered",
      clip: video(2),
      covered_by: { shot_id: "elsewhere" }
    });

    store.removeShot(BOARD, "owner");

    const shots = useStoryboardStore.getState().boards[BOARD]?.shots ?? [];
    const covered = shots.find((s) => s.id === "covered");
    expect(covered?.covered_by).toBeNull();
    // It has no picture now, so it reads as waiting for its own clip.
    expect(covered?.status).toBe("keyframe_ready");
    expect(shots.find((s) => s.id === "other")?.covered_by).toEqual({
      shot_id: "elsewhere"
    });
  });
});

it("stores board looks in undo history without changing shot overrides", () => {
  const store = useStoryboardStore.getState();
  store.ensureBoard("look-board");
  store.upsertShot("look-board", {
    type: "shot",
    id: "s",
    index: 0,
    action: "A lighthouse",
    status: "planned",
    look_preset_ids: ["look.bleach-bypass"]
  });
  store.setLookPresetIds("look-board", ["look.arri-alexa"]);
  expect(
    useStoryboardStore.getState().boards["look-board"].look_preset_ids
  ).toEqual(["look.arri-alexa"]);
  store.undo("look-board");
  expect(
    useStoryboardStore.getState().boards["look-board"].look_preset_ids
  ).toEqual([]);
  expect(
    useStoryboardStore.getState().boards["look-board"].shots[0].look_preset_ids
  ).toEqual(["look.bleach-bypass"]);
});

describe("acceptClipVersion coverage cleanup and legacy migration (F20)", () => {
  it("clears obsolete covered_by on former followers when selecting a standalone clip", () => {
    const store = useStoryboardStore.getState();
    const standalone: ClipVersion = {
      type: "video",
      uri: "asset://standalone-a",
      asset_id: "standalone-a",
      duration: 4
    };
    const scene: ClipVersion = {
      type: "video",
      uri: "asset://scene-ab",
      asset_id: "scene-ab",
      duration: 9,
      covers: [
        { shot_id: "owner", start_seconds: 0, end_seconds: 4 },
        { shot_id: "follower", start_seconds: 4, end_seconds: 9 }
      ]
    };
    store.ensureBoard(BOARD);
    store.upsertShot(BOARD, {
      type: "shot",
      id: "owner",
      index: 0,
      action: "owner",
      status: "rendered",
      clip: scene,
      clip_versions: [standalone, scene]
    });
    store.upsertShot(BOARD, {
      type: "shot",
      id: "follower",
      index: 1,
      action: "follower",
      status: "rendered",
      keyframe: image(1),
      covered_by: { shot_id: "owner", start_seconds: 4, end_seconds: 9 }
    });

    store.acceptClipVersion(BOARD, "owner", 0);

    const shots = useStoryboardStore.getState().boards[BOARD]?.shots ?? [];
    expect(shots.find((s) => s.id === "owner")?.clip?.asset_id).toBe(
      "standalone-a"
    );
    const follower = shots.find((s) => s.id === "follower");
    expect(follower?.covered_by).toBeNull();
    expect(follower?.status).toBe("keyframe_ready");

    // Switching back to the scene clip restores follower coverage and readiness.
    store.acceptClipVersion(BOARD, "owner", 1);
    const restoredFollower = useStoryboardStore
      .getState()
      .boards[BOARD]?.shots.find((s) => s.id === "follower");
    expect(restoredFollower?.covered_by).toEqual({
      shot_id: "owner",
      start_seconds: 4,
      end_seconds: 9
    });
    expect(restoredFollower?.status).toBe("rendered");
  });

  it("migrates and preserves a legacy scene version without covers metadata when switching takes", () => {
    const store = useStoryboardStore.getState();
    const legacyScene: ClipVersion = {
      type: "video",
      uri: "asset://legacy-scene",
      asset_id: "legacy-scene",
      duration: 9
    };
    const modernTake: ClipVersion = {
      type: "video",
      uri: "asset://modern-take",
      asset_id: "modern-take",
      duration: 10,
      covers: [
        { shot_id: "owner", start_seconds: 0, end_seconds: 5 },
        { shot_id: "follower", start_seconds: 5, end_seconds: 10 }
      ]
    };
    store.ensureBoard(BOARD);
    store.upsertShot(BOARD, {
      type: "shot",
      id: "owner",
      index: 0,
      action: "owner",
      status: "rendered",
      clip: legacyScene,
      clip_versions: [legacyScene, modernTake]
    });
    store.upsertShot(BOARD, {
      type: "shot",
      id: "follower",
      index: 1,
      action: "follower",
      status: "rendered",
      covered_by: { shot_id: "owner", start_seconds: 4, end_seconds: 9 }
    });

    // Switch away to the modern take, then switch back to the legacy scene version.
    store.acceptClipVersion(BOARD, "owner", 1);
    expect(
      useStoryboardStore
        .getState()
        .boards[BOARD]?.shots.find((s) => s.id === "follower")?.covered_by
    ).toEqual({ shot_id: "owner", start_seconds: 5, end_seconds: 10 });

    store.acceptClipVersion(BOARD, "owner", 0);
    const followerAfterBack = useStoryboardStore
      .getState()
      .boards[BOARD]?.shots.find((s) => s.id === "follower");
    expect(followerAfterBack?.covered_by).toEqual({
      shot_id: "owner",
      start_seconds: 4,
      end_seconds: 9
    });
  });
});

describe("loadBoard covered shot sole-clip guard (F26)", () => {
  it("does not reactivate an archived standalone clip on a covered shot across save and reload", () => {
    const store = useStoryboardStore.getState();
    const sceneClip: ClipVersion = {
      type: "video",
      uri: "asset://scene-ab",
      asset_id: "scene-ab",
      duration: 9,
      covers: [
        { shot_id: "owner", start_seconds: 0, end_seconds: 4 },
        { shot_id: "follower", start_seconds: 4, end_seconds: 9 }
      ]
    };
    const archivedStandalone = video(2);

    store.ensureBoard(BOARD);
    store.upsertShot(BOARD, {
      type: "shot",
      id: "owner",
      index: 0,
      action: "owner",
      status: "rendered",
      clip: video(1),
      clip_versions: [video(1), sceneClip]
    });
    store.upsertShot(BOARD, {
      type: "shot",
      id: "follower",
      index: 1,
      action: "follower",
      status: "rendered",
      clip: archivedStandalone,
      clip_versions: [archivedStandalone]
    });

    // Scene render takes over follower: clip becomes null, prior clip stays in clip_versions.
    store.acceptClipVersion(BOARD, "owner", 1);
    const beforeSave = useStoryboardStore.getState().getBoard(BOARD);
    if (!beforeSave) {
      throw new Error("Expected board before save");
    }
    const followerBeforeSave = beforeSave.shots.find(
      (s) => s.id === "follower"
    );
    expect(followerBeforeSave?.clip).toBeNull();
    expect(followerBeforeSave?.clip_versions).toEqual([archivedStandalone]);
    expect(followerBeforeSave?.covered_by).toEqual({
      shot_id: "owner",
      start_seconds: 4,
      end_seconds: 9
    });

    // Simulate save + reload through JSON serialization.
    const persisted = JSON.parse(JSON.stringify(beforeSave)) as typeof beforeSave;
    const { id: _id, updatedAt: _updatedAt, ...reloadedFields } = persisted;
    store.removeBoard(BOARD);
    store.loadBoard(BOARD, reloadedFields);

    const reloadedBoard = useStoryboardStore.getState().getBoard(BOARD);
    const reloadedFollower = reloadedBoard?.shots.find(
      (s) => s.id === "follower"
    );
    expect(reloadedFollower?.clip).toBeNull();
    expect(reloadedFollower?.clip_versions).toEqual([archivedStandalone]);
    expect(reloadedFollower?.covered_by).toEqual({
      shot_id: "owner",
      start_seconds: 4,
      end_seconds: 9
    });
    // Playback/assembly must still resolve the scene clip coverage window, not the archive.
    expect(shotSources(reloadedBoard?.shots ?? []).get("follower")).toMatchObject(
      {
        assetId: "scene-ab",
        sourceShotId: "owner",
        inPointMs: 4000,
        availableMs: 5000
      }
    );
  });
});

describe("loadBoard legacy sole-clip fallback guard and waits_for_pick (F9)", () => {
  const reloadShot = (shot: Shot): Shot | undefined => {
    const store = useStoryboardStore.getState();
    store.removeBoard(BOARD);
    store.loadBoard(BOARD, {
      screenplay: null,
      shots: [shot],
      title: "Board",
      brief: "",
      style: "",
      entityIds: [],
      aspectRatio: "16:9",
      setupStage: "done",
      genre: "",
      directorModel: null,
      imageModel: null,
      videoModel: null,
      activeShotId: null,
      timelineId: null
    });
    return useStoryboardStore
      .getState()
      .getBoard(BOARD)
      ?.shots.find((candidate) => candidate.id === shot.id);
  };

  it("never auto-selects a sole inactive take, scene candidate, composed clip, or waits_for_pick clip on reload", () => {
    const inactiveTake = reloadShot({
      type: "shot",
      id: "shot-take",
      index: 0,
      action: "a",
      status: "keyframe_ready",
      keyframe: image(1),
      clip: null,
      clip_versions: [
        {
          type: "video",
          uri: "asset://take-2",
          asset_id: "take-2",
          take: {
            id: "t2",
            from_asset_id: "take-1",
            note_ids: [],
            direction: "slower"
          },
          waits_for_pick: true
        }
      ]
    });
    expect(inactiveTake?.clip ?? null).toBeNull();
    expect(inactiveTake?.status).toBe("keyframe_ready");

    const takeWithoutFlag = reloadShot({
      type: "shot",
      id: "shot-take-meta",
      index: 0,
      action: "a",
      status: "keyframe_ready",
      keyframe: image(1),
      clip: null,
      clip_versions: [
        {
          type: "video",
          uri: "asset://take-legacy-meta",
          asset_id: "take-legacy-meta",
          take: {
            id: "t3",
            from_asset_id: "take-1",
            note_ids: [],
            direction: "tighter"
          }
        }
      ]
    });
    expect(takeWithoutFlag?.clip ?? null).toBeNull();
    expect(takeWithoutFlag?.status).toBe("keyframe_ready");

    const staleSceneCandidate = reloadShot({
      type: "shot",
      id: "shot-scene",
      index: 0,
      action: "a",
      status: "keyframe_ready",
      keyframe: image(1),
      clip: null,
      clip_versions: [
        {
          type: "video",
          uri: "asset://scene-stale",
          asset_id: "scene-stale",
          covers: [
            { shot_id: "shot-scene", start_seconds: 0, end_seconds: 4 },
            { shot_id: "shot-next", start_seconds: 4, end_seconds: 8 }
          ],
          waits_for_pick: true
        }
      ]
    });
    expect(staleSceneCandidate?.clip ?? null).toBeNull();
    expect(staleSceneCandidate?.status).toBe("keyframe_ready");

    const composedCandidate = reloadShot({
      type: "shot",
      id: "shot-composed",
      index: 0,
      action: "a",
      status: "keyframe_ready",
      keyframe: image(1),
      clip: null,
      clip_versions: [
        {
          type: "video",
          uri: "asset://composed-1",
          asset_id: "composed-1",
          composed_from: { base_asset_id: "base-1", edit_ids: ["e1"] }
        }
      ]
    });
    expect(composedCandidate?.clip ?? null).toBeNull();
    expect(composedCandidate?.status).toBe("keyframe_ready");

    const explicitWaitFlag = reloadShot({
      type: "shot",
      id: "shot-wait",
      index: 0,
      action: "a",
      status: "planned",
      clip: null,
      clip_versions: [
        {
          type: "video",
          uri: "asset://waiting-1",
          asset_id: "waiting-1",
          waits_for_pick: true
        }
      ]
    });
    expect(explicitWaitFlag?.clip ?? null).toBeNull();
    expect(explicitWaitFlag?.status).toBe("planned");
  });

  it("still restores a genuine legacy sole clip with no take/covers/composed_from/waits_for_pick metadata", () => {
    const restored = reloadShot({
      type: "shot",
      id: "shot-legacy",
      index: 0,
      action: "a",
      status: "keyframe_ready",
      keyframe: image(1),
      clip: null,
      clip_versions: [video(1)]
    });
    expect(restored?.clip?.asset_id).toBe("vid-1");
    expect(restored?.status).toBe("rendered");
  });

  it("strips waits_for_pick when a clip is explicitly selected via acceptClipVersion or setShotClip", () => {
    const store = useStoryboardStore.getState();
    const waitingTake: ClipVersion = {
      type: "video",
      uri: "asset://waiting-take",
      asset_id: "waiting-take",
      waits_for_pick: true
    };
    store.ensureBoard(BOARD);
    store.upsertShot(BOARD, {
      type: "shot",
      id: SHOT,
      index: 0,
      action: "test",
      status: "keyframe_ready",
      clip: null,
      clip_versions: [waitingTake]
    });

    store.acceptClipVersion(BOARD, SHOT, 0);
    expect(getShot()?.clip?.asset_id).toBe("waiting-take");
    expect(getShot()?.clip?.waits_for_pick).toBeUndefined();
    expect(getShot()?.clip_versions?.[0]?.waits_for_pick).toBeUndefined();

    const waitingDirect: ClipVersion = {
      type: "video",
      uri: "asset://waiting-direct",
      asset_id: "waiting-direct",
      waits_for_pick: true
    };
    store.setShotClip(BOARD, SHOT, waitingDirect);
    expect(getShot()?.clip?.asset_id).toBe("waiting-direct");
    expect(getShot()?.clip?.waits_for_pick).toBeUndefined();
    expect(
      getShot()?.clip_versions?.find((v) => v.asset_id === "waiting-direct")
        ?.waits_for_pick
    ).toBeUndefined();
  });
});

describe("withLiveTransient clip_edits reconciliation defense-in-depth (F19)", () => {
  it("prefers the snapshot edit over a diverged live edit while preserving unrelated live edits", () => {
    const store = useStoryboardStore.getState();
    const keptEdit: ClipEdit = {
      id: "edit-1",
      base_asset_id: "base",
      start_seconds: 1,
      end_seconds: 3,
      frame_seconds: 1.5,
      comment: "remove cup",
      marks: [],
      status: "kept",
      result_asset_id: "res-1",
      created_by: "user"
    };
    const composedClip: ClipVersion = {
      type: "video",
      uri: "asset://composed-1",
      asset_id: "composed-1",
      duration: 10,
      composed_from: { base_asset_id: "base", edit_ids: ["edit-1"] }
    };
    const baseClip: ClipVersion = {
      type: "video",
      uri: "asset://base",
      asset_id: "base",
      duration: 10
    };
    store.ensureBoard(BOARD);
    store.upsertShot(BOARD, {
      type: "shot",
      id: SHOT,
      index: 0,
      action: "scene",
      status: "rendered",
      clip: composedClip,
      clip_versions: [baseClip, composedClip],
      clip_edits: [keptEdit]
    });
    // Tracked change pushes the composed clip checkpoint onto `past`.
    store.setShotClip(BOARD, SHOT, baseClip);
    // Simulate edit-1 diverging in live state (changed range, cleared result)
    // alongside a brand-new unrelated live edit-2.
    const unrelatedEdit: ClipEdit = {
      id: "edit-2",
      base_asset_id: "base",
      start_seconds: 6,
      end_seconds: 8,
      frame_seconds: 6.5,
      comment: "fix shadow",
      marks: [],
      status: "ready",
      result_asset_id: "res-2",
      created_by: "user"
    };
    store.setShotClipEdits(BOARD, SHOT, () => [
      {
        ...keptEdit,
        end_seconds: 5,
        status: "open",
        result_asset_id: null
      },
      unrelatedEdit
    ]);

    store.undo(BOARD);

    const restored = getShot();
    expect(restored?.clip?.asset_id).toBe("composed-1");
    expect(restored?.clip_edits?.find((e) => e.id === "edit-1")).toEqual(
      keptEdit
    );
    expect(restored?.clip_edits?.find((e) => e.id === "edit-2")).toEqual(
      unrelatedEdit
    );
  });
});
