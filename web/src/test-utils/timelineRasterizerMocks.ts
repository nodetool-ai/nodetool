/**
 * Module-mock factories for the caption and shape rasterizers, shared by the
 * timeline render and preview suites. Jest hoists `jest.mock` per test file,
 * so each suite calls it with its own relative path:
 *
 *   jest.mock("../../preview/shapeRender", () =>
 *     jest.requireActual("<rel>/test-utils/timelineRasterizerMocks").shapeRasterizerMock()
 *   );
 */

export const captionRasterizerMock = () => ({
  CaptionRasterizer: jest.fn().mockImplementation(() => ({
    rasterize: jest.fn(),
    dispose: jest.fn()
  }))
});

export const shapeRasterizerMock = () => ({
  ShapeRasterizer: jest.fn().mockImplementation(() => ({
    rasterize: jest.fn(),
    windowOf: jest.fn(),
    dispose: jest.fn()
  }))
});
