/**
 * Maps a node category to the small glyph shown in the leading icon tile of
 * each cost table row.
 */
import React from "react";
import { type IconComponent, type IconProps, SubjectIcon, GraphicEqIcon, ImageIcon, OpenInFullIcon, ContentCutIcon, ChatBubbleOutlineIcon, ScatterPlotIcon } from "@nodetool-ai/ui/icons";

import type { NodeCategory } from "./costsData";

const ICONS = {
  text: SubjectIcon,
  audio: GraphicEqIcon,
  image: ImageIcon,
  upscale: OpenInFullIcon,
  background: ContentCutIcon,
  llm: ChatBubbleOutlineIcon,
  embedding: ScatterPlotIcon
} satisfies Record<NodeCategory, IconComponent>;

export const CostNodeIcon: React.FC<
  { category: NodeCategory } & IconProps
> = ({ category, ...props }) => {
  const Icon = ICONS[category] ?? SubjectIcon;
  return <Icon {...props} />;
};
