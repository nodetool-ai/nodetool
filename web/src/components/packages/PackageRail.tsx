/**
 * PackageRail — the Package Manager's left navigation.
 *
 * One list of categories, each with a hint line, a count and an active
 * accent. A list with updates shows the update count instead of its size.
 * Selecting a category drives the right pane.
 */
import { memo } from "react";
import { useTranslation } from "react-i18next";

import {
  Box,
  Caption,
  FlexColumn,
  Text,
  SPACING
} from "../ui_primitives";
import type { PMCount } from "./usePackageManager";
import "./PackageRail.css";

interface PackageRailProps {
  categories: PMCount[];
  activeCat: string;
  onCat: (id: string) => void;
}

const PackageRail = ({
  categories,
  activeCat,
  onCat
}: PackageRailProps) => {
  const { t } = useTranslation();
  return (
  <FlexColumn gap={SPACING.xs} className="nt-web-package-rail-root">
    {/* Column of categories on desktop, one scrollable row on a phone. */}
    <Box className="nt-web-package-rail-ed7bb3-sx-1">
      {categories.map((c) => {
        const active = c.id === activeCat;
        return (
          <Box
            key={c.id}
            component="button"
            type="button"
            onClick={() => onCat(c.id)}
            aria-current={active ? "true" : undefined}
            className={
              active
                ? "nt-web-package-rail-item nt-web-package-rail-item--active"
                : "nt-web-package-rail-item"
            }
          >
            {active && (
              <Box
                aria-hidden
                className="nt-web-package-rail-ed7bb3-sx-2"
              />
            )}
            <FlexColumn className="nt-web-package-rail-ed7bb3-sx-3">
              <Text
                size="small"
                className={
                  active
                    ? "nt-web-package-rail-label nt-web-package-rail-label--active"
                    : "nt-web-package-rail-label"
                }
              >
                {t(`i18n-next31.packages.category.${c.id}`)}
              </Text>
              <Caption
                color="secondary"
                className="nt-web-package-rail-hint"
              >
                {t(`i18n-next31.packages.categoryHint.${c.id}`)}
              </Caption>
            </FlexColumn>
            <Box
              className={
                c.updates > 0
                  ? "nt-web-package-rail-badge nt-web-package-rail-badge--updates"
                  : "nt-web-package-rail-badge"
              }
            >
              {c.updates > 0
                ? t("i18n-next31.packages.updates", { count: c.updates })
                : c.count}
            </Box>
          </Box>
        );
      })}
    </Box>
  </FlexColumn>
  );
}

export default memo(PackageRail);
