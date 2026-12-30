/**
 * The storyboard flow config: three stepper entries (Idea, Story, References)
 * for four stages, finishing straight onto the board without a Look step or
 * still rendering (PRD § 6.2).
 */
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import mockTheme from "../../../../__mocks__/themeMock";

jest.mock("../../../../editor_host/storyboard/useStoryboards", () => ({
  useExampleStoryboards: () => ({ data: [], isLoading: false })
}));
jest.mock("../../../../hooks/useResolvedMediaUri");
jest.mock("../../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: [], isLoading: false }),
  useSaveEntity: () => ({ mutateAsync: jest.fn() })
}));
jest.mock("../../../entities/EntityAssetPickerDialog", () => () => null);
jest.mock("../../../entities/EntityEditorDialog", () => () => null);
// The Director is the one model call in this flow. Its result decides whether
// the genre step advances, so the suite drives it directly; the hook also
// reaches the entity library through TanStack Query, which this suite does not
// stand up.
const direct = jest.fn(async () => true);
let directError: string | null = null;
let directing = false;
const acceptFallback = jest.fn();
jest.mock("../../../../editor_host/storyboard/useDirectScreenplay", () => ({
  useDirectScreenplay: () => ({
    direct,
    get directing() {
      return directing;
    },
    usedFallback: false,
    acceptFallback,
    get error() {
      return directError;
    },
    // The flow reads the reason from the ref, which the real hook writes
    // before `direct` resolves.
    get errorRef() {
      return { current: directError };
    }
  })
}));

const generateBeats = jest.fn(async () => true);
let beatError: string | null = null;
let generatingBeats = false;
const acceptBeatFallback = jest.fn();
jest.mock("../../../../editor_host/storyboard/useGenerateBeatSheet", () => ({
  useGenerateBeatSheet: () => ({
    generate: generateBeats,
    get generating() {
      return generatingBeats;
    },
    usedFallback: false,
    acceptFallback: acceptBeatFallback,
    get error() {
      return beatError;
    },
    get errorRef() {
      return { current: beatError };
    }
  })
}));

// The genre step's model picker reads the language-model catalog through
// TanStack Query. The picker itself is pinned by `GenreStep.test.tsx`; here it
// only has to render.
jest.mock("../../../../hooks/useModelsByProvider", () => ({
  __esModule: true,
  useLanguageModelsByProvider: () => ({
    models: [{ id: "catalog-model", provider: "openai", name: "Catalog" }],
    isLoading: false
  }),
  useImageModelsByProvider: () => ({
    models: [],
    isLoading: false
  }),
  useProviderModelLookup: (
    kind: string,
    provider?: string | null,
    id?: string | null
  ) =>
    kind === "language" && provider === "openai" && id === "catalog-model"
      ? { id: "catalog-model", provider: "openai", name: "Catalog" }
      : undefined
}));

import { useStoryboardStore } from "../../../../editor_host/storyboard/StoryboardStore";
import {
  clearSetupReports,
  directionFingerprint,
  getPreviousScreenplay
} from "../setupChoices";
import { SetupFlow } from "../../SetupFlow";
import {
  newStoryboardSetupDocument,
  useStoryboardSetupFlow,
  useStoryboardSetupStage
} from "../useStoryboardSetupFlow";
import {
  productionReviewFingerprint,
  reviewFingerprintOf
} from "../../video/productionAuthoring";
import { setImportSource } from "../../../../lib/storyboard/importSource";
import {
  endBoardDirecting,
  startBoardDirecting
} from "../../../../editor_host/storyboard/directorRuns";

const BOARD_ID = "b1";

const Harness = ({ onFinish }: { onFinish?: () => void }) => {
  const config = useStoryboardSetupFlow({ boardId: BOARD_ID, onFinish });
  return <SetupFlow config={config} />;
};

