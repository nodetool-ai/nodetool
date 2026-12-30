/**
 * PRD § 8.7 criterion 4: the review shows the duration sum against the format,
 * and edits round-trip to `setup.beats`.
 */

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import { createAppI18n } from "../../../../i18n/i18n";
import mockTheme from "../../../../__mocks__/themeMock";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";
import type { TimelineBeat } from "@nodetool-ai/timeline";
import { KNOWN_TRANSITION_TYPE_LIST } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import { ReviewStep, formatSeconds, secondsText } from "../ReviewStep";

const beats = (over: Partial<TimelineBeat>[] = []): TimelineBeat[] =>
  [
    { id: "b1", prompt: "the kerb", duration_ms: 3000 },
    { id: "b2", prompt: "the hull", duration_ms: 4000, voiceover: "Gone." }
  ].map((beat, index) => ({ ...beat, ...(over[index] ?? {}) }));

const seed = (plan: TimelineBeat[], format = "ad-15") => {
  useTimelineStore.getState().setSetup({
    stage: "review",
    brief: "a paper boat",
    format,
    beats: plan
  });
};

// No `TimelineProvider`: the step reads the shared default instance, which is
// the one `useTimelineStore.getState()` seeds. A provider would hand the step a
// fresh, empty instance instead.
const renderStep = (replan = jest.fn()) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ReviewStep onReplan={replan} />
    </ThemeProvider>
  );

beforeEach(() => {
  useTimelineStore.getState().reset();
});


/** Production settings sit behind each block's "More options" toggle. */
const openAllOptions = async (): Promise<void> => {
  for (const toggle of screen.getAllByRole("button", { name: "More options" })) {
    await userEvent.click(toggle);
  }
};

