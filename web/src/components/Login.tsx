import { memo, useCallback, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import useAuth from "../stores/useAuth";
import GoogleAuthButton from "./buttons/GoogleAuthButton";
import { getRuntimeConfig, isSsoMode } from "../lib/runtimeConfig";
import {
  Text,
  Caption,
  Card,
  Checkbox,
  FlexColumn,
  ExternalLink,
  EditorButton,
  AlertBanner,
  SPACING
} from "./ui_primitives";
import "./Login.css";

const STUDIO_URL = "https://nodetool.ai/studio";

/**
 * The sign-in card of a self-hosted server that uses single sign-on. It names
 * the operator's identity provider and leaves out the cloud copy.
 */
function SsoLogin() {
  const { t } = useTranslation();
  const signInWithSso = useAuth((state) => state.signInWithSso);
  const authState = useAuth((state) => state.state);
  const error = useAuth((state) => state.error);
  const provider = getRuntimeConfig().ssoProviderName ?? "SSO";
  const handleClick = useCallback(() => {
    signInWithSso();
  }, [signInWithSso]);

  return (
    <FlexColumn
      className="nt-login-page"
      align="center"
      justify="center"
      gap={SPACING.xl}
      padding={SPACING.xl}
    >
      <Card className="login-card" variant="outlined" padding="spacious">
        <FlexColumn align="center" gap={SPACING.xl}>
          <img className="logo" src="/logo192.png" alt="NodeTool" />
          <Text component="h1" size="big" className="headline">
            {t("screen_remaining.login.ssoTitle")}
          </Text>
          {authState === "error" && error && (
            <AlertBanner severity="error" compact>
              {t("screen_remaining.login.ssoFailed", { reason: error })}
            </AlertBanner>
          )}
          <FlexColumn fullWidth>
            <EditorButton
              variant="contained"
              size="large"
              fullWidth
              onClick={handleClick}
              disabled={authState === "loading"}
            >
              {t("screen_remaining.login.ssoSignIn", { provider })}
            </EditorButton>
          </FlexColumn>
        </FlexColumn>
      </Card>
    </FlexColumn>
  );
}

function Login() {
  const { t } = useTranslation();
  // Unchecked by default: marketing email needs an active yes.
  const [marketingOptIn, setMarketingOptIn] = useState(false);
  const handleMarketingOptIn = useCallback(
    (_event: ChangeEvent<HTMLInputElement>, checked: boolean) => {
      setMarketingOptIn(checked);
    },
    []
  );

  if (isSsoMode()) {
    return <SsoLogin />;
  }

  return (
    <FlexColumn
      className="nt-login-page"
      align="center"
      justify="center"
      gap={SPACING.xl}
      padding={SPACING.xl}
    >
      <Card className="login-card" variant="outlined" padding="spacious">
        <FlexColumn align="center" gap={SPACING.xl}>
          <img className="logo" src="/logo192.png" alt="NodeTool" />
          <FlexColumn align="center" gap={SPACING.md}>
            <Caption className="alpha-badge" size="smaller" color="warning">
              {t("screen_remaining.login.cloudAlpha")}
            </Caption>
            <Text component="h1" size="big" className="headline">
              {t("screen_remaining.login.title")}
            </Text>
            <Text component="p" size="normal" className="subhead">
              {t("screen_remaining.login.description")}
            </Text>
          </FlexColumn>
          <FlexColumn fullWidth gap={SPACING.md}>
            <GoogleAuthButton marketingOptIn={marketingOptIn} />
            <Checkbox
              size="small"
              labelProps={{ className: "marketing-opt-in" }}
              checked={marketingOptIn}
              onChange={handleMarketingOptIn}
              label={
                <Caption size="small" color="secondary">
                  {t("screen_remaining.login.marketingOptIn")}
                </Caption>
              }
            />
          </FlexColumn>
        </FlexColumn>
      </Card>

      <FlexColumn className="footnotes" align="center" gap={SPACING.xs}>
        <Caption size="small" color="secondary">
          {t("screen_remaining.login.ownKeys")}
        </Caption>
        <Caption size="small" color="secondary">
          {t("screen_remaining.login.cloudAlphaNotice")} {" "}
          <ExternalLink href={STUDIO_URL} size="small" iconVariant="arrow">
            NodeTool Studio
          </ExternalLink>
          .
        </Caption>
      </FlexColumn>
    </FlexColumn>
  );
}

export default memo(Login);
