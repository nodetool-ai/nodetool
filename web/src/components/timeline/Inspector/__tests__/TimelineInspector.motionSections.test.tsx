/**
 * The motion-graphics inspector sections (T31): transition, mask, matte,
 * effects, text style, shape, custom animation curves, and the group action.
 *
 * Each case drives one control the way a user does and asserts the change
 * landed in the store, since every control writes through `patchClip`.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { makeClip, makeTrack } from "@nodetool-ai/timeline";
import type { TimelineClip } from "@nodetool-ai/timeline";

// Only the fonts endpoint the picker reads is stubbed; the rest of the client
// stays real, because the inspector's other sections call through it.
jest.mock("../../../../trpc/client", () => {
  const actual = jest.requireActual("../../../../trpc/client");
  return {
    ...actual,
    trpcClient: {
      ...actual.trpcClient,
      fonts: {
        list: {
          query: jest.fn().mockResolvedValue({
            fonts: [
              { name: "Inter", portable: true },
              { name: "Bebas Neue", portable: true },
              { name: "Helvetica", portable: false }
            ]
          })
        }
      }
    }
  };
});

import mockTheme from "../../../../__mocks__/themeMock";
import { TimelineInspector } from "../../../../editor_host/timeline/components/Inspector/TimelineInspector";
import { TimelineEffectControlsPanel, TimelineMotionPanel } from "../../../../editor_host/timeline/components/Inspector/TimelineClipPanels";
import { TimelineProvider } from "../../../../editor_host/timeline/TimelineInstance";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";
import { useTimelineUIStore } from "../../../../editor_host/timeline/TimelineUIStore";

// The font picker reads the fonts endpoint through TanStack Query, so the
// inspector needs a client even in cases that never open the Text section.
// Retries off: an unmocked query should surface, not stall the test.
const renderInspector = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ThemeProvider theme={mockTheme}>
        <MemoryRouter>
          <TimelineProvider>
            <>
              <TimelineInspector />
              <TimelineEffectControlsPanel />
              <TimelineMotionPanel />
            </>
          </TimelineProvider>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );

function seed(clips: TimelineClip[], selected: string[]) {
  const track = makeTrack({ type: "video", name: "V1" });
  const placed = clips.map((clip) => ({ ...clip, trackId: track.id }));
  act(() => {
    useTimelineStore.setState({ tracks: [track], clips: placed });
    useTimelineUIStore.getState().setSelection(selected);
  });
  return placed;
}

function seedVideoClip(overrides: Partial<TimelineClip> = {}) {
  const clip = makeClip({
    name: "clip-1",
    sourceType: "imported",
    mediaType: "video",
    startMs: 0,
    durationMs: 2000,
    ...overrides
  });
  seed([clip], [clip.id]);
  return clip;
}

const clipById = (id: string) =>
  useTimelineStore.getState().clips.find((c) => c.id === id);

/**
 * Open a collapsed inspector section by its fold header. A section whose title
 * carries an activation checkbox has that control's name in its own accessible
 * name too, so the fold is found by `aria-expanded` rather than by an exact
 * name match.
 */
async function openSection(
  user: ReturnType<typeof userEvent.setup>,
  title: string
) {
  const fold = screen
    .getAllByRole("button", { name: new RegExp(title, "i") })
    .find((element) => element.getAttribute("aria-expanded") !== null);
  if (!fold) throw new Error(`No "${title}" section fold`);
  await user.click(fold);
}

/** Type into a pill/text field and blur, which is when it commits. */
async function commitField(
  user: ReturnType<typeof userEvent.setup>,
  name: RegExp,
  value: string
) {
  const field = screen.getByRole("textbox", { name });
  await user.clear(field);
  await user.type(field, value);
  await user.tab();
}

async function pickOption(
  user: ReturnType<typeof userEvent.setup>,
  name: RegExp,
  option: RegExp
) {
  await user.click(screen.getByRole("combobox", { name }));
  await user.click(screen.getByRole("option", { name: option }));
}

beforeEach(() => {
  localStorage.clear();
});

