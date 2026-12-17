import { describe, it, expect } from "vitest";
import {
  applyEntityReferences,
  injectEntityDescriptors
} from "../src/providers/entity-references.js";
import { FakeProvider } from "../src/providers/fake-provider.js";
import type {
  EntityReference,
  ImageToImageParams,
  ImageToVideoParams,
  ReferenceToVideoInputs,
  ReferenceToVideoParams,
  TextToImageParams,
  TextToVideoParams
} from "../src/providers/types.js";

const model = { id: "m", name: "m", provider: "fake" };

const marta: EntityReference = {
  name: "Marta",
  descriptor: "red-haired detective in a beige trench coat"
};
const harborImage = new Uint8Array([1, 2, 3]);
const harbor: EntityReference = {
  name: "Harbor",
  descriptor: "foggy industrial harbor at night",
  image: harborImage
};

describe("injectEntityDescriptors", () => {
  it("appends a consistency block", () => {
    expect(injectEntityDescriptors("a shot", [marta])).toBe(
      "a shot\n\nConsistency references:\n- Marta: red-haired detective in a beige trench coat"
    );
  });

  it("stands alone on an empty prompt and skips descriptor-less entities", () => {
    expect(injectEntityDescriptors("", [marta])).toBe(
      "Consistency references:\n- Marta: red-haired detective in a beige trench coat"
    );
    expect(injectEntityDescriptors("a shot", [{ name: "X" }])).toBe("a shot");
  });
});

