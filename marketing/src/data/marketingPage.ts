/**
 * Copy for /marketing, shared by the page and its Markdown mirror
 * (scripts/generate-llms-txt.mjs). The ad library intro restates
 * components/AdLibraryOverview.tsx. The FAQ is checked against
 * docs/ai-timeline-editing.md (Adapt format), docs/storyboard-editor.md (entities, Create timeline) and the Per-SKU Ad
 * Factory template (RecastStoryboard).
 */
import type { QaPair } from "@/lib/jsonld";

export const MARKETING_LEAD =
  "NodeTool is open-source AI ad software. Give the agent a product photo and a brief, and it storyboards the spot, renders stills and clips on your provider keys, and cuts a timeline you can edit.";

export const AD_LIBRARY_INTRO =
  "Short social ads, each with its beats, timing, and copy budget, rendered from an editable NodeTool timeline. Open one to see it beat by beat, then build it in NodeTool from your images, logo, and copy. The brands, copy, and numbers are fictional.";

export const MORE_FOR_AD_TEAMS = [
  {
    title: "Example storyboards",
    body: "Finished commercials with every shot they were built from.",
    href: "/storyboards",
  },
  {
    title: "Guided recipes",
    body: "Campaign kits, UGC videos, product commercials, and catalogue images, step by step.",
    href: "/recipes",
  },
  {
    title: "Product video from one photo",
    body: "A brief and a product photo become a 16:9 product video you rerun for the next product.",
    href: "/use-cases/product-video",
  },
];

export const MARKETING_FAQ: readonly QaPair[] = [
  {
    question: "Can AI turn product photos into video ads?",
    answer:
      "Yes. In NodeTool you save the product as an entity from its photo, write a brief, and the agent storyboards the spot. Each shot renders a still and then a clip on the image and video models you pick, and Create timeline assembles them into a cut you can trim and export. Compare the generated product with the real one before you publish.",
  },
  {
    question: "How do I make 9:16, 4:5, and 1:1 versions of one ad?",
    answer:
      "Adapt format in the timeline menu derives a new sequence for each target format (9:16, 1:1, 4:5) from the same source media and leaves the original cut unchanged. You choose a center crop or a reframe that follows a tracked subject, and set a safe margin.",
  },
  {
    question: "Can I reuse one ad for other products in a catalogue?",
    answer:
      "Yes. The Per-SKU Ad Factory template copies an approved storyboard onto another product with the Recast Storyboard node. It keeps every frame whose prompt did not change, so only the shots that show the product render again.",
  },
  {
    question: "What does AI ad creative cost in NodeTool?",
    answer:
      "NodeTool is free and open source. Renders run on your own provider keys at the provider's price, and the render dialog shows the estimate before you confirm.",
  },
  {
    question: "What does NodeTool not do for advertisers?",
    answer:
      "It has no library of stock AI presenters, it does not predict ad performance, and it does not publish to ad platforms. It makes the creative: stills, clips, and an editable timeline that you export and upload yourself.",
  },
];