describe("video ReviewStep (criterion 4)", () => {
  it("persists supported speech direction, its binding, and exactly three takes", async () => {
    seed(beats());
    renderStep();
    await openAllOptions();
    await userEvent.type(
      screen.getAllByLabelText("Production direction")[1],
      "Look at camera"
    );
    await userEvent.click(screen.getAllByLabelText("Speech mode")[1]);
    expect(
      await screen.findByRole("option", {
        name: "On-camera (unavailable in guided flow)"
      })
    ).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(
      await screen.findByRole("option", { name: "Off-camera" })
    );
    await userEvent.click(screen.getAllByLabelText("Requested takes")[1]);
    expect(
      (await screen.findAllByRole("option")).map((option) => option.textContent)
    ).toEqual(["1", "2", "3"]);
    await userEvent.click(screen.getByRole("option", { name: "3" }));
    expect(
      useTimelineStore.getState().setup?.beats?.[1].production
    ).toMatchObject({
      local_direction: "Look at camera",
      speech_mode: "off_camera",
      speech_binding: { text: "Gone." },
      requested_take_count: 3
    });
  });

  it("retains the binding while a local line is cleared and blocks review until repaired", async () => {
    seed(
      beats([
        {},
        {
          production: {
            schema_version: 1,
            speech_mode: "off_camera",
            speech_binding: { text: "Gone." },
            requested_take_count: 1
          }
        }
      ])
    );
    const onValidationChange = jest.fn();
    render(
      <ThemeProvider theme={mockTheme}>
        <ReviewStep
          onReplan={jest.fn()}
          onValidationChange={onValidationChange}
        />
      </ThemeProvider>
    );
    await userEvent.clear(screen.getAllByLabelText("Voiceover")[1]);
    expect(onValidationChange).toHaveBeenLastCalledWith(
      expect.stringContaining("Add the local speech line")
    );
    await userEvent.type(screen.getAllByLabelText("Voiceover")[1], "New line");
    expect(
      useTimelineStore.getState().setup?.beats?.[1].production?.speech_binding
        ?.text
    ).toBe("New line");
    expect(onValidationChange).toHaveBeenLastCalledWith(undefined);
  });
  it("shows why the last re-plan failed", () => {
    seed(beats());
    render(
      <ThemeProvider theme={mockTheme}>
        <ReviewStep onReplan={jest.fn()} error="The provider refused." />
      </ThemeProvider>
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The provider refused."
    );
  });

  it("offers Report beside a failed re-plan (V4)", () => {
    seed(beats());
    render(
      <ThemeProvider theme={mockTheme}>
        <ReviewStep onReplan={jest.fn()} error="The provider refused." />
      </ThemeProvider>
    );
    expect(screen.getByRole("button", { name: "Report" })).toBeInTheDocument();
  });

  it("shows the model and price of a re-plan beside Re-plan (V3)", () => {
    seed(beats());
    render(
      <ThemeProvider theme={mockTheme}>
        <ReviewStep
          onReplan={jest.fn()}
          generation={{
            result: "Draft 2 beats",
            next: "Your edited plan guides the new beats.",
            model: {
              id: "gpt-4o",
              provider: "openai",
              name: "GPT-4o"
            },
            brief: "a paper boat",
            maxOutputTokens: 8192
          }}
        />
      </ThemeProvider>
    );
    const summary = screen.getByRole("region", { name: "Draft 2 beats" });
    expect(summary).toHaveTextContent("Model: GPT-4o (openai)");
    expect(summary).toHaveTextContent(/Rough cost|Cost estimate unavailable/);
  });

  it("shows the beat total against the format's length", () => {
    seed(beats());
    renderStep();
    // 3s + 4s of a 15s ad.
    expect(screen.getByText("7s of 15s")).toBeInTheDocument();
  });

  it("warns once the plan runs longer than the format", () => {
    seed(beats([{ duration_ms: 20_000 }]));
    renderStep();
    expect(screen.getByText("24s of 15s")).toBeInTheDocument();
    expect(screen.getByText(/Longer than the format/i)).toBeInTheDocument();
  });

  it("says nothing about length when the plan fits", () => {
    seed(beats());
    renderStep();
    expect(screen.queryByText(/Longer than the format/i)).toBeNull();
  });

  it("round-trips a prompt edit to setup.beats", async () => {
    seed(beats());
    renderStep();
    const field = screen.getAllByLabelText("Beat")[0];
    await userEvent.type(field, "!");
    expect(useTimelineStore.getState().setup?.beats?.[0].prompt).toBe(
      "the kerb!"
    );
  });

  it("round-trips a voiceover edit to setup.beats", async () => {
    seed(beats());
    renderStep();
    const field = screen.getAllByLabelText("Voiceover")[1];
    await userEvent.type(field, "!");
    expect(useTimelineStore.getState().setup?.beats?.[1].voiceover).toBe(
      "Gone.!"
    );
  });

  // The transition is a closed set, so the row is a select and "Cut" is the
  // empty value — picking it clears the beat's transition.
  it("clears a transition when the row is set back to Cut", async () => {
    seed(beats([{ transition: "crossfade" }]));
    renderStep();
    await userEvent.click(screen.getAllByLabelText("Transition")[0]);
    await userEvent.click(await screen.findByRole("option", { name: "Cut" }));
    expect(
      useTimelineStore.getState().setup?.beats?.[0].transition
    ).toBeUndefined();
  });

  it("offers every transition the renderer knows, and no others", async () => {
    seed(beats([{ transition: "crossfade" }]));
    renderStep();
    await userEvent.click(screen.getAllByLabelText("Transition")[0]);
    const offered = (await screen.findAllByRole("option")).map(
      (option) => option.textContent
    );
    expect(offered).toEqual([
      "Cut",
      ...KNOWN_TRANSITION_TYPE_LIST.map((type) =>
        createAppI18n().t(`pass3_13.video.review.transitions.${type}`)
      )
    ]);
  });

  it("numbers the beats and labels each with its length", () => {
    seed(beats());
    renderStep();
    expect(screen.getByText("1. 3s")).toBeInTheDocument();
    expect(screen.getByText("2. 4s")).toBeInTheDocument();
  });

  // F21: the field is the creator's text until it reads as a length. It never
  // answers a keystroke with a different number, and clearing it does not put
  // the old value back.
  it("keeps a cleared length field empty instead of restoring the old value", async () => {
    seed(beats());
    renderStep();
    const field = screen.getAllByLabelText("Seconds")[0];
    await userEvent.clear(field);
    expect(field).toHaveValue("");
    expect(useTimelineStore.getState().setup?.beats?.[0].duration_ms).toBe(
      3000
    );
    expect(screen.getByText(/outside 0.5–15s/)).toBeInTheDocument();
  });

  it("shows a fractional length as typed and stores that length", async () => {
    seed(beats());
    renderStep();
    const field = screen.getAllByLabelText("Seconds")[0];
    await userEvent.clear(field);
    await userEvent.type(field, "3.5");
    expect(field).toHaveValue("3.5");
    // Nothing is written until the entry has settled: mid-word, "3" is a
    // perfectly good three seconds and is not what the creator is typing.
    expect(useTimelineStore.getState().setup?.beats?.[0].duration_ms).toBe(
      3000
    );
    await userEvent.tab();
    expect(useTimelineStore.getState().setup?.beats?.[0].duration_ms).toBe(
      3500
    );
  });

  it("shows the agent's new length over an earlier typed one (V5)", async () => {
    seed(beats());
    renderStep();
    const field = screen.getAllByLabelText("Seconds")[0];
    await userEvent.clear(field);
    await userEvent.type(field, "4");
    await userEvent.tab();
    expect(field).toHaveValue("4");
    // `ui_timeline_update_beat` writes the plan from outside the step.
    act(() => useTimelineStore.getState().updateBeat("b1", { duration_ms: 6000 }));
    expect(screen.getAllByLabelText("Seconds")[0]).toHaveValue("6");
  });

  it("drops an unusable typed length once the beat's length changes elsewhere (V5)", async () => {
    seed(beats());
    renderStep();
    const field = screen.getAllByLabelText("Seconds")[0];
    await userEvent.clear(field);
    await userEvent.type(field, "abc");
    await userEvent.tab();
    expect(screen.getByText(/outside/)).toBeInTheDocument();
    act(() => useTimelineStore.getState().updateBeat("b1", { duration_ms: 6000 }));
    expect(screen.getAllByLabelText("Seconds")[0]).toHaveValue("6");
    expect(screen.queryByText(/outside/)).toBeNull();
  });

  it("shows the length the plan will actually render", () => {
    seed(beats([{ duration_ms: 3500 }]));
    renderStep();
    expect(screen.getAllByLabelText("Seconds")[0]).toHaveValue("3.5");
    expect(secondsText(3000)).toBe("3");
  });

  it("keeps an out-of-range length off the plan and says the range", async () => {
    seed(beats());
    renderStep();
    const field = screen.getAllByLabelText("Seconds")[0];
    await userEvent.clear(field);
    await userEvent.type(field, "900");
    await userEvent.tab();
    expect(useTimelineStore.getState().setup?.beats?.[0].duration_ms).toBe(
      3000
    );
    expect(screen.getByText(/outside 0.5–15s/)).toBeInTheDocument();
  });

  // F20: the review advises what it can actually do, and it can drop a beat.
  it("drops a beat from the plan", async () => {
    seed(beats());
    renderStep();
    await userEvent.click(
      screen.getByRole("button", { name: "Delete beat 1" })
    );
    expect(
      useTimelineStore.getState().setup?.beats?.map((beat) => beat.id)
    ).toEqual(["b2"]);
  });

  it("keeps the last beat, so a plan is never empty", async () => {
    seed([{ id: "b1", prompt: "the kerb", duration_ms: 3000 }]);
    renderStep();
    const control = screen.getByRole("button", { name: "Delete beat 1" });
    expect(control).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(control);
    expect(useTimelineStore.getState().setup?.beats?.length).toBe(1);
  });

  // F21: removing one beat must not throw away what is being typed in another.
  it("keeps a half-typed length on the beats that stay", async () => {
    seed([
      { id: "b1", prompt: "the kerb", duration_ms: 3000 },
      { id: "b2", prompt: "the hull", duration_ms: 4000 },
      { id: "b3", prompt: "the drain", duration_ms: 2000 }
    ]);
    renderStep();
    const second = screen.getAllByLabelText("Seconds")[1];
    await userEvent.clear(second);
    // Below the shortest beat any model renders, so the click that removes
    // another beat blurs this field without writing anything.
    await userEvent.type(second, "0.1");
    await userEvent.click(
      screen.getByRole("button", { name: "Delete beat 1" })
    );
    expect(screen.getAllByLabelText("Seconds")[0]).toHaveValue("0.1");
    expect(useTimelineStore.getState().setup?.beats?.[0].duration_ms).toBe(
      4000
    );
  });

  it("advises dropping a beat, now that it offers a way to (F20)", () => {
    seed(beats([{ duration_ms: 20_000 }]));
    renderStep();
    expect(
      screen.getByText("Longer than the format. Shorten a beat or drop one.")
    ).toBeInTheDocument();
  });

  it("reads a minute as minutes and seconds", () => {
    expect(formatSeconds(64_000)).toBe("1m 04s");
    expect(formatSeconds(7000)).toBe("7s");
  });
});
