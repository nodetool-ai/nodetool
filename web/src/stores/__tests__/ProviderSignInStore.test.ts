import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import {
  openProviderSignIn,
  SIGN_IN_PROVIDERS,
  useProviderSignInStore
} from "../ProviderSignInStore";

beforeEach(() => useProviderSignInStore.setState({ provider: null }));

describe("ProviderSignInStore", () => {
  it("shows and dismisses a provider", () => {
    const provider = SIGN_IN_PROVIDERS[PROVIDER_IDS.CODEX];
    useProviderSignInStore.getState().show(provider);
    expect(useProviderSignInStore.getState().provider).toBe(provider);
    useProviderSignInStore.getState().dismiss();
    expect(useProviderSignInStore.getState().provider).toBeNull();
  });

  it("opens the dialog for a provider that signs in with an account", () => {
    expect(openProviderSignIn(PROVIDER_IDS.CLAUDE_AGENT_SDK)).toBe(true);
    expect(useProviderSignInStore.getState().provider).toEqual({
      oauth: "claude",
      label: "Claude",
      account: "Claude"
    });
  });

  it("maps Codex to the OpenAI sign-in", () => {
    expect(openProviderSignIn(PROVIDER_IDS.CODEX)).toBe(true);
    expect(useProviderSignInStore.getState().provider?.oauth).toBe("openai");
  });

  it("returns false and leaves the dialog shut for an API-key provider", () => {
    expect(openProviderSignIn("not-a-sign-in-provider")).toBe(false);
    expect(useProviderSignInStore.getState().provider).toBeNull();
  });
});