const ReviewHarness = ({ onReviewed }: { onReviewed: () => Promise<void> }) => {
  const config = useStoryboardSetupFlow({ boardId: BOARD_ID, onReviewed });
  return <SetupFlow config={config} />;
};

// The genre step's model picker is a real component with its own queries.
const renderFlow = (onFinish?: () => void) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false } }
        })
      }
    >
      <ThemeProvider theme={mockTheme}>
        <Harness onFinish={onFinish} />
      </ThemeProvider>
    </QueryClientProvider>
  );

const stageOf = () => useStoryboardStore.getState().boards[BOARD_ID].setupStage;

beforeEach(() => {
  useStoryboardStore.setState({ boards: {} });
  useStoryboardStore.getState().ensureBoard(BOARD_ID);
  direct.mockReset();
  direct.mockResolvedValue(true);
  directError = null;
  directing = false;
  generateBeats.mockReset();
  generateBeats.mockResolvedValue(true);
  beatError = null;
  generatingBeats = false;
  clearSetupReports(BOARD_ID);
});

const DIRECTOR = {
  type: "language_model" as const,
  id: "catalog-model",
  provider: "openai" as const,
  name: "Catalog"
};

/** Fill in what a step writes, so its primary button is pressable. */
const seedStepValues = () => {
  useStoryboardStore
    .getState()
    .setSetup(BOARD_ID, { brief: "a lamp at night", genre: "Drama" });
  useStoryboardStore.getState().setDirectorModel(BOARD_ID, DIRECTOR);
};

/**
 * What a Director run leaves behind. The review step will not advance to the
 * spending step over an empty screenplay (F20), and the run itself is mocked
 * out here, so a suite that starts at `review` seeds one.
 */
const seedScreenplay = () =>
  useStoryboardStore.getState().setScreenplay(BOARD_ID, {
    type: "screenplay",
    id: "sp1",
    title: "",
    shots: [
      { type: "shot", id: "s1", index: 0, action: "a lamp", status: "planned" }
    ]
  });

const seedBeats = () =>
  useStoryboardStore.getState().setBeats(BOARD_ID, [
    {
      id: "beat-0",
      label: "Hook",
      line: "A lamp flickers in the dark hallway.",
      duration_seconds: 3
    },
    {
      id: "beat-1",
      label: "Turn",
      line: "The door swings open on its own.",
      duration_seconds: 4
    }
  ]);

