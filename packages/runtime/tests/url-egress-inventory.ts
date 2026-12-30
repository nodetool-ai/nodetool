/**
 * Every place NodeTool's server can be told to open an outbound HTTP request,
 * and what decides whether it may.
 *
 * A URL that reaches this process is rarely typed by the person who owns the
 * machine. It arrives on a media ref inside a workflow, in a provider's result
 * body, from a chat client's attachment, or straight out of a model that read
 * an attacker's web page a moment ago. `fetch(uri)` on any of those is the
 * server making a request on a stranger's behalf from inside the perimeter,
 * which is how `169.254.169.254` gets read.
 *
 * Five different address tables existed when this file was written — one in
 * `providers/safe-url.ts`, one in the sandbox's `network-guard.ts`, a private
 * copy inside `websocket-client-session.ts`, and two more in node packs — plus
 * a dozen sites with no check at all. The consolidation is recorded in
 * `docs/url-egress-inventory.md`; this is the list it is kept honest against.
 *
 * The audit that reads it is `url-egress-audit.test.ts`. It discovers URL
 * surfaces mechanically from source, in both directions: a plain `fetch(<var>)`
 * that no entry classifies fails, and so does a `guarded` entry whose file has
 * grown one back.
 */

/** What decides the URL, and therefore how much it can be trusted. */
export type UrlInputSource =
  /** A model chose it, so a web page it read can have chosen it. */
  | "model"
  /** It rode in on a graph, a media ref, or a run parameter. */
  | "workflow"
  /** A chat client attached or pasted it. */
  | "chat-client"
  /** A provider's response body named it (a result CDN, a poll target). */
  | "provider-response"
  /** The operator configured it — an env var, a CLI flag, a settings row. */
  | "operator"
  /** A constant in this repo, at most with path/query interpolation. */
  | "fixed"
  /** Not a URL surface: prose, or an injectable seam. */
  | "none";

/**
 * What the file's *plain* `fetch` calls are, which is what the audit's scan
 * sees. A file can carry a protected fetch as well — that is `guardedBy`.
 */
export type EgressPolicy =
  /** Every caller-provided URL here goes through a protected fetch. */
  | "guarded"
  /** Addresses a service host built from a constant in this repo. */
  | "fixed-host"
  /** Deliberately reaches an operator-named host, private ranges included. */
  | "private-integration"
  /** Runs in the browser/page: the socket is the viewer's, not the server's. */
  | "browser"
  /** The guest fetch bridge, under its own documented policy. */
  | "sandbox-bridge"
  /** The screening code itself. */
  | "screening"
  /** An injectable fetch seam, or prose that reads like a call. */
  | "infrastructure";

export type EgressEntry = {
  /** Repo-relative path. */
  file: string;
  /** The surface a reader would name. */
  owner: string;
  inputSource: UrlInputSource;
  /** Schemes this surface will actually request. */
  schemes: string[];
  /** What credential rides on the request, if any. */
  authScope: string;
  /** Who validates redirect hops. */
  redirects: "checked-per-hop" | "runtime-follows" | "manual-none" | "none";
  /**
   * How the surface answers DNS rebinding — a public name that resolves to a
   * private address. `resolve-and-check` runs a resolution pass;
   * `deployment-egress` names the deployment's egress control as the boundary.
   * See `docs/url-egress-inventory.md` § DNS rebinding.
   */
  dnsRebinding: "resolve-and-check" | "deployment-egress" | "n/a";
  policy: EgressPolicy;
  /** Screening symbols the file calls. Required when `policy` is "guarded". */
  guardedBy: string[];
  /** Why this policy, in one line. */
  note: string;
};

const guardedMedia = (
  file: string,
  owner: string,
  note: string,
  inputSource: UrlInputSource = "workflow"
): EgressEntry => ({
  file,
  owner,
  inputSource,
  schemes: ["https"],
  authScope: "none",
  redirects: "checked-per-hop",
  dnsRebinding: "deployment-egress",
  policy: "guarded",
  guardedBy: ["fetchExternalMedia"],
  note
});

const guardedSafeFetch = (
  file: string,
  owner: string,
  inputSource: UrlInputSource,
  note: string
): EgressEntry => ({
  file,
  owner,
  inputSource,
  schemes: ["https"],
  authScope: "none",
  redirects: "checked-per-hop",
  dnsRebinding: "deployment-egress",
  policy: "guarded",
  guardedBy: ["safeFetch"],
  note
});

const fixedHost = (
  file: string,
  owner: string,
  authScope: string,
  note: string
): EgressEntry => ({
  file,
  owner,
  inputSource: "fixed",
  schemes: ["https"],
  authScope,
  redirects: "runtime-follows",
  dnsRebinding: "n/a",
  policy: "fixed-host",
  guardedBy: [],
  note
});

