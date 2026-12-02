import { ogImage, ogSize, ogContentType } from "../lib/og";

// public/preview-v2.png is this card saved as a static file for routes without
// their own card (src/lib/defaultOgImage.ts). Re-save it when the card changes.
export const alt = "NodeTool | The open-source AI studio you actually control";
export const size = ogSize;
export const contentType = ogContentType;

export default function Image() {
  return ogImage(
    "The open-source AI studio you actually control.",
    "Storyboard, generate, and cut video on a live timeline.",
    { image: "hero-flow-card.jpg", accent: "blue", eyebrow: "Films · agent · node workflows" }
  );
}