describe("applyEntityReferences", () => {
  it("expands the prompt and strips entities on textToImage", () => {
    const params: TextToImageParams = {
      model,
      prompt: "a shot",
      entities: [marta, harbor]
    };
    const [out] = applyEntityReferences("textToImage", [params]) as [
      TextToImageParams
    ];
    expect(out.prompt).toContain("Consistency references:");
    expect(out.prompt).toContain("- Harbor: foggy industrial harbor at night");
    expect(out.entities).toBeUndefined();
    // Original params untouched.
    expect(params.prompt).toBe("a shot");
    expect(params.entities).toHaveLength(2);
  });

  it("appends reference images and attributes descriptors to their image position", () => {
    const source = new Uint8Array([9]);
    const params: ImageToImageParams = {
      model,
      prompt: "restyle",
      entities: [marta, harbor]
    };
    const [images, out] = applyEntityReferences("imageToImage", [
      [source],
      params
    ]) as [Uint8Array[], ImageToImageParams];
    expect(images).toEqual([source, harborImage]);
    // Position counts the caller's source image: harbor lands at Image 2.
    expect(out.prompt).toBe(
      "restyle\n\nConsistency references:\n" +
        "- Marta: red-haired detective in a beige trench coat\n" +
        "- Image 2 (Harbor): foggy industrial harbor at night"
    );
    expect(out.entities).toBeUndefined();
  });

  it("attributes an image-only entity without a descriptor tail", () => {
    const [images, out] = applyEntityReferences("imageToImage", [
      [],
      { model, prompt: "compose", entities: [{ name: "Harbor", image: harborImage }] }
    ]) as [Uint8Array[], ImageToImageParams];
    expect(images).toEqual([harborImage]);
    expect(out.prompt).toBe(
      "compose\n\nConsistency references:\n- Image 1 (Harbor)"
    );
  });

  it("keeps the start frame unchanged on imageToVideo and appends entity images to params.references", () => {
    const frame = new Uint8Array([7]);
    const existingRef = { name: "Existing", image: new Uint8Array([4, 5]) };
    const params: ImageToVideoParams = {
      model,
      prompt: "pan left",
      references: [existingRef],
      entities: [marta, harbor]
    };
    const [outFrame, outParams] = applyEntityReferences("imageToVideo", [
      frame,
      params
    ]) as [Uint8Array, ImageToVideoParams];
    expect(outFrame).toBe(frame);
    expect(outParams.prompt).toContain("Consistency references:");
    expect(outParams.prompt).toContain("- Harbor: foggy industrial harbor at night");
    expect(outParams.references).toEqual([
      existingRef,
      { name: "Harbor", image: harborImage }
    ]);
    expect(outParams.entities).toBeUndefined();
    expect(params.references).toEqual([existingRef]);
  });

  it("appends entity images to params.references on textToVideo", () => {
    const params: TextToVideoParams = {
      model,
      prompt: "rainy docks",
      entities: [marta, harbor]
    };
    const [outParams] = applyEntityReferences("textToVideo", [params]) as [
      TextToVideoParams
    ];
    expect(outParams.prompt).toContain("Consistency references:");
    expect(outParams.references).toEqual([
      { name: "Harbor", image: harborImage }
    ]);
    expect(outParams.entities).toBeUndefined();
    expect(params.references).toBeUndefined();
  });

  it("appends entity images to inputs.images on referenceToVideo and attributes their position", () => {
    const wired = new Uint8Array([9]);
    const inputs: ReferenceToVideoInputs = { images: [wired], videos: [] };
    const params: ReferenceToVideoParams = {
      model,
      prompt: "orbit around Harbor",
      entities: [marta, harbor]
    };
    const [outInputs, outParams] = applyEntityReferences("referenceToVideo", [
      inputs,
      params
    ]) as [ReferenceToVideoInputs, ReferenceToVideoParams];
    expect(outInputs.images).toEqual([wired, harborImage]);
    expect(outInputs.videos).toEqual([]);
    expect(outParams.prompt).toBe(
      "orbit around Harbor\n\nConsistency references:\n" +
        "- Marta: red-haired detective in a beige trench coat\n" +
        "- Image 2 (Harbor): foggy industrial harbor at night"
    );
    expect(outParams.references).toBeUndefined();
    expect(outParams.entities).toBeUndefined();
    expect(inputs.images).toEqual([wired]);
  });

  it("adds Entity images to video edit reference inputs without changing the source", () => {
    const source = new Uint8Array([7]);
    const explicit = new Uint8Array([8]);
    const params = { model, prompt: "Keep the harbor", referenceImages: [explicit], entities: [harbor] };
    const args = applyEntityReferences("videoToVideo", [source, params]);
    expect(args[0]).toBe(source);
    expect(args[1]).toEqual({
      model, prompt: "Keep the harbor\n\nConsistency references:\n- Harbor: foggy industrial harbor at night",
      referenceImages: [explicit, harborImage]
    });
    expect(params.referenceImages).toEqual([explicit]);
    expect(params.entities).toEqual([harbor]);
    expect(applyEntityReferences("videoToVideo", args)).toBe(args);
  });

  it("passes through untouched without entities or on unrelated methods", () => {
    const args = [{ model, prompt: "a shot" }];
    expect(applyEntityReferences("textToImage", args)).toBe(args);
    const upscale = [new Uint8Array([1]), { model, entities: [marta] }];
    expect(applyEntityReferences("upscaleImage", upscale)).toBe(upscale);
  });

  it("applies exactly once through the provider's batch fallback", async () => {
    const seen: Array<{ images: Uint8Array[]; params: ImageToImageParams }> =
      [];
    class Probe extends FakeProvider {
      override async imageToImage(
        images: Uint8Array[],
        params: ImageToImageParams
      ): Promise<Uint8Array> {
        seen.push({ images, params });
        return new Uint8Array([0]);
      }
    }
    const provider = new Probe();
    await provider.imageToImages(
      [new Uint8Array([9])],
      { model, prompt: "restyle", entities: [harbor] },
      2
    );
    expect(seen).toHaveLength(2);
    for (const call of seen) {
      expect(call.images).toHaveLength(2);
      expect(call.params.entities).toBeUndefined();
      const block = call.params.prompt.indexOf("Consistency references:");
      expect(block).toBeGreaterThan(-1);
      expect(
        call.params.prompt.indexOf("Consistency references:", block + 1)
      ).toBe(-1);
    }
  });
});