describe("Transition section", () => {
  it("writes a wipe transition with its direction and easing", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip();

    await openSection(user, "Transition");
    await pickOption(user, /transition type/i, /^wipe$/i);

    expect(clipById(clip.id)?.transitionIn).toEqual(
      expect.objectContaining({ type: "wipe", durationMs: 500 })
    );

    await pickOption(user, /transition direction/i, /^right$/i);
    expect(clipById(clip.id)?.transitionIn).toEqual(
      expect.objectContaining({ direction: "right" })
    );

    await commitField(user, /transition easing/i, "cubic-bezier(.2,0,.1,1)");
    expect(clipById(clip.id)?.transitionIn?.easing).toBe(
      "cubic-bezier(.2,0,.1,1)"
    );
  });

  it("clears the transition when the type goes back to auto", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip({
      transitionIn: { type: "crossfade", durationMs: 400 }
    });

    await openSection(user, "Transition");
    await pickOption(user, /transition type/i, /^auto$/i);

    expect(clipById(clip.id)?.transitionIn).toBeUndefined();
  });
});

describe("Mask section", () => {
  it("adds a mask from the header checkbox and edits its fields", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip();

    await user.click(screen.getByRole("checkbox", { name: /mask enabled/i }));
    expect(clipById(clip.id)?.mask).toEqual(
      expect.objectContaining({ kind: "rect", width: 1 })
    );

    await openSection(user, "Mask");
    await pickOption(user, /mask shape/i, /^ellipse$/i);
    expect(clipById(clip.id)?.mask?.kind).toBe("ellipse");

    await commitField(user, /mask feather/i, "12");
    expect(clipById(clip.id)?.mask?.featherPx).toBe(12);

    await user.click(screen.getByRole("switch", { name: /^invert$/i }));
    expect(clipById(clip.id)?.mask?.invert).toBe(true);
  });
});

describe("Matte section", () => {
  it("points the clip at another clip as its matte source", async () => {
    const user = userEvent.setup();
    renderInspector();
    const target = makeClip({
      name: "target",
      sourceType: "imported",
      mediaType: "video",
      durationMs: 2000
    });
    const source = makeClip({
      name: "matte-source",
      sourceType: "imported",
      mediaType: "shape",
      durationMs: 2000
    });
    seed([target, source], [target.id]);

    await openSection(user, "Matte");
    await pickOption(user, /matte source clip/i, /^matte-source$/i);

    expect(clipById(target.id)?.matte).toEqual({
      sourceClipId: source.id,
      mode: "alpha",
      invert: undefined
    });

    await pickOption(user, /matte mode/i, /^luma$/i);
    expect(clipById(target.id)?.matte?.mode).toBe("luma");
  });
});

