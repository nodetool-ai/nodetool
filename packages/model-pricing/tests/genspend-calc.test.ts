/**
 * The parameter-aware calculator. Its arithmetic is the port of `priceCase` in
 * `scripts/genspend/parity-check.mjs`, which the nightly sync asserts against
 * GenSpend's own `/quote`; these tests pin the rules against fixtures so they
 * do not churn when the nightly catalog moves a price.
 */
import { describe, expect, it } from "vitest";
import type { GenspendPrice } from "../src/genspend-catalog.js";
import {
  formatUsd,
  isParameterPriceable,
  normalizeResolution,
  priceGenspendEntry
} from "../src/genspend-calc.js";

/** A laddered per-second video model with a re-rate scoped to 720p. */
const LADDER: GenspendPrice = {
  unit_price: 0.205,
  billing_unit: "seconds",
  unit_class: "per-video-second",
  model_slug: "ladder-2",
  match: "provider-id",
  live: true,
  source_url: "https://example.test/ladder",
  variants: [
    {
      price_usd: 1.04,
      unit_class: "per-video-second",
      resolution: "4K",
      video_input: false,
      is_base: false
    },
    {
      price_usd: 0.51,
      unit_class: "per-video-second",
      resolution: "1080p",
      video_input: false,
      is_base: false
    },
    {
      price_usd: 0.205,
      unit_class: "per-video-second",
      resolution: "720p",
      video_input: false,
      is_base: true
    },
    {
      price_usd: 0.095,
      unit_class: "per-video-second",
      resolution: "480p",
      video_input: false,
      is_base: false
    }
  ],
  surcharges: [
    {
      kind: "input_video_second",
      spec: "720p",
      unit_price_usd: 0.125,
      free_allowance: 0
    }
  ],
  clip_seconds: { min: 4, max: 15 }
};

/** A flat per-image model with an additive reference-image surcharge. */
const IMAGE_WITH_REFS: GenspendPrice = {
  unit_price: 0.04,
  billing_unit: "images",
  unit_class: "per-image",
  model_slug: "refs-1",
  match: "catalog",
  live: false,
  source_url: "https://example.test/refs",
  surcharges: [
    { kind: "input_image", unit_price_usd: 0.01, free_allowance: 4 },
    {
      kind: "per_request",
      unit_price_usd: 0.03,
      free_allowance: 0,
      label: "prompt expansion"
    }
  ]
};

/** A per-image model laddered by megapixel rung, in GenSpend's own spelling. */
const IMAGE_LADDER: GenspendPrice = {
  unit_price: 0.04,
  billing_unit: "images",
  unit_class: "per-image",
  model_slug: "image-ladder",
  match: "catalog",
  live: false,
  source_url: "https://example.test/image-ladder",
  variants: [
    {
      price_usd: 0.04,
      unit_class: "per-image",
      resolution: "1K",
      is_base: true
    },
    {
      price_usd: 0.09,
      unit_class: "per-image",
      resolution: "2K",
      is_base: false
    },
    {
      price_usd: 0.19,
      unit_class: "per-image",
      resolution: "4K",
      is_base: false
    }
  ]
};