export const URL_EGRESS_INVENTORY: EgressEntry[] = [
  {
    file: "packages/antigravity-cli/src/index.ts",
    owner: "Antigravity CLI installer",
    inputSource: "provider-response",
    schemes: ["https"],
    authScope: "none",
    redirects: "manual-none",
    dnsRebinding: "deployment-egress",
    policy: "fixed-host",
    guardedBy: [],
    note: "Fixed Google manifest endpoint; downloads require the official storage.googleapis.com bucket path, reject redirects, and verify the manifest SHA-512."
  },
  {
    file: "packages/runtime/src/providers/dreamina-cli-install.ts",
    owner: "Dreamina CLI installer",
    inputSource: "provider-response",
    schemes: ["https"],
    authScope: "none",
    redirects: "manual-checked",
    dnsRebinding: "deployment-egress",
    policy: "fixed-host",
    guardedBy: [],
    note: "Fixed Dreamina CDN installer metadata endpoint on dreamina.capcut.com; downloads require the official /canvas-cli/install/ release path, manually validate every redirect hop to dreamina.capcut.com or *.capcutstatic.com over HTTPS, and verify the published payload.sha256 digest."
  },
  {
    file: "packages/config/src/package-media.ts",
    owner: "Package media downloads",
    inputSource: "fixed",
    schemes: ["https"],
    authScope: "none",
    redirects: "manual-none",
    dnsRebinding: "deployment-egress",
    policy: "fixed-host",
    guardedBy: [],
    note: "Downloads example media listed in a shipped manifest. The manifest base must be on https://media.nodetool.ai, the key is the file's SHA-256, redirects are rejected, and the bytes must match the manifest hash and size."
  },
  // ---------------------------------------------------------------- screening
  {
    file: "packages/runtime-core/src/safe-url.ts",
    owner: "SSRF screening core",
    inputSource: "none",
    schemes: ["https"],
    authScope: "caller's, stripped across an origin boundary",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "screening",
    guardedBy: [],
    note: "The address table and NodeTool's default egress policy; safeFetch is the protected fetch every guarded surface calls."
  },
  {
    file: "packages/runtime/src/external-media-fetch.ts",
    owner: "media-ref egress policy",
    inputSource: "workflow",
    schemes: ["https", "http (opt-in)"],
    authScope: "none",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "screening",
    guardedBy: ["safeFetch"],
    note: "safeFetch for a caller-supplied media uri; NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH=1 is the documented self-hosted LAN opt-out and is the one plain fetch here."
  },
  {
    file: "packages/agents/src/network-guard.ts",
    owner: "sandbox fetch / host-binary guard",
    inputSource: "none",
    schemes: ["http", "https"],
    authScope: "guest's own headers",
    redirects: "checked-per-hop",
    dnsRebinding: "resolve-and-check",
    policy: "screening",
    guardedBy: ["isBlockedIpLiteral"],
    note: "Reads the shared address table; allows http and an opt-in private mode that the default policy never does."
  },
  {
    file: "packages/agents/src/apify/policy.ts",
    owner: "Apify actor-input screening",
    inputSource: "model",
    schemes: ["https"],
    authScope: "none",
    redirects: "none",
    dnsRebinding: "deployment-egress",
    policy: "screening",
    guardedBy: ["isSafePublicHttpsUrl"],
    note: "Screens URLs inside an actor input before Apify's own machines fetch them; no socket opens here."
  },

  {
    file: "packages/runtime/src/providers/safe-url.ts",
    owner: "Full runtime egress compatibility export",
    inputSource: "none",
    schemes: [],
    authScope: "none",
    redirects: "none",
    dnsRebinding: "n/a",
    policy: "infrastructure",
    guardedBy: [],
    note: "Reexports the runtime-core policy; opens no outbound request."
  },
  guardedSafeFetch(
    "packages/nodes-core/src/index.ts",
    "Minimal HTTP workflow node",
    "workflow",
    "The workflow URL and every redirect hop use the canonical safeFetch policy."
  ),
  {
    ...guardedSafeFetch(
      "packages/runtime-core/src/text-provider.ts",
      "Minimal OpenAI-compatible text transport",
      "operator",
      "The official SDK transport routes configured endpoint requests through safeFetch."
    ),
    authScope: "authenticated tenant's OpenAI API key"
  },
  {
    ...guardedSafeFetch(
      "packages/provider-anthropic/src/index.ts",
      "Optional Anthropic text transport",
      "operator",
      "The official SDK transport routes configured endpoint requests through safeFetch."
    ),
    authScope: "authenticated tenant's Anthropic API key"
  },

  {
    ...guardedSafeFetch(
      "packages/sandbox-runtime/src/index.ts",
      "Lean QuickJS fetch bridge",
      "workflow",
      "The isolated guest's fetch requests use the canonical default public HTTPS policy, response caps and cancellation; private-network mode is unavailable."
    ),
    authScope: "guest-supplied headers, stripped across origins"
  },

  {
    ...guardedSafeFetch(
      "packages/server-feature-packs/src/index.ts",
      "Installed pack execution context transport",
      "workflow",
      "The explicitly installed pack adapter injects safeFetch and the authenticated run's cancellation signal into its full execution context."
    ),
    authScope: "calling pack's authenticated tenant credentials"
  },

  {
    ...guardedMedia(
      "packages/core-nodes/src/nodes/entity.ts",
      "Entity reference image persistence",
      "References without asset IDs resolve through the shared media-byte resolver before creating an owned image asset."
    ),
    guardedBy: ["loadMediaRefBytes"]
  },

  // ------------------------------------------------------- guarded (media refs)
  guardedMedia(
    "packages/runtime/src/media-ref-bytes.ts",
    "media ref → bytes (Python bridge + TS nodes)",
    "The http(s) fallback every media resolution ends in; #5101 left it unguarded on purpose and this is the decision."
  ),
  {
    ...guardedMedia(
      "packages/audio-nodes/src/lib/audio-wav.ts",
      "AudioRef → shared media resolver",
      "Delegates to loadMediaRefBytes, whose HTTP fallback calls fetchExternalMedia."
    ),
    guardedBy: ["loadMediaRefBytes"]
  },
  guardedMedia(
    "packages/video-nodes/src/nodes/model3d/utils.ts",
    "Model3DRef / ImageRef → bytes",
    "Same fallback for 3D model and image refs."
  ),
  guardedMedia(
    "packages/nodes-utils/src/model-bytes.ts",
    "Model bytes → bytes (shared resolution)",
    "The shared resolveModelBytes both RenderToImage and the Blender nodes call; same policy."
  ),
  {
    ...guardedMedia(
      "packages/reve-nodes/src/reve-base.ts",
      "Reve reference-image upload",
      "Reads the ref a workflow points at before sending it to Reve."
    ),
    // Reaches fetchExternalMedia through loadMediaRefBytes rather than calling
    // it here: the hand-rolled resolver this replaced missed the asset_id-only
    // ref and tested `if (ref.data)`, where a zero-length array shadows a good
    // uri. media-ref-bytes.ts carries its own entry above.
    guardedBy: ["loadMediaRefBytes"]
  },
  guardedMedia(
    "packages/huggingface-nodes/src/huggingface-base.ts",
    "HF pipeline media input",
    "Reads a media ref to base64 it into the request body."
  ),
  guardedMedia(
    "packages/fal-nodes/src/fal-base.ts",
    "FAL media upload",
    "Turns a ref's http(s) uri into bytes or a data uri for the FAL client, through fetchExternalMedia."
  ),
  guardedMedia(
    "packages/replicate-nodes/src/replicate-base.ts",
    "Replicate files upload",
    "Fetches the source a workflow named, then uploads it to Replicate."
  ),
  guardedMedia(
    "packages/llm-nodes/src/nodes/openai.ts",
    "OpenAI media input",
    "Reads a ref's uri into a Blob for a multipart request."
  ),
  {
    file: "packages/runtime/src/providers/together-provider.ts",
    owner: "Together image and endpoint result downloads",
    inputSource: "provider-response",
    schemes: ["https"],
    authScope: "none",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["safeFetch"],
    note: "Generated image URLs, and the image and video URLs together-nodes downloads through downloadMedia, use safeFetch with the provider's injected transport. Fixed API requests and the capability video path retain their provider transport."
  },
  guardedMedia(
    "packages/together-nodes/src/together-base.ts",
    "Together asset resolution",
    "isSafeHttpUrl judges the initial URL; the protected fetch judges the hops."
  ),
  {
    ...guardedMedia(
      "packages/atlascloud-nodes/src/atlascloud-factory.ts",
      "AtlasCloud media pass-through",
      "Screens pass-through URLs with isBlockedIpLiteral and delegates non-HTTP ref resolution to loadMediaRefBytes."
    ),
    guardedBy: ["isBlockedIpLiteral", "loadMediaRefBytes"]
  },
  {
    ...guardedMedia(
      "packages/kie-nodes/src/kie-base.ts",
      "KIE media input upload",
      "Screens pass-through http(s) URLs with isBlockedIpLiteral and loads all other media refs through loadMediaRefBytes."
    ),
    guardedBy: ["isBlockedIpLiteral", "loadMediaRefBytes"]
  },
  {
    ...guardedMedia(
      "packages/higgsfield-nodes/src/higgsfield-base.ts",
      "Higgsfield media input upload",
      "Screens pass-through https URLs with isSafePublicHttpsUrl and loads all other media refs through loadMediaRefBytes."
    ),
    guardedBy: ["isSafePublicHttpsUrl", "loadMediaRefBytes"]
  },
  {
    ...guardedMedia(
      "packages/websocket/src/websocket-client-session.ts",
      "chat source images",
      "Held a third copy of the address table and screened only the first URL; both sites now take the shared policy."
    ),
    inputSource: "chat-client"
  },
  guardedMedia(
    "packages/project-services/src/asset-autosave.ts",
    "workflow output auto-save",
    "Reads the uri a workflow output named before storing the bytes as an asset."
  ),

  {
    file: "packages/websocket/src/external-mcp.ts",
    owner: "external MCP server (HTTP transport)",
    inputSource: "operator",
    schemes: ["https"],
    authScope:
      "The headers the user configured for that server, resolved from their own secrets; safeFetch strips Authorization on a cross-origin hop.",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["safeFetch", "assertSafePublicHttpsUrl"],
    note: "A user's own MCP server URL. Under the cloud profile the MCP transport is handed safeFetch and the URL is checked on save and probe; a local install may reach its own loopback servers and uses the global fetch."
  },

  {
    file: "packages/runtime/src/providers/uberllm-provider.ts",
    owner: "MartLLM generated image downloads",
    inputSource: "provider-response",
    schemes: ["https"],
    authScope:
      "The MartLLM key is sent only to MartLLM's own origin; any other host is fetched through safeFetch without it.",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["safeFetch"],
    note: "An image answer that returns a URL instead of b64_json. A URL on MartLLM's own origin is downloaded with the provider transport; any other host goes through safeFetch."
  },
  {
    file: "packages/runtime/src/providers/openrouter-provider.ts",
    owner: "OpenRouter generated image downloads",
    inputSource: "provider-response",
    schemes: ["https"],
    authScope: "none",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["safeFetch"],
    note: "Downloads provider-returned image URLs when generateImage returns a URL instead of b64_json, using safeFetch and readBoundedResponseBytes."
  },
  {
    file: "packages/runtime/src/providers/custom-openai-provider.ts",
    owner: "custom OpenAI-compatible provider",
    inputSource: "operator",
    schemes: ["https"],
    authScope:
      "The API key the user stored for that provider; safeFetch strips Authorization on a cross-origin hop.",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["safeFetch", "assertSafePublicHttpsUrl"],
    note: "A user's own provider base URL. Under the cloud profile the constructor refuses a non-public or non-https base URL and every request goes through safeFetch; a local install may reach its own loopback servers and uses the global fetch."
  },
  {
    file: "packages/runtime/src/providers/azure-openai-provider.ts",
    owner: "Azure OpenAI provider",
    inputSource: "operator",
    schemes: ["https"],
    authScope:
      "The user's Azure OpenAI or Foundry key, sent as api-key or Ocp-Apim-Subscription-Key; safeFetch strips both and Authorization on a cross-origin hop.",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["safeFetch"],
    note: "The user's own Azure resource endpoint, plus the same resource's services.ai.azure.com and cognitiveservices.azure.com hosts and <region>.tts.speech.microsoft.com for MAI models (azure-mai.ts, called with this provider's fetch). Under the cloud profile every request goes through safeFetch; a local install may reach a private (Private Link) endpoint and uses the global fetch."
  },
  guardedSafeFetch(
    "packages/runtime/src/providers/bedrock-provider.ts",
    "Amazon Bedrock chat image and document URLs",
    "chat-client",
    "An https URL on a chat image or document part is fetched through safeFetch; Converse and InvokeModel calls go to the fixed bedrock-runtime.<region>.amazonaws.com host, with the region checked against the AWS region format."
  ),
  {
    file: "packages/websocket/src/custom-providers.ts",
    owner: "custom provider save",
    inputSource: "operator",
    schemes: ["https"],
    authScope: "None. Saving a provider fetches nothing; it only checks the URL.",
    redirects: "none",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["isSafePublicHttpsUrl"],
    note: "Under the cloud profile a base URL that is not https to a public host is refused on save, before the provider ever runs."
  },
  {
    file: "packages/cli/src/lean/program.ts",
    owner: "lean CLI OpenAI text provider",
    inputSource: "operator",
    schemes: ["https"],
    authScope: "The OPENAI_API_KEY the operator stored or exported, sent to the endpoint they named.",
    redirects: "runtime-follows",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["isSafePublicHttpsUrl"],
    note: "OPENAI_BASE_URL is refused unless it is https to a public host, so the API key cannot be sent to a loopback or private address."
  },

  {
    file: "packages/server-feature-packs/src/scoped-services.ts",
    owner: "scoped optional browser screenshot",
    inputSource: "workflow",
    schemes: ["https"],
    authScope: "A fresh isolated browser session for the run owner; no shared signed-in page or URL credentials.",
    redirects: "runtime-follows",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["assertSafePublicHttpsUrl"],
    note: "Screens only the initial URL before navigation and rejects URL credentials. The administrator-configured browser resolves DNS and follows redirects and subresources itself; deployment egress controls must restrict those requests."
  },

  {
    file: "packages/automation-nodes/src/nodes/lib-browser.ts",
    owner: "lib.browser.Screenshot node",
    inputSource: "workflow",
    schemes: ["http", "https"],
    authScope: "none",
    redirects: "runtime-follows",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["isSafePublicHttpsUrl"],
    note: "Restricts URLs to http and https on all installs. When isAuthEnforced() is active, requires isSafePublicHttpsUrl and rejects embedded URL credentials before navigation. Redirects and DNS resolution happen inside the browser and rely on deployment egress controls."
  },

  // -------------------------------------------- guarded (provider result URLs)
  guardedMedia(
    "packages/runtime/src/providers/base-provider.ts",
    "Default provider downloadMedia",
    "A result URL a vendor returned to an endpoint call. Providers whose result URLs need credentials override it.",
    "provider-response"
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/kie-endpoint.ts",
    "KIE endpoint result downloads",
    "provider-response",
    "resultUrls / audioUrl come out of a response body and reach downloadMedia; the API calls beside them are fixed-host."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/result-download.ts",
    "Shared streaming provider result download",
    "provider-response",
    "Downloads provider result URLs through safeFetch and streams them into the active media sink or a bounded buffer."
  ),
  {
    ...guardedSafeFetch(
      "packages/runtime/src/providers/fal-provider.ts",
      "FAL provider result download",
      "provider-response",
      "The original reason safeFetch exists; delegates to downloadResultMedia and downloadResultBytes in result-download.ts."
    ),
    guardedBy: ["downloadResultMedia", "downloadResultBytes"]
  },
  guardedMedia(
    "packages/generation-services/src/recovery-adapters.ts",
    "Durable FAL output recovery download",
    "A persisted FAL result URL is copied into NodeTool storage during recovery.",
    "provider-response"
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/replicate-provider.ts",
    "Replicate provider output download",
    "provider-response",
    "Output URLs from a prediction body."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/kie-provider.ts",
    "KIE provider downloads",
    "provider-response",
    "Result and audio URLs; the API calls beside them are fixed-host."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/topaz-provider.ts",
    "Topaz provider and node pack downloads and part uploads",
    "provider-response",
    "download_url from the download lookup, download.url from a video status body, and the presigned part URLs from the accept body."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/atlascloud-transport.ts",
    "AtlasCloud submit/poll/download, shared by the provider and the node pack",
    "provider-response",
    "Prediction output URLs; submit and poll address the constant API base."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/higgsfield-transport.ts",
    "Higgsfield upload and result transport",
    "provider-response",
    "Presigned upload and provider result URLs; Higgsfield credentials are only sent to the fixed API host."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/useapi-provider.ts",
    "useapi.net Google Flow and Dreamina result downloads",
    "provider-response",
    "Generated media URLs are screened; submit, upload and poll use the fixed API host."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/vgenv-provider.ts",
    "vgenv MiniMax H3 result downloads",
    "provider-response",
    "Signed result URLs are screened; create, poll and cancel use the fixed API host."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/toapis-provider.ts",
    "ToAPIs GPT Image and Seedance 2 result downloads",
    "provider-response",
    "Task result URLs are screened; upload, create and poll use the fixed API host."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/alibaba-provider.ts",
    "Alibaba Model Studio Wan, Qwen-Image and Qwen TTS result downloads",
    "provider-response",
    "video_url, image and audio URLs from DashScope replies are screened; create and poll use the DashScope host picked by DASHSCOPE_REGION, or the operator's DASHSCOPE_BASE_URL."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/kling-provider.ts",
    "Kling AI video and image result downloads",
    "provider-response",
    "Task result URLs are screened; create and poll use the fixed API host picked by KLING_REGION."
  ),
  {
    ...guardedSafeFetch(
      "packages/runtime/src/providers/mcp-profiles/kling-profile.ts",
      "Kling AI MCP reference uploads",
      "provider-response",
      "Upload ticket URLs from Kling MCP file_upload replies are screened through safeFetch with redirects disabled; task result downloads go through result-download.ts."
    ),
    redirects: "manual-none"
  },
  guardedSafeFetch(
    "packages/runtime/src/providers/bfl-provider.ts",
    "Black Forest Labs FLUX image and video result downloads",
    "provider-response",
    "result.sample URLs are screened; submit uses api.bfl.ai, and the returned polling_url is followed only when it is https on a bfl.ai host, else get_result on api.bfl.ai."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/giky-provider.ts",
    "Giky Seedance video result downloads",
    "provider-response",
    "Task outputs URLs are screened; uploads, task creation, polls and cancel use gikyapi.com."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/loopling-provider.ts",
    "loopling video result downloads",
    "provider-response",
    "video.url is screened; the model list, uploads, submissions, polls and cancel use loopling.ai."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/pixeldojo-provider.ts",
    "PixelDojo image and video result downloads",
    "provider-response",
    "Job output URLs are screened; uploads, submissions and polls use pixeldojo.ai with redirects refused."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/studiorouter-provider.ts",
    "Studio Router image and video result downloads",
    "provider-response",
    "Job output URLs are screened; the model list, uploads, job creation and polls use api.studiorouter.com."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/byteplus-provider.ts",
    "BytePlus Seedance video result downloads",
    "provider-response",
    "content.video_url from a task body is screened; chat, image, create and poll use the configured Ark host."
  ),
  {
    file: "packages/runtime/src/providers/mcp-http-client.ts",
    owner: "Remote Streamable HTTP MCP client and media downloads",
    inputSource: "operator",
    schemes: ["https"],
    authScope:
      "Provider OAuth bearer token or API key on MCP JSON-RPC calls (stripped across origins by safeFetch); none on media downloads.",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["safeFetch", "assertSafePublicHttpsUrl"],
    note: "Constructor validates uninjected endpoints with assertSafePublicHttpsUrl; every uninjected MCP JSON-RPC POST and provider-returned media download routes through safeFetch with per-hop redirect checks."
  },
  guardedSafeFetch(
    "packages/runtime/src/providers/pika-provider.ts",
    "Pika MCP media uploads and result downloads",
    "provider-response",
    "Presigned upload PUT targets and output downloads are screened through safeFetch; MCP tool calls pin the constant mcp.pika.art/mcp endpoint."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/krea-provider.ts",
    "Krea MCP presigned uploads and result downloads",
    "provider-response",
    "Presigned upload POST targets from get_upload_url and job output downloads are screened through safeFetch; MCP tool calls pin the constant api.krea.ai/mcp endpoint."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/meshy-provider.ts",
    "Meshy model download",
    "provider-response",
    "model_urls from a task body."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/rodin-provider.ts",
    "Rodin model download",
    "provider-response",
    "Download URL from a task body."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/minimax-provider.ts",
    "MiniMax provider downloads",
    "provider-response",
    "download_url, image_urls and hosted-audio URLs, for the provider's own calls and through downloadMedia for minimax-nodes, fetched with the provider's injected fetch under the same screening. API calls use the fixed host picked by MINIMAX_REGION."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/zai-provider.ts",
    "Z.ai GLM-Image and CogVideoX result downloads",
    "provider-response",
    "Image data[].url and video_result[].url are screened; chat, create, poll and transcription use the fixed API host picked by ZAI_REGION."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/evolink-provider.ts",
    "Evolink result download",
    "provider-response",
    "URL out of a task-result body."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/xai-provider.ts",
    "xAI image and video result downloads",
    "provider-response",
    "Image data[].url and video.url out of provider response bodies."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/gemini-provider.ts",
    "Gemini file / media URIs",
    "provider-response",
    "file_uri values reaching the provider, plus the Files API download."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/video-frame-fallback.ts",
    "Video frame sampling for providers with no video content part",
    "workflow",
    "Reads a video content part's URI so ffmpeg can sample stills from it."
  ),
  guardedSafeFetch(
    "packages/timeline/src/fonts/google-fonts-fetch.ts",
    "Google Fonts family resolution (timeline)",
    "workflow",
    "Resolves a document- or browser-authored fontFamily not in the bundled catalog against the google/fonts GitHub repo; assertGoogleFontsUrlAllowed narrows every URL to raw.githubusercontent.com before safeFetch runs its own check."
  ),
  guardedSafeFetch(
    "packages/transformers-js-nodes/src/nodes/text-to-speech.ts",
    "SpeechT5 speaker embeddings fetch",
    "workflow",
    "Fetches workflow-supplied SpeechT5 speaker embedding URLs as bounded float32 bytes through safeFetch before passing a Float32Array to Transformers.js."
  ),
  guardedSafeFetch(
    "packages/runtime/src/providers/anthropic-provider.ts",
    "Anthropic media input",
    "workflow",
    "Reads a media URL into a base64 image block."
  ),
  guardedSafeFetch(
    "packages/llm-nodes/src/nodes/gemini.ts",
    "Gemini node video download",
    "provider-response",
    "Generated-video URI; the generateContent calls beside it are fixed-host."
  ),
  guardedSafeFetch(
    "packages/llm-nodes/src/nodes/mistral.ts",
    "Mistral API nodes",
    "fixed-host",
    "api.mistral.ai requests routed through host.io.fetch / safeFetch."
  ),
  guardedSafeFetch(
    "packages/llm-nodes/src/nodes/xai.ts",
    "xAI API nodes",
    "fixed-host",
    "api.x.ai requests routed through host.io.fetch / safeFetch."
  ),
  guardedSafeFetch(
    "packages/agents/src/capabilities/assets.ts",
    "save_asset / view_image",
    "model",
    "A model names the URL; save_asset fetches it, view_image only passes a screened one to the vision provider (#5101)."
  ),
  guardedSafeFetch(
    "packages/agents/src/apify/assets.ts",
    "Apify run artifacts → assets",
    "provider-response",
    "Key-value store and dataset file URLs out of an actor run."
  ),
  guardedSafeFetch(
    "packages/websocket/src/lib/asset-export.ts",
    "asset ref → bytes on export",
    "chat-client",
    "An http(s) ref stored on a graph or storyboard, read when packing an export."
  ),
  guardedSafeFetch(
    "packages/websocket/src/lib/openverse.ts",
    "Openverse import → asset",
    "provider-response",
    "The file URL of an Openverse result, looked up by id on the fixed Openverse API host."
  ),
  {
    file: "packages/agents/src/capabilities/media.ts",
    owner: "yt_dlp download",
    inputSource: "model",
    schemes: ["http", "https"],
    authScope: "none",
    redirects: "manual-none",
    dnsRebinding: "resolve-and-check",
    policy: "guarded",
    guardedBy: ["assertFetchUrlAllowed", "assertResolvedHostAllowed"],
    note: "yt-dlp opens its own sockets, so the URL is screened and its hostname resolved before the binary sees it — the one surface where a resolution pass is worth its round trip."
  },

  // ------------------------------------------------------------- sandbox bridge
  {
    file: "packages/agents/src/js-sandbox.ts",
    owner: "guest fetch bridge",
    inputSource: "model",
    schemes: ["http", "https"],
    authScope: "guest's own headers",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "sandbox-bridge",
    guardedBy: ["assertFetchUrlAllowed"],
    note: "Follows redirects manually on Node and re-checks each hop; http and (host-set only) private addresses are allowed here by design — see the sandbox docs."
  },

  // ------------------------------------------------- deliberately private hosts
  {
    file: "packages/websocket/src/finetune/ollama-capture.ts",
    owner: "Fine-tune capture proxy for Ollama",
    inputSource: "operator",
    schemes: ["http", "https"],
    authScope: "none",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "Fetch seam the offline finetune-data script injects into OllamaProvider. The URL is the provider's OLLAMA_API_URL, set by the operator. No caller or model supplies one."
  },
  {
    file: "packages/websocket/src/finetune/openai-capture.ts",
    owner: "Fine-tune capture proxy for OpenAI-compatible APIs",
    inputSource: "operator",
    schemes: ["http", "https"],
    authScope: "none",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "Fetch seam the offline finetune-data script injects into OpenRouterProvider or LlamaProvider. The URL is OpenRouter's fixed host or FINETUNE_LLAMA_CPP_URL, set by the operator. No caller or model supplies one."
  },
  { 
    file: "packages/project-services/src/cloud-origin.ts",
    owner: "transfer client toward the signed-in cloud server",
    inputSource: "operator",
    schemes: ["https", "http"],
    authScope: "The short-lived access token the native app hands for one transfer, sent only to the origin it signed in to.",
    redirects: "manual-none",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "The native app names the cloud origin the person signed in to, which can be a self-hosted server on the LAN. Plain http only to loopback. Every request must be on that origin, and a redirect comes back as a refusal. The router answers only on a local SQLite server."
  },
  {
    file: "packages/whisper-cpp/src/whisper-server-provider.ts",
    owner: "whisper.cpp server provider",
    inputSource: "operator",
    schemes: ["http", "https"],
    authScope: "none",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "WHISPER_CPP_SERVER_URL names the operator's local service. This provider is excluded from the cloud profile."
  },
  {
    file: "packages/integration-nodes/src/nodes/stable-diffusion-cpp.ts",
    owner: "stable-diffusion.cpp server",
    inputSource: "workflow",
    schemes: ["http", "https"],
    authScope: "none",
    redirects: "manual-none",
    dnsRebinding: "deployment-egress",
    policy: "private-integration",
    guardedBy: [],
    note: "The graph author selects a local or LAN sd-server. Redirects are rejected. This node is excluded by the cloud profile's default allowlist."
  },
  {
    file: "packages/runtime/src/providers/sdcpp-provider.ts",
    owner: "stable-diffusion.cpp provider",
    inputSource: "fixed",
    schemes: ["http"],
    authScope: "none",
    redirects: "manual-none",
    dnsRebinding: "n/a",
    policy: "fixed-host",
    guardedBy: [],
    note: "Calls only the sd-server it spawned on 127.0.0.1 at a port it picked. Redirects are rejected. Job URLs are built from the job id, never from a response URL. The provider is excluded from the cloud profile."
  },
  {
    file: "packages/runtime/src/providers/acestep-provider.ts",
    owner: "ACE-Step music provider",
    inputSource: "operator",
    schemes: ["http", "https"],
    authScope: "none",
    redirects: "manual-none",
    dnsRebinding: "deployment-egress",
    policy: "private-integration",
    guardedBy: [],
    note: "Calls the ace-server it spawned on 127.0.0.1, or the remote ace-server named by ACESTEP_SERVER_URL, normally the LAN. Every URL is that origin plus a fixed path and the job id. Redirects are rejected and no credential is sent. The acestep provider is excluded from the cloud profile and its settings group is hidden there."
  },
  {
    file: "packages/runtime/src/providers/acestep-server.ts",
    owner: "Managed ace-server",
    inputSource: "fixed",
    schemes: ["http"],
    authScope: "none",
    redirects: "manual-none",
    dnsRebinding: "n/a",
    policy: "fixed-host",
    guardedBy: [],
    note: "Polls GET /health only on the ace-server it started on 127.0.0.1 at a port it picked, until that server answers. Redirects are rejected. The acestep provider is excluded from the cloud profile."
  },
  {
    file: "packages/runtime/src/providers/wan2gp-client.ts",
    owner: "Wan2GP MCP client",
    inputSource: "operator",
    schemes: ["http", "https"],
    authScope: "none",
    redirects: "manual-none",
    dnsRebinding: "deployment-egress",
    policy: "private-integration",
    guardedBy: [],
    note: "Calls the Wan2GP server named by WAN2GP_MCP_URL or a lib.wan2gp node's server_url, normally localhost or the LAN. Transfer tickets from the server must be relative URLs under /wangp_api/ that resolve to the same origin. Redirects are rejected. The wangp provider and the lib.wan2gp nodes are excluded from the cloud profile."
  },
  {
    file: "packages/runtime/src/providers/wan2gp-server.ts",
    owner: "Managed Wan2GP server",
    inputSource: "fixed",
    schemes: ["http"],
    authScope: "none",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "fixed-host",
    guardedBy: [],
    note: "Polls only the Wan2GP server it started on 127.0.0.1 at a port it picked, until that server answers. The provider and nodes using it are excluded from the cloud profile."
  },
  {
    file: "packages/runtime/src/comfy-executor.ts",
    owner: "ComfyUI executor",
    inputSource: "workflow",
    schemes: ["http", "https"],
    authScope: "operator-configured token",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "A Comfy server is normally on localhost or the LAN — reaching it is the feature, so screening private addresses would refuse the ordinary case. The address is the node's `endpoint` property, so the graph author picks it, and the two runners are allowlisted on the cloud profile."
  },
  {
    file: "packages/integration-nodes/src/nodes/comfy-sdk.ts",
    owner: "Comfy API v2 transport (@comfyorg/sdk)",
    inputSource: "operator",
    schemes: ["https"],
    authScope: "the user's COMFY_API_KEY as a Bearer header, same-origin only",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "@comfyorg/sdk opens the socket against the constant https://cloud.comfy.org, which COMFY_BASE_URL can repoint at a local comfy-api-proxy. The key is attached only to requests on the client's own origin: a job's urls.* link resolves against that origin, and a signed output URL elsewhere is fetched without it."
  },
  {
    file: "packages/runtime/src/providers/comfy-gpu-models.ts",
    owner: "Comfy GPU model provider (@comfyorg/sdk)",
    inputSource: "operator",
    schemes: ["https"],
    authScope: "the user's COMFY_API_KEY, same-origin only",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "The fetch is the retry wrapper handed to @comfyorg/sdk, so it sends the SDK's own requests. No caller, provider or model names the base URL: the client takes only an API key and uses the SDK's default. See comfy-sdk.ts for how the SDK scopes the key."
  },
  {
    file: "packages/runtime/src/providers/comfy-template-models.ts",
    owner: "Comfy template model provider (@comfyorg/sdk)",
    inputSource: "operator",
    schemes: ["https"],
    authScope: "the user's COMFY_API_KEY, same-origin only",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "The fetch is the retry wrapper handed to @comfyorg/sdk, so it sends the SDK's own requests. No caller, provider or model names the base URL: the client takes only an API key and uses the SDK's default. See comfy-sdk.ts for how the SDK scopes the key."
  },
  {
    file: "packages/runtime/src/providers/comfy-fetch.ts",
    owner: "Comfy Cloud fetch for @comfyorg/sdk clients",
    inputSource: "operator",
    schemes: ["https"],
    authScope: "the user's COMFY_API_KEY, sent only to https://cloud.comfy.org",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "The fetch the Comfy SDK clients use. It sends the SDK's own requests, and upgrades http://cloud.comfy.org job links to https so the key reaches only https://cloud.comfy.org. Other URLs pass through without the key added."
  },
  {
    file: "packages/agents/src/capabilities/web.ts",
    owner: "browse / http_request / download_file / take_screenshot",
    inputSource: "model",
    schemes: ["https"],
    authScope: "none on the model's URL; operator key on BROWSER_URL",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "private-integration",
    guardedBy: ["safeFetch"],
    note: "Every model-named URL goes through safeFetch; the one plain fetch is the operator's BROWSER_URL screenshot service, which is usually internal on purpose."
  },
  {
    file: "packages/cli-workflow/src/index.ts",
    owner: "CLI asset resolution",
    inputSource: "operator",
    schemes: ["http", "https"],
    authScope: "local session",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "Runs on the operator's own machine against their own API URL, which is loopback by default."
  },
  {
    file: "packages/websocket/src/mcp-server.ts",
    owner: "stdio MCP forwarder",
    inputSource: "operator",
    schemes: ["http"],
    authScope: "local session",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "`nodetool mcp serve` forwards stdio to the local server's /mcp mount. The URL comes from PORT, and the forwarder refuses any host other than 127.0.0.1 or localhost."
  },
  {
    file: "packages/deploy/src/admin-client.ts",
    owner: "deploy admin client",
    inputSource: "operator",
    schemes: ["http", "https"],
    authScope: "deployment admin token",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "private-integration",
    guardedBy: [],
    note: "Talks to the server the operator is deploying, by the address they gave."
  },


  // ---------------------------------------------------------- browser-side only
  {
    file: "packages/runtime/src/providers/dreamina-web.ts",
    owner: "Dreamina browser recreate/music generation and media downloads",
    inputSource: "provider-response",
    schemes: ["https"],
    authScope: "the browser tab's Dreamina cookies; none on result downloads",
    redirects: "runtime-follows",
    dnsRebinding: "deployment-egress",
    policy: "browser",
    guardedBy: ["fetchExternalMedia"],
    note: "Video recreate and music API/upload fetches execute in the user's Dreamina tab (image, video, and Seed Audio use the local dreamina-canvas CLI). Server-side result downloads delegate to fetchExternalMedia, which checks each redirect hop."
  },
  {
    file: "packages/runtime/src/providers/chatgpt-provider.ts",
    owner: "ChatGPT browser chat and image generation",
    inputSource: "caller-provided",
    schemes: ["https", "http"],
    authScope: "the browser tab's chatgpt.com cookies; none on input image fetches",
    redirects: "runtime-follows",
    dnsRebinding: "deployment-egress",
    policy: "browser",
    guardedBy: ["fetchExternalMedia"],
    note: "Every chatgpt.com request, image downloads included, executes in the user's ChatGPT tab. An input image given as a URL is fetched server-side through fetchExternalMedia, which checks each redirect hop."
  },
  {
    file: "packages/runtime/src/providers/gemini-web-provider.ts",
    owner: "Gemini web chat, image and video generation",
    inputSource: "chat-client",
    schemes: ["https", "http"],
    authScope: "the browser's Google cookies for generated media; none on input image fetches",
    redirects: "runtime-follows",
    dnsRebinding: "deployment-egress",
    policy: "browser",
    guardedBy: ["fetchExternalMedia"],
    note: "Every gemini.google.com request runs in the user's Gemini tab, and the browser itself loads generated images (lh3.googleusercontent.com/gg-dl) and videos (contribution.usercontent.google.com) that the Gemini response named. A chat input image given as a URL is fetched server-side through fetchExternalMedia, which checks each redirect hop."
  },
  {
    file: "packages/runtime/src/providers/suno-provider.ts",
    owner: "Suno browser audio generation, uploads, and downloads",
    inputSource: "provider-response",
    schemes: ["https"],
    authScope: "the browser tab's suno.com session and presigned S3 upload forms",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "Every suno.com API request, presigned audio upload, and audio download runs inside the user's logged-in Suno tab through ExtensionTab.evaluate and ExtensionTab.download. No server socket opens."
  },
  {
    file: "packages/runtime/src/providers/suno-visuals.ts",
    owner: "Suno browser visual generation, uploads, and downloads",
    inputSource: "provider-response",
    schemes: ["https"],
    authScope: "the browser tab's suno.com session and presigned S3 upload forms",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "Every /a/api/visual/* request, presigned media upload, and generated image or video download runs inside the user's logged-in Suno tab through ExtensionTab.evaluate and ExtensionTab.download. No server socket opens."
  },
  {
    file: "packages/game-renderer/src/standalone-assets.ts",
    owner: "verified standalone game media",
    inputSource: "fixed",
    schemes: ["relative"],
    authScope: "the page's own cookies",
    redirects: "none",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "The browser fetches only ./assets/<binding SHA-256>.<allowed media extension>, rejects redirects, and verifies the response digest before supplying bytes or Blob URLs to player consumers. No server socket opens."
  },
  {
    file: "packages/cli-timeline/src/preview/page.ts",
    owner: "nodetool timeline preview page",
    inputSource: "fixed",
    schemes: ["relative"],
    authScope: "the page's own cookies",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "The page script the preview server serves fetches only its own /api/source endpoint. No server socket opens."
  },
  {
    file: "packages/game-renderer/src/standalone-player.ts",
    owner: "standalone game player assets",
    inputSource: "fixed",
    schemes: ["relative"],
    authScope: "the page's own cookies",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "The exported player fetches its fixed relative game.json and only asset paths under ./assets/ from its own static origin."
  },
  {
    file: "packages/game-renderer/src/standalone-player3d.ts",
    owner: "standalone 3D game player assets",
    inputSource: "fixed",
    schemes: ["relative"],
    authScope: "the page's own cookies",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "The browser fetches fixed relative game.json and manifest.json plus digest-named ./assets/ paths validated against the closed manifest. Its connect-src self CSP constrains browser redirects to the static origin, and no server socket opens."
  },
  {
    file: "packages/game-renderer/src/native-cpp/player.ts",
    owner: "native C++ browser game export assets",
    inputSource: "operator",
    schemes: ["http", "https"],
    authScope: "the page's cookies only for same-origin requests (browser fetch default)",
    redirects: "none",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "The embedding page supplies the static base URL. Browser fetch loads fixed game.json and declared assets/<path> only; the broker rejects noncanonical relative paths and verifies declared size and SHA-256 before use. All fetches reject redirects. Installed exports apply connect-src self CSP; no server socket opens."
  },
  {
    file: "packages/game-renderer/src/audio/player.ts",
    owner: "browser game audio assets",
    inputSource: "workflow",
    schemes: ["http", "https", "relative"],
    authScope: "the page's own cookies",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "The browser player supplies asset URLs resolved by the web app or relative paths under ./assets/ in a standalone export."
  },
  {
    file: "packages/game-renderer/src/browser-fonts.ts",
    owner: "browser game font assets",
    inputSource: "workflow",
    schemes: ["http", "https", "relative"],
    authScope: "the page's own cookies",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "The browser player supplies asset URLs resolved by the web app or relative paths under ./assets/ in a standalone export."
  },
  {
    file: "packages/document-cores-wasm/src/index.ts",
    owner: "document-cores WebAssembly loader",
    inputSource: "fixed",
    schemes: ["relative"],
    authScope: "the page's own cookies",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "Loads fixed bundled ../wasm/<core>.wasm modules relative to import.meta.url. Node reads local file: URLs with node:fs/promises; fetch runs only in browser builds against static app assets and opens no server socket."
  },
  {
    file: "packages/image-nodes/src/nodes/image-io.ts",
    owner: "image ref → bytes (browser branch)",
    inputSource: "workflow",
    schemes: ["http", "https", "relative"],
    authScope: "the page's own cookies",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "Guarded by `!IS_NODE`: the socket is the viewer's browser, and the server path above it is loadMediaRefBytes."
  },
  {
    file: "packages/core-nodes/src/nodes/fake-media.ts",
    owner: "browser-only image filter",
    inputSource: "workflow",
    schemes: ["http", "https", "data"],
    authScope: "the page's own cookies",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "Returns the input untouched off the browser worker; the fetch feeds createImageBitmap."
  },
  {
    file: "packages/browser/src/capture.ts",
    owner: "in-page capture",
    inputSource: "workflow",
    schemes: ["http", "https"],
    authScope: "the driven page's credentials",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "browser",
    guardedBy: [],
    note: "Runs inside `page.evaluate`, so the request comes from the driven browser, not from Node."
  },

  // ------------------------------------------------------------ infrastructure
  {
    file: "packages/runtime/src/context.ts",
    owner: "ProcessingContext._fetch",
    inputSource: "none",
    schemes: ["http", "https"],
    authScope: "caller's",
    redirects: "runtime-follows",
    dnsRebinding: "n/a",
    policy: "infrastructure",
    guardedBy: [],
    note: "The injectable fetch seam a provider may be constructed with; safeFetch takes it as fetchImpl so screening still runs on every hop."
  },
  {
    file: "packages/agents/src/codeact/nodetool-api.ts",
    owner: "CodeAct prompt text",
    inputSource: "none",
    schemes: [],
    authScope: "none",
    redirects: "none",
    dnsRebinding: "n/a",
    policy: "infrastructure",
    guardedBy: [],
    note: "The match is prose describing `nodetool.web.fetch(url)` to a model, not a call."
  },

  // --------------------------------------------------------------- fixed hosts
  fixedHost(
    "packages/agents/src/apify/client.ts",
    "Apify API client",
    "APIFY_API_TOKEN (host-held)",
    "api.apify.com, path built from a validated actor id."
  ),
  fixedHost(
    "packages/agents/src/serpapi/client.ts",
    "SerpAPI client",
    "SERPAPI_API_KEY (host-held)",
    "serpapi.com; parameters checked against the engine's contract first."
  ),
  fixedHost(
    "packages/agents/src/tools/dataseo-tools.ts",
    "DataForSEO tools",
    "DataForSEO basic auth",
    "api.dataforseo.com."
  ),
  fixedHost(
    "packages/agents/src/tools/serp-providers/apify-provider.ts",
    "Apify search backend",
    "APIFY_API_TOKEN",
    "api.apify.com run and dataset endpoints."
  ),
  fixedHost(
    "packages/agents/src/tools/serp-providers/brave-provider.ts",
    "Brave search backend",
    "BRAVE_API_KEY",
    "api.search.brave.com."
  ),
  fixedHost(
    "packages/agents/src/tools/serp-providers/dataforseo-provider.ts",
    "DataForSEO search backend",
    "DataForSEO basic auth",
    "api.dataforseo.com."
  ),
  fixedHost(
    "packages/agents/src/tools/serp-providers/gemini-provider.ts",
    "Gemini search backend",
    "GEMINI_API_KEY",
    "generativelanguage.googleapis.com, model id from a constant."
  ),
  fixedHost(
    "packages/compute/src/providers/runpod-availability.ts",
    "RunPod GPU availability query",
    "RUNPOD_API_KEY (host-held)",
    "api.runpod.io GraphQL. RUNPOD_GRAPHQL_URL, set by the operator, can replace it. No caller or model supplies one."
  ),
  fixedHost(
    "packages/runtime/src/providers/elevenlabs-provider.ts",
    "ElevenLabs provider (TTS and STT, incl. the elevenlabs-nodes request nodes)",
    "ELEVENLABS_API_KEY",
    "api.elevenlabs.io."
  ),
  fixedHost(
    "packages/fal-codegen/src/fal-pricing-fetch.ts",
    "FAL pricing generator",
    "FAL_API_KEY",
    "Build-time only; never runs on a server."
  ),
  fixedHost(
    "packages/fal-codegen/src/schema-fetcher.ts",
    "FAL schema generator",
    "FAL_API_KEY",
    "Build-time only."
  ),
  fixedHost(
    "packages/kie-codegen/src/schema-fetcher.ts",
    "KIE schema generator",
    "KIE_API_KEY",
    "Build-time only."
  ),
  fixedHost(
    "packages/replicate-codegen/src/schema-fetcher.ts",
    "Replicate schema generator",
    "REPLICATE_API_TOKEN",
    "Build-time only."
  ),
  fixedHost(
    "packages/fal-nodes/src/fal-base.ts",
    "FAL node local storage read",
    "none",
    "A /api/storage/<key> read from the local server. Workflow http(s) uris go through fetchExternalMedia, and the FAL queue and upload run in the runtime provider."
  ),
  fixedHost(
    "packages/fal-nodes/src/fal-billing.ts",
    "FAL billing",
    "FAL_API_KEY",
    "fal.ai billing endpoint."
  ),
  fixedHost(
    "packages/fal-nodes/src/fal-dynamic.ts",
    "FAL model discovery",
    "FAL_API_KEY",
    "OpenAPI + model-info URLs built from a constant base."
  ),
  fixedHost(
    "packages/runtime/src/providers/fal-provider.ts",
    "FAL queue + upload",
    "FAL_API_KEY",
    "queue.fal.run submit, status and result, and the SDK storage upload, for capability calls and FAL node endpoint calls."
  ),
  fixedHost(
    "packages/huggingface/src/llama-cpp-download.ts",
    "GGUF model download",
    "HF_TOKEN",
    "huggingface.co, or the operator's HF_ENDPOINT mirror, path from the repo id the operator picked."
  ),
  fixedHost(
    "packages/llm-nodes/src/nodes/gemini.ts",
    "Gemini nodes",
    "GEMINI_API_KEY",
    "generativelanguage.googleapis.com; the video download beside them is guarded."
  ),
  fixedHost(
    "packages/models/src/codex-token.ts",
    "Codex OAuth refresh",
    "the user's refresh token",
    "A constant token endpoint."
  ),
  fixedHost(
    "packages/models/src/google-token.ts",
    "Google OAuth refresh",
    "the user's refresh token",
    "A constant token endpoint."
  ),
  fixedHost(
    "packages/protocol/src/mcp-oauth-providers.ts",
    "Remote MCP OAuth 2.1 metadata discovery (RFC 9728 / RFC 8414)",
    "none",
    "Attempts RFC 9728 protected-resource metadata at the pinned MCP_OAUTH_PROVIDERS resource origin first (validating resource including query and authorization_servers when returned, or proceeding directly to RFC 8414/OIDC auth-server metadata at the pinned issuer origin when unavailable); requires issuer, authorization_endpoint, and token_endpoint (same-origin HTTPS without credentials), treats registration_endpoint (falls back to static registrationUrl) and revocation_endpoint (falls back to static revocationUrl or omitted) as optional (same-origin HTTPS when present), checks S256 when code_challenge_methods_supported is advertised, and falls back to static spec constants on mismatch or failure."
  ),
  fixedHost(
    "packages/models/src/mcp-oauth-token.ts",
    "Remote MCP OAuth metadata discovery and token refresh",
    "none on .well-known discovery; the user's refresh token and registered client_id on the selected token endpoint",
    "Runs discoverMcpOAuthEndpoints against pinned MCP_OAUTH_PROVIDERS origins (RFC 9728 when present, continuing to RFC 8414/OIDC at the pinned issuer origin when absent; requiring matching issuer and same-origin HTTPS authorization/token endpoints, with optional registration/revocation endpoints falling back to static spec constants) and posts refresh requests with runtime-followed redirects."
  ),
  fixedHost(
    "packages/runtime/src/google/client.ts",
    "Google API client",
    "the user's Google OAuth token",
    "googleapis.com from constants."
  ),
  fixedHost(
    "packages/runtime/src/providers/codex-provider.ts",
    "Codex provider",
    "the user's Codex token",
    "Constant base URL."
  ),
  fixedHost(
    "packages/runtime/src/providers/huggingface-provider.ts",
    "HuggingFace provider",
    "HF_TOKEN",
    "router.huggingface.co."
  ),
  fixedHost(
    "packages/storage/src/s3/client.ts",
    "S3 storage adapter",
    "SigV4-signed operator credentials",
    "The bucket endpoint this install is configured with."
  ),
  fixedHost(
    "packages/storage/src/supabase-rest.ts",
    "Supabase storage adapter",
    "the service key",
    "The project URL this install is configured with."
  ),
  fixedHost(
    "packages/vectorstore/src/embedding.ts",
    "embedding backend",
    "provider key",
    "The configured embedding endpoint."
  ),
  fixedHost(
    "packages/vectorstore/src/postgrest.ts",
    "PostgREST vector store",
    "the service key",
    "The configured PostgREST URL."
  ),
  fixedHost(
    "packages/websocket/src/models-api.ts",
    "model catalog routes",
    "provider keys",
    "Provider catalog endpoints from constants."
  ),
  fixedHost(
    "packages/websocket/src/oauth-api.ts",
    "OAuth routes (standard and remote MCP OAuth 2.1)",
    "the OAuth code, PKCE verifier, or refresh token in flight; none on .well-known discovery or dynamic registration",
    "HuggingFace, GitHub, and OpenAI use constant endpoints; remote MCP OAuth providers (Higgsfield, Runway, Pika, Krea) run discoverMcpOAuthEndpoints (RFC 9728 when present, continuing to RFC 8414/OIDC at the pinned issuer origin when absent; requiring matching issuer and same-origin HTTPS authorization/token URLs, treating registration and revocation endpoints as optional with static spec fallback) and construct callback redirect URIs from NODETOOL_PUBLIC_URL or Fastify trustProxy-evaluated protocol/host."
  ),
  fixedHost(
    "packages/websocket/src/routes/fal-credits.ts",
    "FAL credits route",
    "FAL_API_KEY",
    "A constant billing endpoint."
  ),
  fixedHost(
    "packages/websocket/src/routes/fal-pricing.ts",
    "FAL pricing route",
    "FAL_API_KEY",
    "A constant pricing endpoint."
  ),
  fixedHost(
    "packages/websocket/src/routes/fal-pricing-estimate.ts",
    "FAL pricing estimate route",
    "FAL_API_KEY",
    "A constant pricing endpoint."
  ),
  fixedHost(
    "packages/websocket/src/routes/fal-webhook.ts",
    "FAL webhook signature verification",
    "none",
    "The constant fal JWKS endpoint."
  ),
  fixedHost(
    "packages/websocket/src/routes/atlascloud-webhook.ts",
    "AtlasCloud webhook signature verification",
    "none",
    "The constant AtlasCloud JWKS endpoint."
  ),
  fixedHost(
    "packages/websocket/src/routes/kie-credits.ts",
    "KIE credits route",
    "KIE_API_KEY",
    "A constant credits endpoint."
  ),
  fixedHost(
    "packages/websocket/src/trpc/routers/models.ts",
    "model tRPC router",
    "provider keys",
    "Provider catalog endpoints from constants; Hub search uses huggingface.co or the operator's HF_ENDPOINT mirror."
  ),
  {
    file: "packages/websocket/src/trpc/routers/models.ts",
    owner: "Hugging Face Hub search on a user's HF_ENDPOINT",
    inputSource: "operator",
    schemes: ["https"],
    authScope:
      "The user's own HF_TOKEN, if saved. The server's HF token goes only to the operator endpoint.",
    redirects: "checked-per-hop",
    dnsRebinding: "deployment-egress",
    policy: "guarded",
    guardedBy: ["safeFetch"],
    note: "On a shared server (auth enforced or cloud profile), Hub search against an endpoint from the user's settings goes through safeFetch. The operator endpoint, and any endpoint on a single-user install, uses the global fetch."
  },
  fixedHost(
    "packages/runtime/src/providers/kie-provider.ts",
    "KIE provider API calls",
    "KIE_API_KEY",
    "kie.ai endpoints; the downloads beside them are guarded."
  ),
  fixedHost(
    "packages/runtime/src/providers/meshy-provider.ts",
    "Meshy API calls",
    "MESHY_API_KEY",
    "api.meshy.ai; the model download beside them is guarded."
  ),
  fixedHost(
    "packages/runtime/src/providers/rodin-provider.ts",
    "Rodin API calls",
    "RODIN_API_KEY",
    "Hyper3D endpoints; the model download beside them is guarded."
  ),
  fixedHost(
    "packages/runtime/src/providers/topaz-provider.ts",
    "Topaz provider and node pack API calls",
    "TOPAZ_API_KEY",
    "api.topazlabs.com; the download beside them is guarded."
  ),
  fixedHost(
    "packages/runtime/src/providers/kie-endpoint.ts",
    "KIE endpoint API calls",
    "KIE_API_KEY",
    "kie.ai endpoints; a route path must be an /api/v1/ path. The result downloads beside them are guarded."
  ),
  guardedSafeFetch(
    "packages/sidecar/src/provider-bridge.ts",
    "sidecar provider bridge downloadMedia fallback",
    "provider-response",
    "Downloads provider-returned media URLs for providers without a custom downloadMedia handler through safeFetch."
  ),
  {
    file: "packages/agents/src/capabilities/local-browser.ts",
    owner: "local headless Chrome screenshot capture",
    inputSource: "model",
    schemes: ["https"],
    authScope: "none",
    redirects: "none",
    dnsRebinding: "resolve-and-check",
    policy: "guarded",
    guardedBy: ["isSafePublicHttpsUrl", "assertResolvedHostAllowed"],
    note: "Validates initial URL and CDP Fetch.requestPaused requests against public HTTPS and DNS-resolved public IPs when auth is enforced."
  },
  guardedMedia(
    "packages/runtime/src/providers/openai-provider.ts",
    "OpenAI provider image URI fetch",
    "Fetches caller-supplied image URIs for vision inputs through fetchExternalMedia with bounded byte reads."
  ),
  guardedMedia(
    "packages/runtime/src/providers/ollama-provider.ts",
    "Ollama provider image URI fetch",
    "Fetches caller-supplied image URIs for vision inputs through fetchExternalMedia with bounded byte reads."
  ),
];
