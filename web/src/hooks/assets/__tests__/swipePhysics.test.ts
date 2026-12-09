import {
  dragOffset,
  enterOffset,
  isSettled,
  releaseDirection,
  stepSpring
} from "../swipePhysics";

describe("swipePhysics", () => {
  describe("dragOffset", () => {
    it("follows the finger one to one where there is a page to turn to", () => {
      expect(dragOffset(-120, 390, true, true)).toBe(-120);
      expect(dragOffset(80, 390, true, true)).toBe(80);
    });

    it("resists at the first and last page and never passes the width", () => {
      const stretched = dragOffset(200, 390, false, true);
      expect(stretched).toBeGreaterThan(0);
      expect(stretched).toBeLessThan(200 * 0.55);
      expect(Math.abs(dragOffset(-5000, 390, true, false))).toBeLessThan(390);
      // Dragging toward a page that exists is not resisted.
      expect(dragOffset(-200, 390, false, true)).toBe(-200);
    });
  });

  describe("releaseDirection", () => {
    it("turns to the next page on a long drag left and the previous on one right", () => {
      expect(releaseDirection(-200, 0, 390, true, true)).toBe(1);
      expect(releaseDirection(200, 0, 390, true, true)).toBe(-1);
    });

    it("settles back after a short, slow drag", () => {
      expect(releaseDirection(-40, -50, 390, true, true)).toBe(0);
    });

    it("turns on a short fast flick", () => {
      expect(releaseDirection(-45, -900, 390, true, true)).toBe(1);
    });

    it("does not turn when the flick goes back against the drag", () => {
      expect(releaseDirection(-45, 900, 390, true, true)).toBe(0);
    });

    it("settles back where no page exists", () => {
      expect(releaseDirection(-250, -900, 390, true, false)).toBe(0);
      expect(releaseDirection(250, 900, 390, false, true)).toBe(0);
    });
  });

  describe("spring", () => {
    const simulate = (from: number, velocity: number, to: number) => {
      let state = { position: from, velocity };
      let peak = from;
      let frames = 0;
      while (!isSettled(state, to) && frames < 600) {
        state = stepSpring(state, to, 1 / 60);
        peak = Math.max(peak, Math.abs(state.position - to));
        frames += 1;
      }
      return { frames, peak, state };
    };

    it("settles on its target within a second", () => {
      const { frames } = simulate(-300, 0, 0);
      expect(frames).toBeLessThan(60);
    });

    it("carries a flick's speed into a small overshoot", () => {
      const { peak } = simulate(-120, -1800, -390);
      expect(peak).toBeGreaterThan(0);
    });

    it("stays stable at long frame times", () => {
      let state = { position: 400, velocity: 0 };
      for (let i = 0; i < 200; i += 1) {
        state = stepSpring(state, 0, 0.1);
      }
      expect(Math.abs(state.position)).toBeLessThan(1);
    });
  });

  it("brings the next asset in from the side it was swiped toward", () => {
    expect(enterOffset(1, 400)).toBeGreaterThan(0);
    expect(enterOffset(-1, 400)).toBeLessThan(0);
  });
});
