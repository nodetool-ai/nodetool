import { memo } from "react";
import { useTranslation } from "react-i18next";
import { StatusPill } from "../ui_primitives";
import { useSecrets } from "../../hooks/useSecrets";
import type { OnboardingCapability } from "../../stores/ProviderOnboardingStore";
import { providersForCapability } from "../provider_onboarding/providerOnboardingCatalog";
import type { ExampleNeeds } from "../../utils/exampleNeeds";
import "./ExampleNeedsPill.css";

const KIND_CAPABILITY: Record<string, OnboardingCapability> = {
  language_model: "generate_message",
  llama_model: "generate_message",
  image_model: "text_to_image",
  video_model: "text_to_video",
  tts_model: "text_to_speech",
  asr_model: "automatic_speech_recognition",
  music_model: "text_to_music",
  embedding_model: "generate_embedding"
};

interface ExampleNeedsPillProps {
  /** What the example asks for. Nothing renders when it is unknown. */
  needs: ExampleNeeds | null | undefined;
}

/**
 * "Runs as is", or the model or key an example card needs before it runs.
 * With one model kind it names the provider: the one the user connected, or
 * two that can run it (review F7: "Needs an image model" did not say where
 * to get one).
 */
const ExampleNeedsPill = ({ needs }: ExampleNeedsPillProps) => {
  const { t, i18n } = useTranslation();
  const { isApiKeySet } = useSecrets();
  if (!needs) {
    return null;
  }
  const modelLabels: Record<string, string> = {
    language_model: t("pass3_18.examples.needs.modelKinds.language"),
    llama_model: t("pass3_18.examples.needs.modelKinds.language"),
    image_model: t("pass3_18.examples.needs.modelKinds.image"),
    video_model: t("pass3_18.examples.needs.modelKinds.video"),
    tts_model: t("pass3_18.examples.needs.modelKinds.voice"),
    asr_model: t("pass3_18.examples.needs.modelKinds.transcription"),
    music_model: t("pass3_18.examples.needs.modelKinds.music"),
    embedding_model: t("pass3_18.examples.needs.modelKinds.embedding")
  };
  const labels = [
    ...new Set(needs.modelKinds.map((kind) => modelLabels[kind]).filter(Boolean))
  ];
  const runsAsIs =
    needs.modelKinds.length === 0 && needs.requiredSettings.length === 0;
  const capabilities = [
    ...new Set(needs.modelKinds.map((kind) => KIND_CAPABILITY[kind]).filter(Boolean))
  ];
  const providers =
    capabilities.length === 1 && labels.length === 1
      ? providersForCapability(capabilities[0])
      : [];
  const connected =
    needs.requiredSettings.length === 0
      ? providers.find((provider) => isApiKeySet(provider.secretKey))
      : undefined;
  const suggested = providers.slice(0, 2).map((provider) => provider.name);
  const article =
    i18n.language !== "en" || !labels[0]
      ? ""
      : labels[0].startsWith("image") || labels[0].startsWith("embedding")
        ? "an"
        : "a";
  const label = runsAsIs
    ? t("pass3_18.examples.needs.runsAsIs")
    : connected
      ? t("pass3_18.examples.needs.runsWith", { provider: connected.name })
    : suggested.length > 0
      ? t("pass3_18.examples.needs.oneModelFrom", {
          article,
          kind: labels[0],
          providers: new Intl.ListFormat(i18n.language, {
            style: "long",
            type: "disjunction"
          }).format(suggested)
        })
    : needs.modelKinds.length > 0
      ? labels.length > 1
        ? t("pass3_18.examples.needs.models")
        : labels[0]
          ? t("pass3_18.examples.needs.oneModel", { article, kind: labels[0] })
          : t("pass3_18.examples.needs.model")
      : t("pass3_18.examples.needs.apiKey");
  return (
    <StatusPill
      tone={runsAsIs || connected ? "done" : "neutral"}
      data-testid="example-needs"
      className="nt-web-example-needs-pill-4f392a-sx-1"
    >
      {label}
    </StatusPill>
  );
};

export default memo(ExampleNeedsPill);