describe("Effects section", () => {
  it("adds blur as an ordered effect instead of showing a dedicated section", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip();

    const blurFold = screen
      .queryAllByRole("button", { name: /^blur/i })
      .find((element) => element.getAttribute("aria-expanded") !== null);
    expect(blurFold).toBeUndefined();

    await openSection(user, "Effects");
    await user.click(screen.getByRole("button", { name: /^add effect$/i }));
    await user.click(screen.getByRole("button", { name: /^blur$/i }));

    expect(clipById(clip.id)?.effects).toEqual([
      expect.objectContaining({ type: "blur", enabled: true, radius: 8 })
    ]);

    const radius = screen.getByRole("slider", { name: /^radius$/i });
    act(() => radius.focus());
    await user.keyboard("{ArrowUp}");
    expect(clipById(clip.id)?.effects?.[0]).toEqual(
      expect.objectContaining({ radius: 8.5 })
    );
  });

  it("adds an effect, edits a field, and removes it", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip();

    await openSection(user, "Effects");
    await user.click(screen.getByRole("button", { name: /^add effect$/i }));
    await user.type(
      screen.getByRole("textbox", { name: /search effects/i }),
      "shadow"
    );
    await user.click(screen.getByRole("button", { name: /^drop shadow$/i }));

    expect(clipById(clip.id)?.effects).toEqual([
      expect.objectContaining({ type: "dropShadow", enabled: true, blur: 12 })
    ]);

    await commitField(user, /drop shadow blur/i, "30");
    expect(clipById(clip.id)?.effects?.[0]).toEqual(
      expect.objectContaining({ blur: 30 })
    );

    await user.click(
      screen.getByRole("button", { name: /remove drop shadow effect/i })
    );
    expect(clipById(clip.id)?.effects).toEqual([]);
  });

  it("reorders the chain using the keyboard without expanding the effects", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip({
      effects: [
        {
          id: "a",
          type: "vignette",
          enabled: true,
          amount: 0.4,
          softness: 0.5
        },
        { id: "b", type: "sharpen", enabled: true, amount: 0.5 }
      ]
    });

    await openSection(user, "Effects");
    act(() => screen.getByRole("button", { name: /reorder sharpen/i }).focus());
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");

    expect(clipById(clip.id)?.effects?.map((e) => e.id)).toEqual(["b", "a"]);
  });

  it("shows the active count and opens only the effect being edited", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip({
      effects: [
        { id: "a", type: "blur", enabled: true, radius: 8 },
        { id: "b", type: "glow", enabled: false, radius: 6, intensity: 1 }
      ]
    });

    expect(screen.getByText("1/2 active")).toBeVisible();
    await openSection(user, "Effects");
    expect(screen.queryByRole("slider", { name: /^radius$/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^blur$/i }));
    expect(screen.getByRole("slider", { name: /^radius$/i })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^glow$/i }));
    expect(screen.queryByRole("slider", { name: /^radius$/i })).toBeNull();
    expect(screen.getByRole("textbox", { name: /glow radius/i })).toBeVisible();
    await user.click(screen.getByRole("checkbox", { name: /glow enabled/i }));
    expect(clipById(clip.id)?.effects?.[1].enabled).toBe(true);
    expect(screen.getByText("2/2 active")).toBeVisible();
  });

  it("keeps the dedicated color effect in place when dragging the stack", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip({
      effects: [
        { id: "a", type: "blur", enabled: true, radius: 8 },
        { id: "inspector:color", type: "color", enabled: true, saturation: 1 },
        { id: "b", type: "glow", enabled: true, radius: 6, intensity: 1 }
      ]
    });
    await openSection(user, "Effects");
    const dataTransfer = {
      getData: () => "b",
      types: ["application/x-nodetool-clip-effect"]
    };
    fireEvent.drop(screen.getByRole("button", { name: /^blur$/i }), {
      dataTransfer
    });
    expect(clipById(clip.id)?.effects?.map((effect) => effect.id)).toEqual([
      "b",
      "inspector:color",
      "a"
    ]);
  });

  it("edits curve control points on a tone-curve graph", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip({
      effects: [
        {
          id: "curve",
          type: "curves",
          enabled: true,
          master: [
            { x: 0, y: 0 },
            { x: 1, y: 1 }
          ]
        }
      ]
    });

    await openSection(user, "Effects");
    await user.click(screen.getByRole("button", { name: /^curves$/i }));

    const graph = screen.getByRole("group", { name: /master tone curve/i });
    expect(
      screen.queryByRole("textbox", { name: /curve.*points/i })
    ).toBeNull();
    jest.spyOn(graph, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      toJSON: () => ({})
    });

    const surface = graph.querySelector("rect");
    if (!surface) throw new Error("Tone curve graph has no editing surface");
    fireEvent(
      surface,
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 50,
        clientY: 25
      })
    );

    expect(clipById(clip.id)?.effects?.[0]).toEqual(
      expect.objectContaining({
        master: [
          { x: 0, y: 0 },
          { x: 0.5, y: 0.75 },
          { x: 1, y: 1 }
        ]
      })
    );
  });
});

describe("Inspector control finder", () => {
  it("finds a control in a collapsed section and opens it from the keyboard", async () => {
    const user = userEvent.setup();
    renderInspector();
    seedVideoClip();
    expect(
      screen.queryByRole("textbox", { name: /playback speed/i })
    ).toBeNull();
    await user.type(
      screen.getByRole("textbox", { name: /search inspector sections/i }),
      "speed"
    );
    const results = screen.getByRole("region", {
      name: /matching inspector sections/i
    });
    expect(
      within(results).getByRole("button", { name: /^timing/i })
    ).toBeVisible();
    await user.keyboard("{Enter}");
    expect(
      screen.getByRole("textbox", { name: /playback speed/i })
    ).toBeVisible();
    expect(
      screen.queryByRole("region", { name: /matching inspector sections/i })
    ).toBeNull();
  });

  it("reports no matches and clears the search when the selection changes", async () => {
    const user = userEvent.setup();
    renderInspector();
    seedVideoClip();
    await user.type(
      screen.getByRole("textbox", { name: /search inspector sections/i }),
      "unmatched-control"
    );
    expect(screen.getByText("No matching sections")).toBeVisible();
    seedVideoClip({ name: "another clip" });
    expect(
      screen.getByRole("textbox", { name: /search inspector sections/i })
    ).toHaveValue("");
    expect(screen.queryByText("No matching sections")).toBeNull();
  });
});

