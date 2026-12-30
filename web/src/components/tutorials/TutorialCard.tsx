import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { PlayArrowRoundedIcon } from "@nodetool-ai/ui/icons";
import { Card } from "../ui_primitives";
import { resolveStaticMediaUri } from "../../utils/resolveMediaUri";
import type { Tutorial } from "./tutorialsData";
import "./TutorialCard.css";

interface TutorialCardProps {
  tutorial: Tutorial;
  active?: boolean;
  /** Row layout with a small thumbnail — for narrow viewports. */
  compact?: boolean;
  onClick: (id: string) => void;
}

const TutorialCardInner: React.FC<TutorialCardProps> = ({
  tutorial,
  active = false,
  compact = false,
  onClick
}) => {
  const { t } = useTranslation();
  const className = [
    "nt-tutorial-card",
    active ? "nt-tutorial-card--active" : "",
    compact ? "nt-tutorial-card--compact" : ""
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Card
      component="button"
      type="button"
      variant="outlined"
      padding="none"
      radius="lg"
      className={className}
      style={{ "--nt-tutorial-accent": tutorial.accent } as React.CSSProperties}
      onClick={() => onClick(tutorial.id)}
      aria-label={t("pass3_41.tutorialCard.playTutorial", {
        title: tutorial.title
      })}
      aria-pressed={active}
    >
      <span className="thumb">
        <img src={resolveStaticMediaUri(tutorial.poster) ?? undefined} alt="" loading="lazy" />
        <span className="play">
          <span className="play-dot">
            <PlayArrowRoundedIcon />
          </span>
        </span>
        {!compact && <span className="duration">{tutorial.durationLabel}</span>}
      </span>
      <span className="body">
        <span className="meta">
          <span className="level">{tutorial.level}</span>
          {compact && (
            <span className="duration-inline">{tutorial.durationLabel}</span>
          )}
        </span>
        <span className="title">{tutorial.title}</span>
        <span className="tagline">{tutorial.tagline}</span>
      </span>
    </Card>
  );
};

export const TutorialCard = memo(TutorialCardInner);
TutorialCard.displayName = "TutorialCard";

export default TutorialCard;
