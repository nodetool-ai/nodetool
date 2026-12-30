/**
 * Step 2, review half (criteria 4 and 5): the screenplay renders as text with
 * no render job started, an edit here is the value the next step reads, a
 * Re-direct keeps the ids and media of the shots the revision retains, and an
 * imported script reads back verbatim however the Director answered.
 */
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

const rpcRequest = jest.fn();
jest.mock("../../../../lib/websocket/rpcRequest", () => ({
  rpcRequest: (...args: unknown[]) => rpcRequest(...(args as [])),
  randomRequestId: () => "req-test"
}));

jest.mock("../../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: [] })
}));

import type { Screenplay } from "@nodetool-ai/protocol";

import mockTheme from "../../../../__mocks__/themeMock";
import { ReviewStep } from "../ReviewStep";
import { useDirectScreenplay } from "../../../../editor_host/storyboard/useDirectScreenplay";
import { clearSetupReports, keepPreviousScreenplay } from "../setupChoices";
import { useStoryboardStore } from "../../../../editor_host/storyboard/StoryboardStore";
import {
  clearImport,
  setImportSource
} from "../../../../lib/storyboard/importSource";
import { parseFdx } from "@nodetool-ai/storyboard-editor/parsers";

const BOARD = "board-review";

const screenplay = (): Screenplay => ({
  type: "screenplay",
  id: "screenplay-1",
  title: "Dark Water",
  aspect_ratio: "16:9",
  scenes: [
    {
      type: "scene",
      id: "scene-0",
      slugline: "EXT. HEADLAND — DUSK",
      lighting: "Last light, sodium from the lamp room"
    }
  ],
  shots: [
    {
      type: "shot",
      id: "shot-0",
      index: 0,
      scene_id: "scene-0",
      action: "The keeper climbs the stair",
      dialogue: "Not tonight.",
      status: "planned"
    },
    {
      type: "shot",
      id: "shot-1",
      index: 1,
      scene_id: "scene-0",
      action: "Waves break on rock",
      status: "planned"
    }
  ]
});

const seed = (): void => {
  const store = useStoryboardStore.getState();
  store.ensureBoard(BOARD);
  store.setBrief(BOARD, "A lighthouse keeper loses the light.");
  store.setSetup(BOARD, { genre: "Drama", stage: "review" });
  store.setDirectorModel(BOARD, {
    type: "language_model",
    provider: "anthropic",
    id: "claude-sonnet-5"
  } as never);
  store.setScreenplay(BOARD, screenplay());
};

/**
 * The flow owns the Director call and hands the step its wait, its reason and
 * its rewrite (F2). This is that wiring, so the step is exercised the way the
 * flow drives it.
 */
const Harness: React.FC<{ usedFallback?: boolean; readOnly?: boolean }> = ({
  usedFallback = false,
  readOnly = false
}) => {
  const { direct, directing, error, acceptFallback } = useDirectScreenplay();
  return (
    <ReviewStep
      boardId={BOARD}
      onRewrite={() => {
        void direct(
          BOARD,
          useStoryboardStore.getState().getBoard(BOARD)?.shots.length ?? 0
        );
      }}
      rewriting={directing}
      error={error}
      usedFallback={usedFallback}
      onKeepFallback={acceptFallback}
      model={{ id: "claude-sonnet-5", provider: "anthropic" }}
      maxOutputTokens={8192}
      readOnly={readOnly}
    />
  );
};

const renderStep = (
  props: { usedFallback?: boolean; readOnly?: boolean } = {}
) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <Harness {...props} />
    </ThemeProvider>
  );

const board = () => useStoryboardStore.getState().getBoard(BOARD);

beforeEach(() => {
  rpcRequest.mockReset();
  clearImport(BOARD);
  clearSetupReports(BOARD);
  useStoryboardStore.setState({ boards: {} } as never);
  seed();
});

/** Production settings sit behind each block's "More options" toggle. */
const openAllOptions = async (): Promise<void> => {
  for (const toggle of screen.getAllByRole("button", {
    name: "More options"
  })) {
    await userEvent.click(toggle);
  }
};