describe("useStoryboardSetupFlow", () => {
  it("persists the production review fingerprint when leaving review", async () => {
    seedStepValues();
    seedScreenplay();
    useStoryboardStore.getState().setSetup(BOARD_ID, {
      stage: "review",
      creative_context: { schema_version: 1, tone: "Direct" }
    });
    const hook = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    const reviewStep = hook.result.current.steps.find(
      (step) => step.stage === "review"
    );
    await act(async () => reviewStep?.onAdvance?.());
    const board = useStoryboardStore.getState().getBoard(BOARD_ID);
    const expected = productionReviewFingerprint({
      brief: board?.brief ?? "",
      genre: board?.genre ?? "",
      creativeContext: board?.creativeContext,
      shots: board?.shots ?? []
    });
    expect(reviewFingerprintOf(board?.screenplay)).toBe(expected);
  });

  it("normalizes retired look and unknown legacy stages to done", () => {
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "look" });
    const lookHook = renderHook(() => useStoryboardSetupStage(BOARD_ID));
    expect(lookHook.result.current).toBe("done");

    act(() => {
      useStoryboardStore.setState((state) => ({
        boards: {
          ...state.boards,
          [BOARD_ID]: {
            ...state.boards[BOARD_ID],
            setupStage: "render" as never
          }
        }
      }));
    });
    expect(lookHook.result.current).toBe("done");
  });

  // F23: the model and the cost sit beside the button before the Director runs.
  it("names the model and the cost before the Director runs", async () => {
    seedStepValues();
    useStoryboardStore.getState().setDirectorModel(BOARD_ID, {
      type: "language_model",
      id: "gpt-5-mini",
      provider: "openai",
      name: "GPT-5 mini"
    });
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "genre" });
    renderFlow();

    const summary = await screen.findByRole("group", {
      name: "Before you generate"
    });
    expect(summary).toHaveTextContent(/\$.*30–60s/);
    expect(summary).toHaveAttribute(
      "title",
      expect.stringContaining("Write a 6-shot screenplay")
    );
    const settings = screen.getByRole("group", {
      name: "Generation settings"
    });
    expect(settings).toHaveTextContent(/gpt-5-mini|GPT-5 mini/);
    expect(
      within(settings).getByRole("combobox", { name: "Shots" })
    ).toHaveTextContent("6 shots");
    expect(
      screen.getByRole("button", { name: "Generate screenplay" })
    ).toBeEnabled();
    expect(direct).not.toHaveBeenCalled();
  });

  // F15: back to genre, nothing changed — the button continues to the
  // screenplay the board already holds rather than paying for it twice.
  it("continues to an up-to-date screenplay instead of re-directing", async () => {
    const user = userEvent.setup();
    seedStepValues();
    const store = useStoryboardStore.getState();
    store.setDirectorModel(BOARD_ID, {
      type: "language_model",
      id: "catalog-model",
      provider: "openai",
      name: "Catalog"
    });
    store.setScreenplay(BOARD_ID, {
      type: "screenplay",
      id: "sp1",
      title: "",
      shots: [
        {
          type: "shot",
          id: "s1",
          index: 0,
          action: "a lamp",
          status: "planned"
        }
      ]
    });
    // What a Director run over these inputs would have recorded. The run
    // itself writes it; here the run is mocked out.
    store.setSetup(BOARD_ID, {
      directedFrom: directionFingerprint({
        brief: "a lamp at night",
        genre: "Drama",
        shotCount: 6,
        modelId: "catalog-model",
        importKind: "none"
      }),
      stage: "genre"
    });
    renderFlow();

    await user.click(
      screen.getByRole("button", { name: "Continue to your screenplay" })
    );

    expect(direct).not.toHaveBeenCalled();
    expect(stageOf()).toBe("review");
  });

  // F15's other half: a screenplay whose record does not answer the current
  // inputs offers the rewrite explicitly. Loading one clears that record, so
  // this is also what a board directed on another machine looks like.
  it("offers a re-direct when the record does not answer the inputs", async () => {
    const user = userEvent.setup();
    seedStepValues();
    act(() =>
      useStoryboardStore.getState().setScreenplay(BOARD_ID, {
        type: "screenplay",
        id: "sp1",
        title: "",
        shots: [
          {
            type: "shot",
            id: "s1",
            index: 0,
            action: "a lamp",
            status: "planned"
          }
        ]
      })
    );
    expect(
      useStoryboardStore.getState().getBoard(BOARD_ID)?.setupDirectedFrom
    ).toBeNull();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "genre" });
    renderFlow();

    await user.click(
      screen.getByRole("button", { name: "Re-direct your screenplay" })
    );
    expect(direct).toHaveBeenCalledTimes(1);
  });

  // F17: the count decides what the run writes and what it costs, so it
  // outlives the remount a stage change causes.
  it("keeps the requested shot count across a remount", async () => {
    const user = userEvent.setup();
    seedStepValues();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "genre" });
    const first = renderFlow();

    await user.click(screen.getByRole("combobox", { name: "Shots" }));
    await user.click(screen.getByRole("option", { name: "10 shots" }));
    first.unmount();

    renderFlow();
    await user.click(
      screen.getByRole("button", { name: "Generate screenplay" })
    );
    expect(direct).toHaveBeenCalledWith(BOARD_ID, 10, expect.any(AbortSignal));
  });

  it("shows three stepper entries with Beat Sheet as step 2", () => {
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "idea" });
    renderFlow();

    const steps = screen.getByRole("navigation", { name: "Setup steps" });
    expect(
      Array.from(steps.querySelectorAll("li")).map((item) => item.textContent)
    ).toEqual(["1. Idea", "2. Beat sheet", "3. References"]);
  });

  it("walks idea -> beat sheet -> references -> storyboard without rendering stills", async () => {
    const user = userEvent.setup();
    const onFinish = jest.fn();
    seedStepValues();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "idea" });
    generateBeats.mockImplementation(async () => {
      seedBeats();
      useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "beats" });
      return true;
    });
    direct.mockImplementation(async () => {
      seedScreenplay();
      return true;
    });
    renderFlow(onFinish);

    // Step 1 -> Step 2: generates Beat Sheet only, no storyboard shots yet.
    await user.click(screen.getByRole("button", { name: "Write beat sheet" }));
    expect(generateBeats).toHaveBeenCalledWith(
      BOARD_ID,
      6,
      expect.any(AbortSignal)
    );
    expect(direct).not.toHaveBeenCalled();
    expect(stageOf()).toBe("beats");
    expect(
      screen.getByRole("heading", { name: "Your beat sheet" })
    ).toBeInTheDocument();

    // Step 2 -> Step 3: moves to References before turning into a storyboard.
    await user.click(screen.getByRole("button", { name: "Set up references" }));
    expect(direct).not.toHaveBeenCalled();
    expect(stageOf()).toBe("entities");

    // Back from References returns to Beat Sheet cleanly.
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(stageOf()).toBe("beats");
    await user.click(screen.getByRole("button", { name: "Set up references" }));
    expect(stageOf()).toBe("entities");

    // Step 3 -> Storyboard: locks references, then turns Beat Sheet + references into storyboard shots.
    act(() => useStoryboardStore.getState().setEntityIds(BOARD_ID, ["mara"]));
    await user.click(screen.getByRole("button", { name: "Create storyboard" }));
    expect(direct).toHaveBeenCalledWith(BOARD_ID, 2, expect.any(AbortSignal));
    expect(stageOf()).toBe("done");
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("keeps Open storyboard enabled with zero references and omits Skip references", async () => {
    const user = userEvent.setup();
    const onFinish = jest.fn();
    seedScreenplay();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "entities" });
    renderFlow(onFinish);

    expect(
      screen.getByText("Keep people and places consistent")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Skip references" })).toBeNull();
    const openButton = screen.getByRole("button", { name: "Open storyboard" });
    expect(openButton).toBeEnabled();

    await user.click(openButton);

    expect(stageOf()).toBe("done");
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  // PRD D9 / criterion 6: Studio's script comes from the screenplay the creator
  // reviewed. Extracting at the prompt would have used the Director's first
  // draft, so the call belongs to this step and nowhere earlier.
  it("extracts once, on leaving review, from the reviewed screenplay", async () => {
    const user = userEvent.setup();
    const onReviewed = jest.fn(async () => {});
    seedScreenplay();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "review" });
    render(
      <ThemeProvider theme={mockTheme}>
        <ReviewHarness onReviewed={onReviewed} />
      </ThemeProvider>
    );

    expect(onReviewed).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Set up references" }));

    await waitFor(() => expect(onReviewed).toHaveBeenCalledTimes(1));
    expect(stageOf()).toBe("entities");
  });

  // The host's extraction writes a linked script, so the shell must neither
  // offer a Cancel that claims the draft is unchanged nor call the wait a
  // rewrite.
  it("names the extraction wait and offers no Cancel during it", async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    const onReviewed = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    seedScreenplay();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "review" });
    render(
      <ThemeProvider theme={mockTheme}>
        <ReviewHarness onReviewed={onReviewed} />
      </ThemeProvider>
    );

    await user.click(screen.getByRole("button", { name: "Set up references" }));
    await waitFor(() => expect(onReviewed).toHaveBeenCalledTimes(1));

    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByText(/Rewriting/)).toBeNull();
    expect(
      screen.getAllByText("Saving your screenplay").length
    ).toBeGreaterThan(0);

    await act(async () => release());
    await waitFor(() => expect(stageOf()).toBe("entities"));
  });

  it("shows the review step only the failure of its own rewrite", async () => {
    seedScreenplay();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "genre" });
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );

    // A re-direct refused on the genre step, then stepped past.
    directError = "Your provider is out of credits.";
    direct.mockResolvedValue(false);
    const genre = result.current.steps.find((step) => step.stage === "genre");
    await act(async () => {
      await Promise.resolve(
        genre?.onAdvance?.({ signal: new AbortController().signal })
      ).catch(() => undefined);
    });
    act(() => {
      useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "review" });
    });
    const reviewBody = () =>
      result.current.steps
        .find((step) => step.stage === "review")
        ?.render() as {
        props: { error: string | null; onRewrite: () => void };
      };
    expect(reviewBody().props.error).toBeNull();

    // The review step's own rewrite fails: that one is shown.
    await act(async () => reviewBody().props.onRewrite());
    expect(reviewBody().props.error).toBe("Your provider is out of credits.");
  });

  // A failed rewrite belongs to that visit. Going on to entities, or back to
  // the genre step and on again without a run, must not show it again.
  it("drops the review's rewrite failure once the creator leaves review", async () => {
    seedScreenplay();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "review" });
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    const reviewBody = () =>
      result.current.steps
        .find((step) => step.stage === "review")
        ?.render() as {
        props: { error: string | null; onRewrite: () => void };
      };
    directError = "Your provider is out of credits.";
    direct.mockResolvedValue(false);
    await act(async () => reviewBody().props.onRewrite());
    expect(reviewBody().props.error).toBe("Your provider is out of credits.");

    act(() => {
      useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "entities" });
    });
    act(() => {
      useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "review" });
    });

    expect(reviewBody().props.error).toBeNull();
  });

  // The agent's `ui_storyboard_set_setup` can write `done` (or legacy `look`)
  // while the guided tab is up. No step answers for it, so the flow hands over itself.
  it("hands over when the agent writes done or legacy look during the flow", () => {
    const onFinish = jest.fn();
    seedStepValues();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "genre" });
    renderHook(() => useStoryboardSetupFlow({ boardId: BOARD_ID, onFinish }));

    act(() => {
      useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "look" });
    });

    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  // A board that loaded as `done` is the host's to finish
  // (`useFinishIfLoadedDone`), so the flow does not finish it a second time.
  it("does not hand over a board that was already done", () => {
    const onFinish = jest.fn();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "done" });
    renderHook(() => useStoryboardSetupFlow({ boardId: BOARD_ID, onFinish }));

    expect(onFinish).not.toHaveBeenCalled();
  });

  // The agent's `ui_storyboard_direct` runs outside the flow. Its run holds
  // the genre step, like the flow's own, and the step's Cancel stops it.
  it("holds the genre step during the agent's Director run, with Cancel", async () => {
    const user = userEvent.setup();
    seedStepValues();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "genre" });
    renderFlow();
    let run: AbortController | null = null;
    act(() => {
      run = startBoardDirecting(BOARD_ID);
    });

    expect(
      screen.getByRole("button", { name: /Generate screenplay/ })
    ).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(run).not.toBeNull();
    expect((run as unknown as AbortController).signal.aborted).toBe(true);
    act(() => {
      endBoardDirecting(BOARD_ID, run as unknown as AbortController);
    });
  });

  it("does not extract for a host that has no linked script", async () => {
    const user = userEvent.setup();
    seedScreenplay();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "review" });
    renderFlow();

    await user.click(screen.getByRole("button", { name: "Set up references" }));
    await waitFor(() => expect(stageOf()).toBe("entities"));
  });

  it("writes done on the last step and tells the host", async () => {
    const user = userEvent.setup();
    const onFinish = jest.fn();
    seedScreenplay();
    useStoryboardStore.getState().setEntityIds(BOARD_ID, ["mara"]);
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "entities" });
    renderFlow(onFinish);

    await user.click(screen.getByRole("button", { name: "Open storyboard" }));

    expect(stageOf()).toBe("done");
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("seeds a new board with the typed prompt and stage idea", () => {
    expect(newStoryboardSetupDocument("a lamp at night")).toMatchObject({
      brief: "a lamp at night",
      setupStage: "idea",
      shots: [],
      screenplay: null
    });
  });

  // Criterion 3's negative half: a refused Director run leaves the creator on
  // genre with the reason, rather than on an empty review step.
  it("stays on genre when the Director refuses", async () => {
    const user = userEvent.setup();
    seedStepValues();
    direct.mockResolvedValue(false);
    directError = "Pick a model before directing.";
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "genre" });
    renderFlow();

    await user.click(
      screen.getByRole("button", { name: "Generate screenplay" })
    );

    expect(stageOf()).toBe("genre");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Pick a model before directing."
    );
  });

  it("holds the idea step's button until a brief and a model are on the board", () => {
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "idea" });
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    const idea = () =>
      result.current.steps.find((step) => step.stage === "idea");

    expect(idea()?.canAdvance).toBe(false);
    expect(idea()?.blockedReason).toBe(
      "Write a sentence, or bring your own script"
    );

    act(() =>
      useStoryboardStore
        .getState()
        .setSetup(BOARD_ID, { brief: "a lamp at night" })
    );
    expect(idea()?.canAdvance).toBe(false);
    expect(idea()?.blockedReason).toBe("Pick a model to write the screenplay");

    act(() =>
      useStoryboardStore.getState().setDirectorModel(BOARD_ID, DIRECTOR)
    );
    expect(idea()?.canAdvance).toBe(true);
    // Beat Sheet requires at least one beat before turning into a storyboard.
    const beatsStep = result.current.steps.find(
      (step) => step.stage === "beats"
    );
    expect(beatsStep?.canAdvance).toBe(false);
    act(() => seedBeats());
    expect(
      result.current.steps.find((step) => step.stage === "beats")?.canAdvance
    ).toBe(true);
  });

  it("writes a beat sheet from the idea step and lands on beats", async () => {
    const user = userEvent.setup();
    seedStepValues();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "idea" });
    generateBeats.mockImplementation(async () => {
      seedBeats();
      useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "beats" });
      return true;
    });
    renderFlow();

    await user.click(screen.getByRole("button", { name: "Write beat sheet" }));

    expect(generateBeats).toHaveBeenCalledWith(
      BOARD_ID,
      6,
      expect.any(AbortSignal)
    );
    expect(direct).not.toHaveBeenCalled();
    expect(stageOf()).toBe("beats");
  });

  it("stays on the idea step with the reason when beat sheet generation refuses", async () => {
    const user = userEvent.setup();
    seedStepValues();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "idea" });
    generateBeats.mockResolvedValue(false);
    beatError = "The openai account behind this model has no credits left.";
    renderFlow();

    await user.click(screen.getByRole("button", { name: "Write beat sheet" }));

    expect(stageOf()).toBe("idea");
    expect(
      await screen.findByText(
        "The openai account behind this model has no credits left."
      )
    ).toBeInTheDocument();
  });

  it("continues from the idea step to beats that already exist", () => {
    seedStepValues();
    seedBeats();
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    const idea = result.current.steps.find((step) => step.stage === "idea");
    expect(idea?.primaryLabel).toBe("Continue");
    expect(idea?.onAdvance).toBeUndefined();
  });

  // F16: `Rewrite from brief` runs outside the shell's button, so the review
  // step's Cancel has to reach it.
  it("cancels a rewrite from the review step", () => {
    directing = true;
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "review" });
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    const review = result.current.steps.find((step) => step.stage === "review");
    const body = review?.render() as {
      props: { onRewrite: () => void };
    };
    act(() => {
      body.props.onRewrite();
    });
    const signal = (direct.mock.calls[0] as unknown[])[2] as
      | AbortSignal
      | undefined;
    expect(signal?.aborted).toBe(false);
    act(() => {
      void review?.onCancel?.();
    });
    expect(signal?.aborted).toBe(true);
  });

  it("asks for and names the board's own length when rewriting", () => {
    seedScreenplay();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "review" });
    directing = true;
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    const review = result.current.steps.find((step) => step.stage === "review");
    const body = review?.render() as {
      props: { onRewrite: () => void };
    };
    act(() => {
      body.props.onRewrite();
    });

    expect(direct).toHaveBeenCalledWith(BOARD_ID, 1, expect.any(AbortSignal));
    expect(review?.pendingLabel).toBe("Rewriting 1 shot");
  });

  // F15: the undo belongs to a rewrite that replaced something. A failed or
  // canceled run replaced nothing, so the earlier undo stays as it was.
  it("keeps the undo snapshot only when a rewrite lands", async () => {
    seedScreenplay();
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "review" });
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    const rewrite = (): void => {
      const review = result.current.steps.find(
        (step) => step.stage === "review"
      );
      const body = review?.render() as {
        props: { onRewrite: () => void };
      };
      body.props.onRewrite();
    };

    direct.mockResolvedValue(false);
    await act(async () => rewrite());
    expect(getPreviousScreenplay(BOARD_ID)).toBeUndefined();

    direct.mockResolvedValue(true);
    await act(async () => rewrite());
    expect(getPreviousScreenplay(BOARD_ID)?.shots[0].action).toBe("a lamp");
  });

  // F9: a creation started on the entities step holds the step until it
  // lands, and the step's Cancel aborts it.
  it("holds the entities step while an entity is created", () => {
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    const entitiesStep = () =>
      result.current.steps.find((step) => step.stage === "entities");
    expect(entitiesStep()?.pending).toBe(false);
    const body = entitiesStep()?.render() as {
      props: {
        onCreationStart: () => { signal: AbortSignal; done: () => void };
      };
    };
    let creation: { signal: AbortSignal; done: () => void } | undefined;
    act(() => {
      creation = body.props.onCreationStart();
    });
    expect(entitiesStep()?.pending).toBe(true);
    act(() => {
      void entitiesStep()?.onCancel?.();
    });
    expect(creation?.signal.aborted).toBe(true);
    act(() => {
      creation?.done();
    });
    expect(entitiesStep()?.pending).toBe(false);
  });
  // F9: Continue waits for a file being read, which would otherwise land on
  // a step that had moved on and be dropped.
  it("holds the idea step while a file is read", () => {
    seedStepValues();
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    const idea = () =>
      result.current.steps.find((step) => step.stage === "idea");
    expect(idea()?.canAdvance).toBe(true);
    const body = idea()?.render() as {
      props: { onImportingChange: (importing: boolean) => void };
    };

    act(() => body.props.onImportingChange(true));
    expect(idea()?.canAdvance).toBe(false);
    expect(idea()?.blockedReason).toBe("Reading your file");

    act(() => body.props.onImportingChange(false));
    expect(idea()?.canAdvance).toBe(true);
  });

  // F12: a shotlist is the plan the creator wrote, so importing it opens the
  // board directly without passing through review or Look.
  it("lands a shotlist import directly on the board", async () => {
    const user = userEvent.setup();
    const onFinish = jest.fn();
    useStoryboardStore.getState().setSetup(BOARD_ID, {
      stage: "idea",
      creative_context: { schema_version: 1, tone: "Direct" }
    });
    renderFlow(onFinish);
    const csv = "scene,description\nINT. HALL,A door opens\n";
    const file = new File([csv], "clean.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: () => Promise.resolve(csv) });

    await user.upload(screen.getByLabelText("Import your shotlist"), file);

    await waitFor(() => expect(stageOf()).toBe("done"));
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  // F13: a script kept as written gets a camera pass over its own shots,
  // which asks for less and has no length to pick.
  it("names and prices the camera pass over a kept script", () => {
    seedStepValues();
    useStoryboardStore.getState().setScreenplay(BOARD_ID, {
      type: "screenplay",
      id: `fdx-${BOARD_ID}`,
      title: "",
      shots: [0, 1, 2].map((index) => ({
        type: "shot" as const,
        id: `fdx-shot-${index}`,
        index,
        action: `beat ${index}`,
        status: "planned" as const
      }))
    });
    setImportSource(BOARD_ID, {
      kind: "fdx",
      fileName: "script.fdx",
      importedAt: "2026-01-01T00:00:00.000Z",
      preserveWords: true
    });
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "genre" });
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    const genre = result.current.steps.find((step) => step.stage === "genre");

    expect(genre?.pendingLabel).toBe("Directing 3 shots");
    expect(genre?.generation?.result).toBe(
      "Add camera direction to your 3-shot script"
    );
    expect(genre?.generation?.maxOutputTokens).toBe(4096);
    const footer = genre?.footerControls?.({ readOnly: false }) as {
      props: { hideShotCount?: boolean };
    };
    expect(footer.props.hideShotCount).toBe(true);
    const genreBody = genre?.render() as { props: { cameraPass?: boolean } };
    expect(genreBody.props.cameraPass).toBe(true);
    // The References step's storyboard pass is the same camera pass, priced the same way.
    act(() => seedBeats());
    const entitiesStep = result.current.steps.find(
      (step) => step.stage === "entities"
    );
    expect(entitiesStep?.generation?.maxOutputTokens).toBe(4096);
  });

  // The camera pass directs every imported shot, past the 20 a rewrite may
  // ask for, so its wait names the script's own count.
  it("names the camera pass's wait by every shot it directs", () => {
    seedStepValues();
    useStoryboardStore.getState().setScreenplay(BOARD_ID, {
      type: "screenplay",
      id: `fdx-${BOARD_ID}`,
      title: "",
      shots: Array.from({ length: 25 }, (_, index) => ({
        type: "shot" as const,
        id: `fdx-shot-${index}`,
        index,
        action: `beat ${index}`,
        status: "planned" as const
      }))
    });
    setImportSource(BOARD_ID, {
      kind: "fdx",
      fileName: "script.fdx",
      importedAt: "2026-01-01T00:00:00.000Z",
      preserveWords: true
    });
    directing = true;
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "genre" });
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    const label = (stage: string) =>
      result.current.steps.find((step) => step.stage === stage)?.pendingLabel;

    expect(label("genre")).toBe("Directing 25 shots");
    expect(label("entities")).toBe("Directing 25 shots");
  });

  // F16: the shell no longer disables the step body in view mode, so each
  // step holds its own fields.
  it("hands view mode to every active step body", () => {
    seedScreenplay();
    seedBeats();
    const { result } = renderHook(() =>
      useStoryboardSetupFlow({ boardId: BOARD_ID })
    );
    for (const stage of ["idea", "beats", "entities"] as const) {
      const step = result.current.steps.find((item) => item.stage === stage);
      const body = step?.render({ readOnly: true }) as {
        props: { readOnly?: boolean };
      };
      expect([stage, body.props.readOnly]).toEqual([stage, true]);
    }
  });

  it("omits the confusing Choose a genre first button on the idea step", () => {
    useStoryboardStore.getState().setSetup(BOARD_ID, { stage: "idea" });
    useStoryboardStore.getState().setDirectorModel(BOARD_ID, DIRECTOR);
    renderFlow();

    expect(
      screen.queryByRole("button", { name: "Choose a genre first" })
    ).toBeNull();
  });
});
