import React from "react";
import { type IconComponent, type IconProps, ImageOutlinedIcon, VideocamOutlinedIcon, AudiotrackOutlinedIcon, ViewInArOutlinedIcon, DescriptionOutlinedIcon, ArticleOutlinedIcon, InsertDriveFileOutlinedIcon } from "@nodetool-ai/ui/icons";
import type { AssetGroupKey } from "./assetGridUtils";

const GROUP_ICONS: Record<AssetGroupKey, IconComponent> = {
  image: ImageOutlinedIcon,
  video: VideocamOutlinedIcon,
  audio: AudiotrackOutlinedIcon,
  model_3d: ViewInArOutlinedIcon,
  text: DescriptionOutlinedIcon,
  application: ArticleOutlinedIcon,
  other: InsertDriveFileOutlinedIcon
};

/** The icon for an asset type group, shared by group headers and type chips. */
export const AssetGroupIcon: React.FC<
  { group: string } & Omit<IconProps, "children">
> = ({ group, ...props }) => {
  const Icon = GROUP_ICONS[group as AssetGroupKey] ?? InsertDriveFileOutlinedIcon;
  return <Icon {...props} />;
};
