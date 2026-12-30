import { act, fireEvent, renderHook } from "@testing-library/react";
import type { Shot } from "@nodetool-ai/protocol";

import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import { initKeyListeners } from "../../../stores/KeyPressedStore";
import { useSceneClipBrackets } from "../../../editor_host/storyboard/useSceneClipBrackets";

jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: [] })
}));
jest.mock("../../../hooks/useModelsByProvider", () => ({
  useImageModelsByProvider: () => ({ models: [] }),
  useVideoModelsByProvider: () => ({ models: [] })
}));
jest.mock("../../../trpc/client", () => ({
  trpc: { scripts: { get: { useQuery: () => ({ data: undefined }) } } },
  trpcClient: {}
}));

const BOARD = "bracket-board";

const shot = (index: number): Shot => ({
  type: "shot",
  id: `s${index}`,
  index,
  scene_id: "scene",
  action: "walks",
  duration_seconds: 2,
  status: "planned"
});

const savedRuns = (): string[] =>
  (useStoryboardStore.getState().boards[BOARD]?.sceneClips ?? [])
    .map((clip) => clip.shot_ids.join(" "))
    .sort();

/** One element per shot, so a pointer position can name the shot under it. */
let cells: Record<string, HTMLElement> = {};
let under: HTMLElement | null = null;
const moveTo = (id: string | null) => {
  under = id ? cells[id] : null;
  act(() => {
    fireEvent.pointerMove(window);
  });
};

const setup = () => {
  const onChange = jest.fn();
  const view = renderHook(() =>
    useSceneClipBrackets({
      boardId: BOARD,
      onOpenDraft: jest.fn(),
      onChange
    })
  );
  const cell = (id: string) => view.result.current.cells.get(id)!;
  const action = (id: string, key: string) =>
    cell(id).actions.find((entry) => entry.key === key)!;
  return { ...view, onChange, cell, action };
};

const drag = (
  view: ReturnType<typeof setup>,
  id: string,
  edge: "start" | "end"
) => {
  act(() => {
    view.cell(id).onResizeStart(edge, {} as React.PointerEvent);
  });
};

const release = () => {
  act(() => {
    fireEvent.pointerUp(window);
  });
};

describe("useSceneClipBrackets", () => {
  let detachKeys: () => void;
  beforeEach(() => {
    detachKeys = initKeyListeners();
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD);
    store.setScreenplay(BOARD, {
      type: "screenplay",
      id: "sp",
      title: "",
      shots: Array.from({ length: 7 }, (_, index) => shot(index))
    });
    store.setSceneClip(BOARD, {
      id: "c1",
      prompt: "",
      shot_ids: ["s0", "s1", "s2"]
    });
    cells = {};
    under = null;
    for (let index = 0; index < 7; index++) {
      const element = document.createElement("div");
      element.dataset.bracketShotId = `s${index}`;
      document.body.appendChild(element);
      cells[`s${index}`] = element;
    }
    document.elementFromPoint = () => under;
  });

  afterEach(() => {
    detachKeys();
    document.body.innerHTML = "";
    useStoryboardStore.getState().removeBoard(BOARD);
  });

  it("saves a dragged end once, on release", () => {
    const view = setup();
    drag(view, "s2", "end");
    moveTo("s1");
    expect(savedRuns()).toEqual(["s0 s1 s2"]);
    release();

    expect(savedRuns()).toEqual(["s0 s1"]);
    expect(view.onChange).toHaveBeenCalledTimes(1);
  });

  it("drags the start inward", () => {
    const view = setup();
    drag(view, "s0", "start");
    moveTo("s1");
    release();

    expect(savedRuns()).toEqual(["s1 s2"]);
  });

  it("stops a run at five shots and keeps at least two", () => {
    const view = setup();
    drag(view, "s2", "end");
    moveTo("s6");
    release();
    expect(savedRuns()).toEqual(["s0 s1 s2 s3 s4"]);

    drag(view, "s4", "end");
    moveTo("s0");
    release();
    expect(savedRuns()).toEqual(["s0 s1"]);
  });

  it("keeps the last shot under the pointer when released outside", () => {
    const view = setup();
    drag(view, "s2", "end");
    moveTo("s1");
    moveTo(null);
    release();

    expect(savedRuns()).toEqual(["s0 s1"]);
  });

  it("saves nothing after Escape or an unmoved handle", () => {
    const view = setup();
    drag(view, "s2", "end");
    moveTo("s4");
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    release();
    drag(view, "s2", "end");
    release();

    expect(savedRuns()).toEqual(["s0 s1 s2"]);
    expect(view.onChange).not.toHaveBeenCalled();
  });

  it("splits a run and joins it again from the menu", () => {
    const view = setup();
    act(() => view.action("s0", "split-2").onSelect());
    expect(savedRuns()).toEqual(["s0 s1", "s2"]);

    act(() => view.action("s0", "join").onSelect());
    expect(savedRuns()).toEqual(["s0 s1 s2"]);
  });

  it("plays on from the same place after a pause, and jumps into another shot", () => {
    const store = useStoryboardStore.getState();
    const clip = {
      type: "video" as const,
      uri: "asset://c",
      asset_id: "c",
      duration: 6
    };
    act(() => {
      store.updateShot(BOARD, "s0", { status: "rendered", clip });
      for (const [index, id] of ["s1", "s2"].entries()) {
        store.updateShot(BOARD, id, {
          status: "rendered",
          covered_by: {
            shot_id: "s0",
            start_seconds: 2 * index + 2,
            end_seconds: 2 * index + 4
          }
        });
      }
    });
    const view = setup();
    const player = (id: string) => view.cell(id).player!;

    act(() => player("s0").onToggle());
    act(() => view.result.current.stage?.onTimeUpdate(3));
    act(() => player("s0").onToggle());
    expect(view.result.current.stage).toMatchObject({
      paused: true,
      currentShotId: "s1"
    });
    expect(player("s0").atSeconds).toBe(3);

    act(() => player("s0").onToggle());
    expect(view.result.current.stage).toMatchObject({
      paused: false,
      cue: { seconds: 0 }
    });

    act(() => player("s0").onSeek(5));
    expect(view.result.current.stage).toMatchObject({
      cue: { seconds: 5 },
      currentShotId: "s2"
    });
    // The end closes the player, so a drag to the end stops short of it.
    act(() => player("s0").onSeek(99));
    expect(view.result.current.stage?.cue.seconds).toBeLessThan(5.9);
  });

  it("resizes from the keyboard", () => {
    const view = setup();
    act(() => view.cell("s2").onResizeStep("end", 1));
    expect(savedRuns()).toEqual(["s0 s1 s2 s3"]);

    act(() => view.cell("s0").onResizeStep("start", 1));
    expect(savedRuns()).toEqual(["s1 s2 s3"]);
  });
});
