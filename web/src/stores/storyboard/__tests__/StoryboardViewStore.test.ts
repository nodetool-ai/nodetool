import {
  DEFAULT_CARD_SIZE,
  MAX_CARD_SIZE,
  MIN_CARD_SIZE,
  useStoryboardViewStore
} from "../../../editor_host/storyboard/StoryboardViewStore";

beforeEach(() => {
  useStoryboardViewStore.setState({
    cardSize: DEFAULT_CARD_SIZE,
    stillsOnly: false
  });
});

describe("StoryboardViewStore", () => {
  it("starts at the size the grid had before the slider", () => {
    expect(useStoryboardViewStore.getState().cardSize).toBe(DEFAULT_CARD_SIZE);
  });

  it("clamps the card size to the slider's range", () => {
    const { setCardSize } = useStoryboardViewStore.getState();
    setCardSize(4);
    expect(useStoryboardViewStore.getState().cardSize).toBe(MIN_CARD_SIZE);
    setCardSize(500);
    expect(useStoryboardViewStore.getState().cardSize).toBe(MAX_CARD_SIZE);
    setCardSize(Number.NaN);
    expect(useStoryboardViewStore.getState().cardSize).toBe(DEFAULT_CARD_SIZE);
    setCardSize(48);
    expect(useStoryboardViewStore.getState().cardSize).toBe(48);
  });

  it("shows clips until stills mode is turned on", () => {
    expect(useStoryboardViewStore.getState().stillsOnly).toBe(false);
    useStoryboardViewStore.getState().setStillsOnly(true);
    expect(useStoryboardViewStore.getState().stillsOnly).toBe(true);
  });
});
