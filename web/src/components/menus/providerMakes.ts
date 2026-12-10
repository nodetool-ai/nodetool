import type { TFunction } from "i18next";
import type { ProviderMake } from "./providerCatalog";

/**
 * "Makes chat, pictures and video": the one line a provider row shows to say
 * what the provider can make, in the same words on every provider list.
 */
export const formatProviderMakes = (
  makes: readonly ProviderMake[] | undefined,
  t: TFunction,
  language: string
): string | null => {
  if (!makes || makes.length === 0) {
    return null;
  }
  const kinds = makes.map((make) =>
    t(`i18n-cont-settings-01.apiKeys.makesKinds.${make}`)
  );
  const list = new Intl.ListFormat(language, {
    style: "long",
    type: "conjunction"
  }).format(kinds);
  return t("i18n-cont-settings-01.apiKeys.makes", { list });
};
