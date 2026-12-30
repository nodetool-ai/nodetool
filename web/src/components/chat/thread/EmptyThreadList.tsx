import React from "react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "../../ui_primitives";
import "./EmptyThreadList.css";

export const EmptyThreadList: React.FC<{ isFiltered?: boolean }> = ({
  isFiltered = false
}) => {
  const { t } = useTranslation();
  return (
    <li className="nt-empty-thread-list-item">
      <EmptyState
        variant="empty"
        title={t(isFiltered ? "i18n-next54.thread.noMatching" : "i18n-next54.thread.noConversations")}
        description={
          isFiltered
            ? t("i18n-next54.thread.tryDifferentSearch")
            : t("i18n-next54.thread.startConversation")
        }
        size="small"
      />
    </li>
  );
};
