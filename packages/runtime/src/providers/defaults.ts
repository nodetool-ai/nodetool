/**
 * Default base URLs for local OpenAI-compatible / Ollama servers.
 *
 * These are the out-of-the-box ports the respective tools listen on. They are
 * used only as the final fallback after an explicit option, the secret store,
 * and the environment variable have all been consulted.
 */

/** Standard Ollama daemon port. */
export const OLLAMA_DEFAULT_URL = "http://127.0.0.1:11434";

/** Standard LM Studio OpenAI-compatible server port. */
export const LMSTUDIO_DEFAULT_URL = "http://127.0.0.1:1234";

/** BytePlus Ark Asia-Pacific default endpoint. */
export const BYTEPLUS_DEFAULT_BASE_URL =
  "https://ark.ap-southeast.bytepluses.com/api/v3";

/** Provider ID for the unified ComfyUI workflow execution provider. */
export const COMFY_PROVIDER_ID = "comfy";

/** Provider ID for the headless Chromium/CDP browser service. */
export const BROWSER_PROVIDER_ID = "browser" as const;

/** Provider ID for local ACE-Step music generation (`ace-server`). */
export const ACESTEP_PROVIDER_ID = "acestep";
