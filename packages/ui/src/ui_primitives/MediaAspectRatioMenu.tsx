import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { Caption, Popover } from "./index.js";
import type { AspectRatioOption } from "../utils/imageSizes.js";

interface MediaAspectRatioMenuProps {
  anchorEl: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  value: string;
  options: AspectRatioOption[];
  onChange: (value: string) => void;
}

/**
 * Render a single aspect ratio glyph (outlined rectangle sized proportionally).
 */
function AspectGlyph({
  width,
  height
}: {
  width: number;
  height: number;
}) {
  const max = 40;
  const ratio = width / height;
  let w: number;
  let h: number;
  if (ratio >= 1) {
    w = max;
    h = Math.max(14, max / ratio);
  } else {
    h = max;
    w = Math.max(14, max * ratio);
  }
  return (
    <span className="aspect-glyph">
      <span
        className="aspect-rect"
        style={{ width: `${w}px`, height: `${h}px` }}
      />
    </span>
  );
}

/**
 * Aspect ratio selector popover — 2-row grid of outlined rectangles
 * mirroring the reference screenshot (21:9, 16:9, 3:2, 7:5, 4:3, 5:4
 * / 1:1, 9:16, 2:3, 5:7, 3:4, 4:5).
 */
const MediaAspectRatioMenu: React.FC<MediaAspectRatioMenuProps> = ({
  anchorEl,
  open,
  onClose,
  value,
  options,
  onChange
}) => {
  const { t } = useTranslation();
  return (
    <Popover
      open={open}
      anchorEl={anchorEl}
      onClose={onClose}
      placement="top-center"
    >
      <div
        className="nt-aspect-menu"
        role="dialog"
        aria-label={t("i18n-next22.chat.composer.aspectRatio.title")}
      >
        <Caption className="aspect-header" size="small">
          {t("i18n-next22.chat.composer.aspectRatio.title")}
        </Caption>
        <div className="aspect-grid">
          {options.map((opt) => {
            const selected = opt.id === value;
            return (
              <button
                type="button"
                key={opt.id}
                className={`aspect-option${selected ? " selected" : ""}`}
                onClick={() => {
                  onChange(opt.id);
                  onClose();
                }}
                aria-pressed={selected}
              >
                <AspectGlyph width={opt.width} height={opt.height} />
                <span className="aspect-label">{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </Popover>
  );
};

export default memo(MediaAspectRatioMenu);
