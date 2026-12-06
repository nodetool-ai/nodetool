import useOnboardingStore from "../stores/OnboardingStore";
import { recordFirstResult } from "./analytics";
import type { Feature } from "@nodetool-ai/analytics";

/**
 * The person saw their first output: a chat reply, a finished run, a
 * screenplay, a game design or a Create tab take. Retires the first-run
 * starters, then records `first_result`, once per browser.
 *
 * The store write is product state, so it does not sit behind the analytics
 * error guard: Home must change whether or not the event can be recorded.
 */
export const noteFirstResult = (feature: Feature): void => {
  const onboarding = useOnboardingStore.getState();
  if (onboarding.firstResult) {
    return;
  }
  onboarding.markFirstResult();
  recordFirstResult(feature);
};
