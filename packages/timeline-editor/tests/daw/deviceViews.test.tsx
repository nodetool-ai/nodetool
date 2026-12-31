// @vitest-environment jsdom
import { Suspense } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FABLE_EFFECT_KINDS } from "@nodetool-ai/timeline";
import {
  fxView,
  instrumentView,
  type FxDeviceViewProps,
  type InstrumentDeviceViewProps
} from "../../src/components/daw/devices/deviceViews.js";

const loaded = vi.hoisted(() => ({ drum: false, effects: false }));
vi.mock("@nodetool-ai/ui", () => ({ LoadingSpinner: () => null }));
vi.mock("../../src/components/daw/devices/Dr1DeviceView.js", () => {
  loaded.drum = true;
  return { default: ({ trackId }: InstrumentDeviceViewProps) => <output>{trackId}</output> };
});
vi.mock("../../src/components/daw/fx/FableFxDeviceView.js", () => {
  loaded.effects = true;
  return {
    FABLE_FX_VIEWS: {
      eq: ({ trackId, effectId }: FxDeviceViewProps) => (
        <output>{trackId ?? "master"}/{effectId}</output>
      )
    }
  };
});

afterEach(cleanup);

it("offers stable instrument and effect views without a registration import", () => {
  for (const type of ["drum", "bass", "wavetable", "vst"] as const) {
    const view = instrumentView(type);
    expect(view).not.toBeNull();
    expect(instrumentView(type)).toBe(view);
  }
  for (const kind of FABLE_EFFECT_KINDS) {
    const view = fxView(`fable:${kind}`);
    expect(view).not.toBeNull();
    expect(fxView(`fable:${kind}`)).toBe(view);
  }
  expect(instrumentView(undefined)).toBeNull();
  expect(instrumentView("sampler")).toBeNull();
  expect(fxView("fable:unknown")).toBeNull();
  expect(fxView("constructor")).toBeNull();
});

it("loads an inline effect independently, then resolves the requested instrument", async () => {
  const { FableFxInline } = await import("../../src/components/daw/fx/FableFxInline.js");
  expect(loaded).toEqual({ drum: false, effects: false });
  const rack = render(<FableFxInline kind="eq" trackId={null} effectId="tone" />);
  expect(await screen.findByText("master/tone")).toBeTruthy();
  expect(loaded).toEqual({ drum: false, effects: true });

  const Drum = instrumentView("drum");
  if (!Drum) {
    throw new Error("Missing drum view");
  }
  rack.rerender(<Suspense fallback={null}><Drum trackId="kit" /></Suspense>);
  expect(await screen.findByText("kit")).toBeTruthy();
  expect(loaded.drum).toBe(true);
});
