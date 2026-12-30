import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { MaybeMarkdown } from "./markdown";
import { outputClassName } from "./styles";

export type Email = {
  sender: string;
  to: string;
  cc?: string;
  subject: string;
  body: string;
};

export const EmailRenderer: React.FC<{ value: Email }> = ({ value }) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next106" });
  return (
    <div className={outputClassName()}>
      <div className="email-header">
        <p>
          <strong>{t("email.from")}:</strong> {value.sender}
        </p>
        <p>
          <strong>{t("email.to")}:</strong> {value.to}
        </p>
        {value.cc && (
          <p>
            <strong>{t("email.cc")}:</strong> {value.cc}
          </p>
        )}
        <p>
          <strong>{t("email.subject")}:</strong> {value.subject}
        </p>
      </div>
      <div className="email-body">
        <MaybeMarkdown text={value.body} />
      </div>
    </div>
  );
};

export default memo(EmailRenderer);
