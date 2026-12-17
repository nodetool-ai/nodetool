import {
  EMPTY_CREATE_DRAFT,
  GLOBAL_CREATE_SESSION,
  MAX_CREATE_DRAFTS,
  clampCreateBatch,
  createDraftOf,
  inferCreateMode,
  useCreateViewStore
} from "../CreateViewStore";

const draft = (sessionId: string) => createDraftOf(useCreateViewStore.getState(), sessionId);

describe("CreateViewStore", () => {
  beforeEach(() => {
    useCreateViewStore.setState({ drafts: {} });
  });

  it("keeps the number of takes between 1 and 4", () => {
    const { setBatch } = useCreateViewStore.getState();
    setBatch("a", 9);
    expect(draft("a").batch).toBe(4);
    setBatch("a", 0);
    expect(draft("a").batch).toBe(1);
    expect(clampCreateBatch(Number.NaN)).toBe(1);
  });

  it("keeps each tab's draft apart", () => {
    const { setPrompt, setMode } = useCreateViewStore.getState();
    setPrompt("a", "a lighthouse");
    setMode("a", "video");
    setPrompt("b", "a harbour");
    expect(draft("a")).toMatchObject({ prompt: "a lighthouse", mode: "video" });
    expect(draft("b")).toMatchObject({ prompt: "a harbour", mode: "image" });
    expect(draft("unknown")).toBe(EMPTY_CREATE_DRAFT);
  });

  it("returns audio and video-clip kinds to their last sub-mode and infers from references", () => {
    const { setMode, setKind, addReferences, removeReference } =
      useCreateViewStore.getState();

    // Audio preserves Speech / Music across kind switches.
    setMode("a", "music");
    setKind("a", "image");
    expect(draft("a").mode).toBe("image");
    setKind("a", "audio");
    expect(draft("a").mode).toBe("music");

    // Video with a video attached preserves Extend across kind switches,
    // and reverts to text-to-video once the clip is removed.
    addReferences("a", [{ assetId: "clip-1", contentType: "video/mp4", name: "clip.mp4" }]);
    setMode("a", "extend");
    setKind("a", "image");
    expect(draft("a").mode).toBe("image");
    setKind("a", "video");
    expect(draft("a").mode).toBe("extend");

    removeReference("a", "clip-1");
    expect(draft("a").mode).toBe("video");
  });

  it("steps down inferred modes when references are removed", () => {
    const img1 = { assetId: "img-1", contentType: "image/png", name: "1.png" };
    const img2 = { assetId: "img-2", contentType: "image/png", name: "2.png" };
    const clip = { assetId: "vid-1", contentType: "video/mp4", name: "clip.mp4" };
    const { setMode, addReferences, removeReference } =
      useCreateViewStore.getState();

    setMode("img-session", "image_edit");
    addReferences("img-session", [img1]);
    removeReference("img-session", "img-1");
    expect(draft("img-session").mode).toBe("image");

    setMode("vid-session", "reference_to_video");
    addReferences("vid-session", [img1, img2]);
    removeReference("vid-session", "img-2");
    expect(draft("vid-session").mode).toBe("image_to_video");
    removeReference("vid-session", "img-1");
    expect(draft("vid-session").mode).toBe("video");

    setMode("clip-session", "extend");
    addReferences("clip-session", [clip, img1]);
    removeReference("clip-session", "vid-1");
    expect(draft("clip-session").mode).toBe("image_to_video");
  });

  describe("inferCreateMode", () => {
    const img1 = { assetId: "img-1", contentType: "image/png", name: "1.png" };
    const img2 = { assetId: "img-2", contentType: "image/png", name: "2.png" };
    const clip = { assetId: "vid-1", contentType: "video/mp4", name: "clip.mp4" };

    it("infers image modes from image attachments and model capabilities", () => {
      expect(inferCreateMode("image", [], "image_edit")).toBe("image");
      expect(inferCreateMode("image", [clip], "image")).toBe("image");
      expect(inferCreateMode("image", [img1], "image")).toBe("image_edit");
      expect(
        inferCreateMode("image", [img1], "image", { supportsImageReferences: true })
      ).toBe("image");
      expect(
        inferCreateMode("image", [img1], "image_edit", { supportsImageReferences: true })
      ).toBe("image_edit");
    });

    it("infers video modes from image and video attachments", () => {
      expect(inferCreateMode("video", [], "extend")).toBe("video");
      expect(inferCreateMode("video", [img1], "video")).toBe("image_to_video");
      expect(inferCreateMode("video", [img1, img1], "video")).toBe("image_to_video");
      expect(inferCreateMode("video", [img1, img2], "image_to_video")).toBe(
        "reference_to_video"
      );
      expect(inferCreateMode("video", [clip], "video")).toBe("retake");
      expect(inferCreateMode("video", [clip], "extend")).toBe("extend");
      expect(inferCreateMode("video", [clip, img1], "video")).toBe("retake");
    });

    it("preserves speech vs music in audio regardless of attachments", () => {
      expect(inferCreateMode("audio", [img1], "audio")).toBe("audio");
      expect(inferCreateMode("audio", [clip], "music")).toBe("music");
    });
  });

  it("attaches each asset once and removes it by id", () => {
    const picture = { assetId: "a", contentType: "image/png", name: "a" };
    const { addReferences, removeReference } = useCreateViewStore.getState();
    addReferences("s", [picture, picture]);
    addReferences("s", [picture, { assetId: "b", contentType: "video/mp4", name: "b" }]);
    expect(draft("s").references.map((item) => item.assetId)).toEqual(["a", "b"]);
    removeReference("s", "a");
    expect(draft("s").references.map((item) => item.assetId)).toEqual(["b"]);
  });

  it("starts a session in the mode and with the prompt it was opened with", () => {
    const picture = { assetId: "a", contentType: "image/png", name: "a" };
    useCreateViewStore.getState().startSession("s", {
      mode: "image_to_video",
      prompt: "waves",
      references: [picture, picture]
    });
    expect(draft("s")).toMatchObject({
      mode: "image_to_video",
      prompt: "waves",
      scope: "session",
      titled: false
    });
    expect(draft("s").references).toHaveLength(1);
    expect(draft("s").kindModes.video).toBe("image_to_video");
  });

  it("keeps only the newest drafts", () => {
    const { setPrompt } = useCreateViewStore.getState();
    for (let index = 0; index <= MAX_CREATE_DRAFTS; index++) {
      setPrompt(`s${index}`, `${index}`);
    }
    const ids = Object.keys(useCreateViewStore.getState().drafts);
    expect(ids).toHaveLength(MAX_CREATE_DRAFTS);
    expect(ids).not.toContain("s0");
    setPrompt("s1", "touched");
    expect(Object.keys(useCreateViewStore.getState().drafts).at(-1)).toBe("s1");
  });

  it("moves the single draft of the old Create view to its session", async () => {
    const persist = useCreateViewStore.persist;
    const options = persist.getOptions();
    const migrated = await options.migrate?.(
      { mode: "video", prompt: "old", batch: 2, references: [] },
      1
    );
    expect(migrated).toEqual({
      drafts: { [GLOBAL_CREATE_SESSION]: { mode: "video", prompt: "old", batch: 2, references: [] } }
    });
    const merged = options.merge?.(migrated, useCreateViewStore.getState());
    expect(merged?.drafts[GLOBAL_CREATE_SESSION]).toMatchObject({
      mode: "video",
      prompt: "old",
      batch: 2,
      scope: "session"
    });
  });
});
