import { describeGuestSignIn } from "./guest-sign-in-scenario.js";

describeGuestSignIn("oidc", {
  OIDC_ISSUER: "https://idp.example.com",
  OIDC_CLIENT_ID: "nodetool",
  NODETOOL_PUBLIC_URL: "https://app.example.com"
});