describe("ReviewStep", () => {
  it("stores shot production and keeps fractional durations in both fields", async () => {
    renderStep();
    await openAllOptions();
    await userEvent.click(screen.getAllByLabelText("Requested takes")[0]);
    await userEvent.click(await screen.findByRole("option", { name: "3" }));
    await userEvent.type(screen.getAllByLabelText("Seconds")[0], "3.5");
    await userEvent.tab();
    expect(board()?.shots[0]).toMatchObject({
      duration_seconds: 3.5,
      production: {
        schema_version: 1,
        requested_take_count: 3,
        duration_ms: 3500
      }
    });
  });

  it("keeps linked dialogue read-only, disables on-camera, and binds off-camera speech", async () => {
    useStoryboardStore
      .getState()
      .updateShot(BOARD, "shot-0", { script_line_ids: ["line-1"] });
    renderStep();
    await openAllOptions();
    expect(screen.getAllByLabelText("Dialogue")[0]).toHaveAttribute(
      "readonly"
    );
    await userEvent.click(screen.getAllByLabelText("Speech mode")[0]);
    expect(
      await screen.findByRole("option", {
        name: "On-camera (unavailable in guided flow)"
      })
    ).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(
      await screen.findByRole("option", { name: "Off-camera" })
    );
    expect(board()?.shots[0]).toHaveProperty("production.speech_binding", {
      script_line_id: "line-1"
    });
  });

  it("reports invalid duration instead of dropping it from the plan", async () => {
    renderStep();
    await openAllOptions();
    await userEvent.type(screen.getAllByLabelText("Seconds")[0], "oops");
    await userEvent.tab();
    expect(screen.getByRole("alert")).toHaveTextContent("positive duration");
    expect(board()?.shots[0].duration_seconds).toBeUndefined();
  });
  it("keeps the scene slugline out of repeated shot metadata", () => {
    const store = useStoryboardStore.getState();
    store.updateShot(BOARD, "shot-0", {
      slug: "EXT. HEADLAND — DUSK",
      duration_seconds: 2
    });
    renderStep();
    // The scene's own field holds it. `ignore` keeps that field out of the
    // search: a textarea's value is its text content, so it would match here.
    expect(
      screen.queryByText("EXT. HEADLAND — DUSK", { ignore: "textarea" })
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("Slugline")).toHaveValue(
      "EXT. HEADLAND — DUSK"
    );
  });

  // The rail is narrower than a slugline: a single-line field clipped the
  // scene's name to `INT. BLACK PRODUCT STUDIO — I`.
  it("wraps the scene's own lines instead of clipping them", () => {
    renderStep();
    expect(screen.getByLabelText("Slugline").tagName).toBe("TEXTAREA");
    expect(screen.getByLabelText("Lighting").tagName).toBe("TEXTAREA");
  });

  it("renders the screenplay as text and starts no render job", () => {
    renderStep();

    expect(screen.getByLabelText("Slugline")).toHaveValue(
      "EXT. HEADLAND — DUSK"
    );
    expect(screen.getByLabelText("Lighting")).toHaveValue(
      "Last light, sodium from the lamp room"
    );
    expect(screen.getByLabelText("Shot 1 · Action")).toHaveValue(
      "The keeper climbs the stair"
    );
    // Dialogue is behind "More options", and the collapsed line quotes it.
    expect(screen.queryByLabelText("Dialogue")).not.toBeInTheDocument();
    expect(screen.getByText("“Not tonight.”")).toBeInTheDocument();
    expect(screen.getByLabelText("Shot 2 · Action")).toHaveValue(
      "Waves break on rock"
    );

    expect(rpcRequest).not.toHaveBeenCalled();
    expect(board()?.shots.every((shot) => shot.status === "planned")).toBe(
      true
    );
  });

  // A screenplay is long, and the scroll says nothing about its size.
  it("says how big the piece is, above the text", () => {
    renderStep();

    expect(screen.getByText(/2 shots · 1 scene/)).toBeInTheDocument();
  });

  // The retry belongs where a creator looks after reading the first shots,
  // not below twelve fields.
  it("offers exactly one Re-direct control", () => {
    renderStep();

    expect(
      screen.getAllByRole("button", { name: "Rewrite from brief" })
    ).toHaveLength(1);
  });

  // Criterion 4: the shot edited here is the shot step 3 renders.
  it("writes an action edit through updateShot", async () => {
    const user = userEvent.setup();
    renderStep();

    const action = screen.getByLabelText("Shot 2 · Action");
    await user.clear(action);
    await user.type(action, "Spray over the rail");

    expect(board()?.shots[1].action).toBe("Spray over the rail");
    expect(rpcRequest).not.toHaveBeenCalled();
  });

  it("writes a dialogue edit through updateShot", async () => {
    const user = userEvent.setup();
    renderStep();

    expect(screen.queryByLabelText("Dialogue")).not.toBeInTheDocument();
    await user.click(
      screen.getAllByRole("button", { name: "More options" })[1]
    );
    await user.type(screen.getByLabelText("Dialogue"), "Hold fast.");

    expect(board()?.shots[1].dialogue).toBe("Hold fast.");
  });

  it("writes slugline and lighting through updateScene", async () => {
    const user = userEvent.setup();
    renderStep();

    // Paste the values in one input event. Typing them key by key renders
    // the step once per character and exceeds the timeout on a loaded runner.
    await user.clear(screen.getByLabelText("Slugline"));
    await user.paste("EXT. JETTY — NIGHT");
    await user.clear(screen.getByLabelText("Lighting"));
    await user.paste("Moon only");

    const scene = board()?.screenplay?.scenes?.[0];
    expect(scene?.slugline).toBe("EXT. JETTY — NIGHT");
    expect(scene?.lighting).toBe("Moon only");
  });

  it("writes the title through setTitle", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.type(screen.getByLabelText("Title"), " II");

    expect(board()?.title).toBe("Dark Water II");
  });

  // Criterion 4: Re-direct keeps the ids and media of shots the revision
  // retains — `setScreenplay` merges by shot id.
  it("keeps ids and media of retained shots on Re-direct", async () => {
    const user = userEvent.setup();
    useStoryboardStore.getState().setShotKeyframe(BOARD, "shot-0", {
      type: "image",
      uri: "asset://still-0"
    } as never);
    rpcRequest.mockResolvedValue({
      text: "",
      data: {
        title: "Dark Water",
        scenes: [{ id: "s1", slugline: "EXT. HEADLAND — NIGHT" }],
        shots: [
          { action: "The keeper reaches the lamp", scene_id: "s1" },
          { action: "The beam swings out", scene_id: "s1" }
        ]
      }
    });
    renderStep();

    await user.click(
      screen.getByRole("button", { name: "Rewrite from brief" })
    );

    await waitFor(() => {
      expect(board()?.shots[0].action).toBe("The keeper reaches the lamp");
    });
    const shots = board()?.shots ?? [];
    expect(shots.map((shot) => shot.id)).toEqual(["shot-0", "shot-1"]);
    expect(shots[0].keyframe?.uri).toBe("asset://still-0");
    // The revision asked for the count the board already had.
    const [, request] = rpcRequest.mock.calls[0] as [
      string,
      Record<string, unknown>
    ];
    expect(String(request.prompt)).toContain("exactly 2 shots");
  });

  // F20: the step claims everything on it is editable, so the duration is a
  // field, not a number the review only reports.
  it("writes a duration edit through updateShot", async () => {
    const user = userEvent.setup();
    renderStep();
    await openAllOptions();

    await user.type(screen.getAllByLabelText("Seconds")[1], "4");
    await user.tab();

    expect(board()?.shots[1].duration_seconds).toBe(4);
    expect(board()?.shots[1].duration_source).toBe("manual");
  });

  it("shows the length a rewrite gave a shot, not the one typed before it", async () => {
    const user = userEvent.setup();
    renderStep();
    await openAllOptions();

    await user.type(screen.getAllByLabelText("Seconds")[1], "4");
    await user.tab();
    expect(screen.getAllByLabelText("Seconds")[1]).toHaveValue("4");

    // A rewrite keeps the shot's id and gives it another length.
    act(() => {
      const next = screenplay();
      next.shots[1] = { ...next.shots[1], duration_seconds: 7 };
      useStoryboardStore.getState().setScreenplay(BOARD, next);
    });

    expect(board()?.shots[1].duration_seconds).toBe(7);
    expect(screen.getAllByLabelText("Seconds")[1]).toHaveValue("7");
  });

  // F9: a locally built outline says so, and the creator decides.
  it("names a locally written outline and offers both ways out", async () => {
    const user = userEvent.setup();
    renderStep({ usedFallback: true });

    expect(
      screen.getByText(/Written here, not by your model/)
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep this outline" }));
    expect(rpcRequest).not.toHaveBeenCalled();
  });

  // F15: a rewrite is undoable for as long as the tab is open.
  it("restores the screenplay a rewrite replaced", async () => {
    const user = userEvent.setup();
    keepPreviousScreenplay(BOARD, screenplay());
    useStoryboardStore.getState().updateShot(BOARD, "shot-0", {
      action: "Something else entirely"
    });
    renderStep();

    await user.click(
      screen.getByRole("button", { name: "Restore the previous screenplay" })
    );

    expect(board()?.shots[0].action).toBe("The keeper climbs the stair");
  });

  // F14: the undo is for the story. Picks made on later steps the creator
  // came back from stay as they are.
  it("restores the story without reverting entities, style or aspect", async () => {
    const user = userEvent.setup();
    keepPreviousScreenplay(BOARD, {
      ...screenplay(),
      style_bible: "the old style",
      aspect_ratio: "9:16",
      entity_ids: ["e-old"]
    });
    const store = useStoryboardStore.getState();
    store.updateShot(BOARD, "shot-0", { action: "Something else entirely" });
    store.setEntityIds(BOARD, ["e-picked"]);
    store.updateShot(BOARD, "shot-0", { entity_ids: ["e-picked"] });
    store.setStyle(BOARD, "the picked style");
    store.setAspectRatio(BOARD, "1:1");
    renderStep();

    await user.click(
      screen.getByRole("button", { name: "Restore the previous screenplay" })
    );

    const restored = board();
    expect(restored?.shots[0].action).toBe("The keeper climbs the stair");
    expect(restored?.entityIds).toEqual(["e-picked"]);
    expect(restored?.shots[0].entity_ids).toEqual(["e-picked"]);
    expect(restored?.style).toBe("the picked style");
    expect(restored?.aspectRatio).toBe("1:1");
  });

  // F14: a script kept as written is not rewritten from the brief.
  it("names a camera pass over a kept script as directed from the script", () => {
    setImportSource(BOARD, {
      kind: "fdx",
      fileName: "two-scenes.fdx",
      importedAt: "2026-01-01T00:00:00.000Z",
      preserveWords: true
    });
    keepPreviousScreenplay(BOARD, screenplay());
    renderStep();

    expect(screen.getByText("Directed from your script")).toBeInTheDocument();
    expect(screen.queryByText("Rewritten from your brief")).toBeNull();
  });

  // F16: view mode reads the screenplay and changes nothing.
  it("holds every field and the rewrite in view mode", async () => {
    const user = userEvent.setup();
    keepPreviousScreenplay(BOARD, screenplay());
    renderStep({ readOnly: true });

    const action = screen.getAllByLabelText("Shot 1 · Action")[0];
    await user.type(action, " again");
    await user.click(screen.getAllByLabelText("Title")[0]);
    await user.type(screen.getAllByLabelText("Title")[0], "X");

    expect(board()?.shots[0].action).toBe("The keeper climbs the stair");
    expect(board()?.title).toBe("Dark Water");
    expect(
      screen.getByRole("button", { name: "Rewrite from brief" })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Restore the previous screenplay" })
    ).toBeDisabled();
    // Reading controls stay usable.
    expect(
      screen.getAllByRole("button", { name: "More options" })[0]
    ).toBeEnabled();
    expect(rpcRequest).not.toHaveBeenCalled();
  });

  it("shows a failed Re-direct instead of losing the screenplay", async () => {
    const user = userEvent.setup();
    rpcRequest.mockRejectedValue(new Error("model unavailable"));
    renderStep();

    await user.click(
      screen.getByRole("button", { name: "Rewrite from brief" })
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("model unavailable");
    // Read beside the button that failed, not below the whole screenplay.
    expect(
      alert.compareDocumentPosition(
        screen.getByDisplayValue("The keeper climbs the stair")
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(board()?.shots).toHaveLength(2);
    expect(board()?.setupStage).toBe("review");
    // Every error surface reaches the bug-report dialog.
    expect(screen.getByRole("button", { name: "Report" })).toBeInTheDocument();
  });
});

/**
 * Criterion 5. The board is one an FDX import produced, so a Re-direct runs
 * the camera pass — and this Director answers it by rewriting a line and
 * reversing the order, which is exactly what the post-check exists for.
 */
describe("ReviewStep — an imported FDX", () => {
  const parsed = () =>
    parseFdx(
      readFileSync(
        join(
          __dirname,
          "..",
          "..",
          "..",
          "..",
          "lib",
          "storyboard",
          "__fixtures__",
          "two-scenes.fdx"
        ),
        "utf8"
      )
    );

  const seedImport = (): ReturnType<typeof parsed> => {
    const parse = parsed();
    const store = useStoryboardStore.getState();
    store.setScreenplay(BOARD, {
      type: "screenplay",
      id: "fdx-1",
      title: "",
      shots: parse.shots,
      scenes: parse.scenes
    });
    setImportSource(BOARD, {
      kind: "fdx",
      fileName: "two-scenes.fdx",
      importedAt: "2026-01-01T00:00:00.000Z",
      preserveWords: true
    });
    return parse;
  };

  it("shows every imported line verbatim and in order", async () => {
    seedImport();
    renderStep();
    await openAllOptions();

    expect(
      screen
        .getAllByLabelText("Dialogue")
        .map((el) => (el as HTMLTextAreaElement).value)
    ).toContain("SOPHIA\n(under her breath)\nNot today. Not again.");
    expect(
      screen
        .getAllByLabelText("Slugline")
        .map((el) => (el as HTMLTextAreaElement).value)
    ).toEqual([
      "INT. SOPHIA'S FLAT - HALLWAY - EARLY MORNING",
      "EXT. CANAL PATH - MINUTES LATER"
    ]);
  });

  it("restores a Director answer that rewrote a line, and names the shot", async () => {
    const user = userEvent.setup();
    const parse = seedImport();
    rpcRequest.mockResolvedValue({
      text: "",
      data: {
        shots: [...parse.shots].reverse().map((shot) => {
          const answer: Record<string, unknown> = {
            id: shot.id,
            camera: { framing: "wide", angle: "eye level", movement: "static" },
            motion: "Steady.",
            duration_seconds: 4
          };
          if (shot.id === "fdx-shot-2") {
            answer.dialogue = "Never again, I swear it.";
          }
          return answer;
        })
      }
    });
    renderStep();

    // The run is a camera pass over the imported words, so the button and its
    // estimate say so rather than offering a rewrite from the brief.
    expect(
      screen.queryByRole("button", { name: "Rewrite from brief" })
    ).not.toBeInTheDocument();
    expect(
      await screen.findByLabelText(/Add camera direction to your script again/)
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Direct the camera again" })
    );

    await waitFor(() =>
      expect(
        screen.getByText(/Your script was kept as written/)
      ).toBeInTheDocument()
    );
    const shots = board()?.shots ?? [];
    expect(shots.map((shot) => shot.id)).toEqual([
      "fdx-shot-1",
      "fdx-shot-2",
      "fdx-shot-3",
      "fdx-shot-4"
    ]);
    expect(shots[1].dialogue).toBe(
      "SOPHIA\n(under her breath)\nNot today. Not again."
    );
    // The camera work the Director was asked for is kept.
    expect(shots[1].camera?.framing).toBe("wide");
    expect(screen.getByRole("alert").textContent).toContain("Scene 1 | Shot 2");

    // The ask offered no place to write the words.
    const [, request] = rpcRequest.mock.calls[0] as [
      string,
      Record<string, unknown>
    ];
    expect(JSON.stringify(request.schema)).not.toContain("dialogue");
    expect(String(request.system)).toContain("never rewrite");
  });
});
