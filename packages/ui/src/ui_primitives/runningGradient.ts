/**
 * The rotating gradient keyframe name (`@keyframes nt-running-gradient` in
 * `styles/actionButtons.css`) used by running nodes and rendering media.
 */
export const runningGradientAnimation = "nt-running-gradient";

export const runningGradientBackground = (colors: readonly string[]): string =>
  `conic-gradient(from var(--gradient-angle), ${colors.join(", ")}, ${colors[0]})`;
