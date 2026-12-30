import { memo } from "react";
import { useTranslation } from "react-i18next";

export const SkipLinks = memo(function SkipLinks() {
  const { t } = useTranslation();
  return (
    <nav
      className="nt-skip-links"
      aria-label={t("i18n-next86.skipLinks.navigationLabel")}
    >
      <a className="nt-skip-link skip-link" href="#main-content">
        {t("i18n-next86.skipLinks.mainContent")}
      </a>
    </nav>
  );
});

SkipLinks.displayName = "SkipLinks";
