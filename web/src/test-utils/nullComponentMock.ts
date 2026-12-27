/**
 * Factory for `jest.mock` of a default-exported React component that a suite
 * does not exercise. Jest hoists `jest.mock` per file, so each suite passes
 * its own relative path and delegates the factory here:
 *
 *   jest.mock("../AssetViewer", () =>
 *     jest.requireActual("<rel>/test-utils/nullComponentMock").nullComponentMock()
 *   );
 */
export const nullComponentMock = () => ({
  __esModule: true,
  default: () => null
});
