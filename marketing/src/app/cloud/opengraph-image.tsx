import { ogImage, ogSize, ogContentType } from "../../lib/og";

export const alt = "NodeTool Cloud | The NodeTool workspace in your browser";
export const size = ogSize;
export const contentType = ogContentType;

export default function Image() {
  return ogImage(
    "The NodeTool workspace. In your browser.",
    "The same AI agent and editors, nothing to install. Cloud is in alpha.",
    { image: "screen_chat.png", accent: "cyan", eyebrow: "Cloud · Alpha" }
  );
}