describe("Text section", () => {
  it("edits the new text-style fields", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip({
      mediaType: "text",
      textStyle: {
        text: "Title",
        fontSizePx: 72,
        color: "#ffffff",
        align: "center"
      }
    });

    await openSection(user, "Text");
    await commitField(user, /letter spacing/i, "4");
    expect(clipById(clip.id)?.textStyle?.letterSpacingPx).toBe(4);

    await pickOption(user, /text vertical alignment/i, /^top$/i);
    expect(clipById(clip.id)?.textStyle?.verticalAlign).toBe("top");

    await user.click(screen.getByRole("switch", { name: /^stroke$/i }));
    expect(clipById(clip.id)?.textStyle?.stroke).toEqual({
      color: "#000000",
      widthPx: 2
    });

    await pickOption(user, /text fill type/i, /^linear gradient$/i);
    expect(clipById(clip.id)?.textStyle?.fill).toEqual(
      expect.objectContaining({ type: "linear", angle: 0 })
    );
  });

  // The family used to be a free-text field; T17 ships a catalog, so this
  // asserts the picker reaches the store rather than merely rendering.
  it("sets the font family from the shipped catalog", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip({
      mediaType: "text",
      textStyle: {
        text: "Title",
        fontSizePx: 72,
        color: "#ffffff",
        align: "center"
      }
    });

    await openSection(user, "Text");
    await pickOption(user, /text font family/i, /^Bebas Neue · portable$/);

    expect(clipById(clip.id)?.textStyle?.fontFamily).toBe("Bebas Neue");
  });
});

describe("Shape section", () => {
  it("edits the geometry and stroke of a shape clip", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip({
      mediaType: "shape",
      shapeStyle: {
        kind: "rect",
        fill: "#ff0000",
        x: 0,
        y: 0,
        width: 1,
        height: 1
      }
    });

    await openSection(user, "Shape");
    await pickOption(user, /shape kind/i, /^star$/i);
    expect(clipById(clip.id)?.shapeStyle?.kind).toBe("star");

    await commitField(user, /shape point count/i, "6");
    expect(clipById(clip.id)?.shapeStyle?.sides).toBe(6);

    await commitField(user, /shape dash pattern/i, "0.02, 0.01");
    expect(clipById(clip.id)?.shapeStyle?.dash).toEqual([0.02, 0.01]);
  });
});

describe("Custom animation curves", () => {
  it("adds a keyframe animation and edits a keyframe", async () => {
    const user = userEvent.setup();
    renderInspector();
    const clip = seedVideoClip();

    await openSection(user, "Animate");
    await pickOption(user, /new animation preset/i, /custom \(keyframes\)/i);
    await user.click(screen.getByRole("button", { name: /^add$/i }));

    expect(clipById(clip.id)?.animations?.[0]).toEqual(
      expect.objectContaining({
        preset: "custom",
        custom: {
          curves: [
            {
              property: "opacity",
              keyframes: [
                { t: 0, value: 0 },
                { t: 1, value: 1 }
              ]
            }
          ]
        }
      })
    );

    await pickOption(user, /in curve 1 property/i, /^rotation$/i);
    expect(clipById(clip.id)?.animations?.[0].custom?.curves[0].property).toBe(
      "rotation"
    );

    await commitField(user, /in curve 1 keyframe 2 value/i, "3.14");
    expect(
      clipById(clip.id)?.animations?.[0].custom?.curves[0].keyframes[1].value
    ).toBe(3.14);

    await commitField(
      user,
      /in curve 1 keyframe 2 easing/i,
      "spring(180,12,1)"
    );
    expect(
      clipById(clip.id)?.animations?.[0].custom?.curves[0].keyframes[1].easing
    ).toBe("spring(180,12,1)");
  });
});

describe("Group selected clips", () => {
  it("creates a group clip and parents the selection to it", async () => {
    const user = userEvent.setup();
    renderInspector();
    const first = makeClip({
      name: "a",
      sourceType: "imported",
      mediaType: "video",
      startMs: 500,
      durationMs: 1000
    });
    const second = makeClip({
      name: "b",
      sourceType: "imported",
      mediaType: "video",
      startMs: 2000,
      durationMs: 1000
    });
    seed([first, second], [first.id, second.id]);

    await user.click(
      screen.getByRole("button", { name: /group selected clips/i })
    );

    const group = useTimelineStore
      .getState()
      .clips.find((c) => c.mediaType === "group");
    expect(group).toEqual(
      expect.objectContaining({ startMs: 500, durationMs: 2500 })
    );
    expect(clipById(first.id)?.parentId).toBe(group?.id);
    expect(clipById(second.id)?.parentId).toBe(group?.id);
  });
});
