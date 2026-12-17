/** The server's client of the `settings` module (service-modules.md S7). */
import { settings, type SettingsHost } from "@nodetool-ai/document-services/settings-module";
import { createNodeSettingsHooks } from "@nodetool-ai/document-services/node-host";
import { clearProviderCache } from "@nodetool-ai/runtime";
import { createNodeClient } from "@nodetool-ai/service-module";
import { isCloudProfile } from "./cloud-profile.js";

const settingsHost: SettingsHost = {
  ...createNodeSettingsHooks(),
  get cloud() {
    return isCloudProfile();
  },
  env: (name) => process.env[name],
  afterWrite: () => clearProviderCache()
};

/** The routers' `.input` checked the input already (D6). */
export const settingsClient = createNodeClient(settings, settingsHost, { inputChecked: true });
