/**
 * The list price of the generation the composer is about to start.
 *
 * Reads as one muted figure next to the Generate button; everything that
 * produced it — the rung, the duration, the fan-out, and whatever the catalog
 * assumed — lives in the tooltip, so the row stays quiet until someone asks.
 * Renders nothing when no price can be reached (see {@link useMediaCostEstimate}).
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { Caption, FlexColumn, Text, Tooltip } from "../../ui_primitives";
import useMediaGenerationStore, {
  type MediaMode
} from "../../../stores/MediaGenerationStore";
import { useAccountSpendNotice } from "../../../hooks/useAccountSpendNotice";
import { AccountSpendNoticeBanner } from "../../costs/AccountSpendNoticeBanner";
import {
  useMediaCostEstimate,
  type MediaCostEstimateOptions
} from "./useMediaCostEstimate";
import "./MediaCostEstimate.css";

interface MediaCostEstimateProps extends MediaCostEstimateOptions {
  mode: MediaMode;
}

const MediaCostEstimateInternal: React.FC<MediaCostEstimateProps> = ({
  mode,
  requests,
  variations
}) => {
  const { t } = useTranslation();
  const estimate = useMediaCostEstimate(mode, { requests, variations });
  const selectedProvider = useMediaGenerationStore((state) => {
    switch (mode) {
      case "image":
        return state.image.model?.provider;
      case "image_edit":
        return state.imageEdit.model?.provider;
      case "video":
        return state.video.model?.provider;
      case "image_to_video":
        return state.imageToVideo.model?.provider;
      case "reference_to_video":
        return state.referenceToVideo.model?.provider;
      case "music":
        return state.music.model?.provider;
      case "audio":
        return state.audio.model?.provider;
      default:
        return undefined;
    }
  });
  const storedVariations = useMediaGenerationStore((state) => {
    if (mode === "image") return state.image.variations;
    if (mode === "image_edit") return state.imageEdit.variations;
    return 1;
  });
  const effectiveVariations =
    mode === "image" || mode === "image_edit"
      ? (variations ?? storedVariations)
      : 1;
  const requestCount = Math.max(
    1,
    Math.floor(requests ?? 1) * Math.max(1, Math.floor(effectiveVariations))
  );
  const accountSpendNotice = useAccountSpendNotice(selectedProvider, {
    requestCount
  });

  if (accountSpendNotice) {
    return <AccountSpendNoticeBanner compact notice={accountSpendNotice} />;
  }

  if (!estimate) {
    return null;
  }

  const perOutput =
    estimate.quantity > 1
      ? t("i18n-next18.chat.composer.mediaCost.outputsBreakdown", {
          count: estimate.quantity,
          breakdown: estimate.breakdown ?? t("i18n-next18.chat.composer.mediaCost.listPrice")
        })
      : estimate.breakdown;

  const detail = (
    <FlexColumn gap={0.5}>
      <Text size="small">{t("i18n-next18.chat.composer.mediaCost.estimatedCostTitle")}</Text>
      {perOutput && (
        <Caption color="secondary">{perOutput}</Caption>
      )}
      {estimate.assumptions?.map((line) => (
        <Caption key={line} color="secondary">
          {line}
        </Caption>
      ))}
      {estimate.warnings?.map((line) => (
        <Caption key={line} color="secondary">
          {line}
        </Caption>
      ))}
      <Caption color="secondary">
        {t("i18n-next18.chat.composer.mediaCost.billingNote")}
      </Caption>
    </FlexColumn>
  );

  return (
    <Tooltip title={detail} placement="top">
      <Text
        component="span"
        size="smaller"
        color="secondary"
        className="media-cost-estimate nt-web-media-cost-estimate-cb29b1-sx-1"
        aria-label={t("i18n-next18.chat.composer.mediaCost.estimatedCostLabel", { amount: estimate.label })}
       
      >
        ≈&nbsp;{estimate.label}
      </Text>
    </Tooltip>
  );
};

export const MediaCostEstimate = memo(MediaCostEstimateInternal);
export default MediaCostEstimate;