describe("priceGenspendEntry", () => {
  it("narrows the ladder to the stated resolution and multiplies by seconds", () => {
    const price = priceGenspendEntry(LADDER, { resolution: "1080p", seconds: 5 });
    expect(price.declined).toBeUndefined();
    expect(price.unit_price).toBeCloseTo(2.55, 10);
    expect(price.breakdown).toContain("5 s");
    expect(price.breakdown).toContain("1080p");
  });

  it("prices the cheaper rung when the node states it", () => {
    expect(
      priceGenspendEntry(LADDER, { resolution: "480p", seconds: 5 }).unit_price
    ).toBeCloseTo(0.475, 10);
  });

  it("declines a stated resolution the provider does not publish", () => {
    const price = priceGenspendEntry(LADDER, { resolution: "2K", seconds: 5 });
    expect(price.declined).toBe("no published price at 2K");
    expect(price.unit_price).toBe(0);
  });

  it("prices the base-spec rung with an assumption when resolution is unset", () => {
    const price = priceGenspendEntry(LADDER, { seconds: 5 });
    expect(price.unit_price).toBeCloseTo(1.025, 10);
    expect(price.assumptions?.join(" ")).toContain("720p");
  });

  it("reads 768p as the 720p tier rather than declining it", () => {
    expect(normalizeResolution("768p")).toBe("720p");
    expect(
      priceGenspendEntry(LADDER, { resolution: "768p", seconds: 5 }).unit_price
    ).toBeCloseTo(1.025, 10);
  });

  it("treats an unrecognized resolution as unset — an assumption, not a guess", () => {
    const price = priceGenspendEntry(LADDER, { resolution: "cinematic", seconds: 5 });
    expect(price.declined).toBeUndefined();
    expect(price.unit_price).toBeCloseTo(1.025, 10);
    expect(price.assumptions?.join(" ")).toContain("cinematic");
  });

  it("declines a duration outside the receipted clip envelope", () => {
    expect(priceGenspendEntry(LADDER, { seconds: 30 }).declined).toContain(
      "above the receipted clip envelope"
    );
    expect(priceGenspendEntry(LADDER, { seconds: 2 }).declined).toContain(
      "below the receipted clip envelope"
    );
  });

  it("declines every duration when the model publishes no clip length", () => {
    const noClip: GenspendPrice = { ...LADDER, clip_seconds: null };
    expect(priceGenspendEntry(noClip, { seconds: 5 }).declined).toBe(
      "no receipted clip length for this model"
    );
    expect(priceGenspendEntry(noClip, {}).declined).toBe(
      "no receipted clip length for this model"
    );
  });

  it("prices the shortest receipted clip with an assumption when duration is unset", () => {
    const price = priceGenspendEntry(LADDER, { resolution: "720p" });
    expect(price.unit_price).toBeCloseTo(0.82, 10); // 4 s minimum × $0.205
    expect(price.assumptions?.join(" ")).toContain("duration not set");
  });

  it("prices one second when the model publishes no envelope at all", () => {
    const { clip_seconds: _clip, ...unbounded } = LADDER;
    const price = priceGenspendEntry(unbounded as GenspendPrice, {
      resolution: "720p"
    });
    expect(price.unit_price).toBeCloseTo(0.205, 10);
    expect(price.assumptions?.join(" ")).toContain("duration not set");
  });

  it("takes the audio rung when the node asks for audio", () => {
    const audio: GenspendPrice = {
      ...LADDER,
      variants: [
        {
          price_usd: 0.1,
          unit_class: "per-video-second",
          resolution: "1080p",
          with_audio: false,
          is_base: true
        },
        {
          price_usd: 0.2,
          unit_class: "per-video-second",
          resolution: "1080p",
          with_audio: true,
          is_base: false
        }
      ],
      surcharges: []
    };
    expect(
      priceGenspendEntry(audio, { resolution: "1080p", seconds: 5 }).unit_price
    ).toBeCloseTo(0.5, 10);
    expect(
      priceGenspendEntry(audio, { resolution: "1080p", seconds: 5, withAudio: true })
        .unit_price
    ).toBeCloseTo(1.0, 10);
  });

  it("prices a per-generation duration rung without multiplying by seconds", () => {
    const perGeneration: GenspendPrice = {
      ...LADDER,
      variants: [
        {
          price_usd: 0.28,
          unit_class: "per-generation",
          resolution: "720p",
          duration_seconds: 6,
          is_base: true
        },
        {
          price_usd: 0.56,
          unit_class: "per-generation",
          resolution: "720p",
          duration_seconds: 10,
          is_base: false
        }
      ],
      surcharges: [],
      clip_seconds: { set: [6, 10] }
    };
    expect(
      priceGenspendEntry(perGeneration, { resolution: "720p", seconds: 10 }).unit_price
    ).toBeCloseTo(0.56, 10);
    expect(
      priceGenspendEntry(perGeneration, { resolution: "720p", seconds: 7 }).declined
    ).toBe("no published price at 7s");
  });

  it("adds reference images only past the free allowance", () => {
    expect(
      priceGenspendEntry(IMAGE_WITH_REFS, { referenceImages: 3 }).unit_price
    ).toBeCloseTo(0.04, 10);
    const past = priceGenspendEntry(IMAGE_WITH_REFS, { referenceImages: 8 });
    expect(past.unit_price).toBeCloseTo(0.08, 10);
    expect(past.breakdown).toContain("4 ref images");
  });

  it("warns instead of guessing when reference images are unpriced", () => {
    const price = priceGenspendEntry(LADDER, {
      resolution: "720p",
      seconds: 5,
      referenceImages: 2
    });
    expect(price.unit_price).toBeCloseTo(1.025, 10);
    expect(price.warnings?.join(" ")).toContain("lower bound");
  });

  it("re-rates the whole job on a scoped reference-video rate", () => {
    const price = priceGenspendEntry(LADDER, {
      resolution: "720p",
      seconds: 5,
      referenceVideoSeconds: 5
    });
    // Replaces the generation cost: $0.125 × (5 out + 5 in), not added to it.
    expect(price.unit_price).toBeCloseTo(1.25, 10);
  });

  it("declines the re-rate, not the step, when no rate is scoped to the resolution", () => {
    const price = priceGenspendEntry(LADDER, {
      resolution: "480p",
      seconds: 5,
      referenceVideoSeconds: 5
    });
    expect(price.unit_price).toBeCloseTo(0.475, 10);
    expect(price.warnings?.join(" ")).toContain("no video-input rate");
  });

  it("surfaces per_request extras without summing them", () => {
    const price = priceGenspendEntry(IMAGE_WITH_REFS, {});
    expect(price.unit_price).toBeCloseTo(0.04, 10);
    expect(price.warnings?.join(" ")).toContain("prompt expansion");
  });

  it("declines an entry with an open quote discrepancy", () => {
    const flagged: GenspendPrice = {
      ...IMAGE_WITH_REFS,
      data_flags: [{ kind: "quote_mismatch", severity: "quote_wrong" }]
    };
    expect(priceGenspendEntry(flagged, {}).declined).toContain("discrepancy");
  });

  it("prices a spec_gap entry at its base spec and warns off it", () => {
    const gapped: GenspendPrice = {
      ...IMAGE_WITH_REFS,
      surcharges: [],
      data_flags: [{ kind: "missing_ladder", severity: "spec_gap" }]
    };
    const price = priceGenspendEntry(gapped, {});
    expect(price.unit_price).toBeCloseTo(0.04, 10);
    expect(price.warnings?.join(" ")).toContain("base spec");
  });

  it("prices a flat entry with no grid exactly as the scalar did", () => {
    const flat: GenspendPrice = { ...IMAGE_WITH_REFS, surcharges: [] };
    expect(priceGenspendEntry(flat, {}).unit_price).toBe(flat.unit_price);
  });

  it("reports the duration and rung it priced, not only the prose", () => {
    const price = priceGenspendEntry(LADDER, { resolution: "1080p", seconds: 5 });
    expect(price.seconds).toBe(5);
    expect(price.resolution).toBe("1080p");
  });

  it("reads a megapixel size onto the image grid's rung", () => {
    // 1024×1024 is 1.05 MP: the 1K rung, which normalizes to 1MP.
    const priced = priceGenspendEntry(IMAGE_LADDER, { megapixels: 1.05 });
    expect(priced.unit_price).toBeCloseTo(0.04, 10);
    expect(priced.assumptions?.join(" ")).toContain("1MP");
    // 2048×2048 is 4.19 MP — the 2K rung, a different price.
    expect(
      priceGenspendEntry(IMAGE_LADDER, { megapixels: 4.19 }).unit_price
    ).toBeCloseTo(0.09, 10);
  });

  it("ignores a megapixel size when the node named a resolution", () => {
    const priced = priceGenspendEntry(IMAGE_LADDER, {
      resolution: "4K",
      megapixels: 1.05
    });
    expect(priced.unit_price).toBeCloseTo(0.19, 10);
  });

  it("leaves a megapixel count far off every rung unpriced by it", () => {
    // 40 MP is 2.5× the largest rung — naming one would invent a price.
    const priced = priceGenspendEntry(IMAGE_LADDER, { megapixels: 40 });
    expect(priced.assumptions?.join(" ")).not.toContain("MP output size");
    expect(priced.unit_price).toBeCloseTo(0.04, 10);
  });

  it("honors an entry-pinned tier on alias and variant entries instead of the offering base tier", () => {
    const aliasedQuality: GenspendPrice = {
      unit_price: 0.025,
      billing_unit: "images",
      unit_class: "per-image",
      model_slug: "ideogram-4",
      match: "alias",
      live: true,
      source_url: "https://example.test/ideogram-4",
      tier: "quality",
      variants: [
        { price_usd: 0.008, unit_class: "per-image", tier: "turbo", is_base: true },
        { price_usd: 0.025, unit_class: "per-image", tier: "quality", is_base: false }
      ]
    };
    expect(priceGenspendEntry(aliasedQuality, {}).unit_price).toBeCloseTo(0.025, 10);

    const variantPro: GenspendPrice = {
      unit_price: 0.539,
      billing_unit: "seconds",
      unit_class: "per-video-second",
      model_slug: "hailuo-2.3",
      match: "variant",
      live: true,
      source_url: "https://example.test/hailuo-2.3",
      tier: "pro",
      variants: [
        { price_usd: 0.308, unit_class: "per-video-second", tier: "standard", is_base: true },
        { price_usd: 0.539, unit_class: "per-video-second", tier: "pro", is_base: false },
        { price_usd: 0.209, unit_class: "per-video-second", tier: "fast", is_base: false }
      ]
    };
    expect(priceGenspendEntry(variantPro, { seconds: 5 }).unit_price).toBeCloseTo(2.695, 10);
  });

  it("keeps the pinned variant row when sibling rows share the same tier", () => {
    const fluxUltra: GenspendPrice = {
      unit_price: 0.06,
      billing_unit: "images",
      unit_class: "per-image",
      model_slug: "flux-1.1-pro",
      match: "variant",
      live: true,
      source_url: "https://example.test/flux-1.1-pro",
      tier: "pro",
      variants: [
        { price_usd: 0.04, unit_class: "per-image", tier: "pro", is_base: true },
        { price_usd: 0.05, unit_class: "per-image", tier: "pro", is_base: false },
        { price_usd: 0.06, unit_class: "per-image", tier: "pro", is_base: false }
      ]
    };
    expect(priceGenspendEntry(fluxUltra, {}).unit_price).toBeCloseTo(0.06, 10);
  });

  it("falls back to entry.unit_price when resolution is unset and variants lack an is_base row", () => {
    const noBaseVariant: GenspendPrice = {
      unit_price: 0.03,
      billing_unit: "images",
      unit_class: "per-image",
      model_slug: "flux-2-pro",
      match: "provider-id",
      live: true,
      source_url: "https://example.test/flux-2-pro",
      variants: [
        { price_usd: 0.045, unit_class: "per-image", resolution: "1080p", is_base: false }
      ]
    };
    const unset = priceGenspendEntry(noBaseVariant, {});
    expect(unset.unit_price).toBeCloseTo(0.03, 10);
    expect(unset.resolution).toBeUndefined();
    expect(unset.assumptions?.join(" ")).toContain("base spec");

    const explicit = priceGenspendEntry(noBaseVariant, { resolution: "1080p" });
    expect(explicit.unit_price).toBeCloseTo(0.045, 10);
    expect(explicit.resolution).toBe("1080p");

    expect(priceGenspendEntry(noBaseVariant, { resolution: "4K" }).declined).toBe(
      "no published price at 4K"
    );
  });

  it("applies a resolution-scoped input_video_second re-rate using the resolved base-spec resolution", () => {
    // LADDER's base spec is 720p and its input_video_second surcharge is scoped to 720p.
    const price = priceGenspendEntry(LADDER, {
      seconds: 5,
      referenceVideoSeconds: 5
    });
    expect(price.unit_price).toBeCloseTo(1.25, 10);
    expect(price.resolution).toBe("720p");
    expect(price.warnings).toBeUndefined();

    // When the base spec is 480p and only 720p has a video-input rate, keep generation cost + warn.
    const base480: GenspendPrice = {
      ...LADDER,
      unit_price: 0.095,
      variants: LADDER.variants!.map((v) => ({
        ...v,
        is_base: v.resolution === "480p"
      }))
    };
    const fallback = priceGenspendEntry(base480, {
      seconds: 5,
      referenceVideoSeconds: 5
    });
    expect(fallback.unit_price).toBeCloseTo(0.475, 10);
    expect(fallback.warnings?.join(" ")).toContain("no video-input rate");
  });
});

describe("formatUsd", () => {
  it("writes a sub-cent price in decimals, never in exponent form", () => {
    expect(formatUsd(0.0000003)).toBe("$0.0000003");
    expect(formatUsd(0.0000003)).not.toContain("e");
    expect(formatUsd(0.004)).toBe("$0.004");
  });

  it("keeps the three-decimal form above a cent", () => {
    expect(formatUsd(0.205)).toBe("$0.205");
    expect(formatUsd(2)).toBe("$2");
  });
});

describe("isParameterPriceable", () => {
  it("is true for a published grid and for a per-second class", () => {
    expect(isParameterPriceable(LADDER)).toBe(true);
    expect(isParameterPriceable(IMAGE_LADDER)).toBe(true);
    expect(
      isParameterPriceable({ ...IMAGE_WITH_REFS, surcharges: [], unit_class: "per-video-second" })
    ).toBe(true);
  });

  it("is true for an entry carrying an input surcharge", () => {
    expect(isParameterPriceable(IMAGE_WITH_REFS)).toBe(true);
  });

  it("is false for a flat per-image entry with nothing to narrow", () => {
    expect(
      isParameterPriceable({ ...IMAGE_WITH_REFS, surcharges: [] })
    ).toBe(false);
  });
});
