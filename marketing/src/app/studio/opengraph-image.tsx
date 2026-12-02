import { ogImage, ogSize, ogContentType } from "../../lib/og";

export const alt = "NodeTool Studio | Create with an AI agent. Save your projects locally.";
export const size = ogSize;
export const contentType = ogContentType;

export default function Image() {
  return ogImage(
    "Create with an AI agent. Save your projects locally.",
    "The free desktop app for macOS, Windows, and Linux.",
    { image: "creatives_timeline.png", accent: "emerald", eyebrow: "Studio" }
  );
}
