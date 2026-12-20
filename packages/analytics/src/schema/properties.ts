/**
 * Every value an analytics property may take. Properties are enums or
 * buckets, never free text or exact numbers, so they cannot carry user content
 * and stay low-cardinality. Adding a value here is a privacy review: check it
 * for content, cardinality and fingerprinting risk first.
 */

export const NODE_COUNT_BUCKETS = ["0", "1-5", "6-20", "21-100", "101+"] as const;
export type NodeCountBucket = (typeof NODE_COUNT_BUCKETS)[number];

export const DURATION_BUCKETS = [
  "<1s",
  "1-10s",
  "10-30s",
  "30s-2m",
  "2-10m",
  "10m+"
] as const;
export type DurationBucket = (typeof DURATION_BUCKETS)[number];

export const COUNT_BUCKETS = ["0", "1", "2-5", "6-20", "21+"] as const;
export type CountBucket = (typeof COUNT_BUCKETS)[number];

export const EXECUTION_MODES = ["local", "cloud"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const ERROR_CATEGORIES = [
  "provider",
  "validation",
  "cancelled",
  "timeout",
  "missing_model",
  "missing_secret",
  "runtime",
  "unknown"
] as const;
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

/**
 * Viewport width class, from the window width alone: under 600 CSS pixels is
 * a phone, under 1024 a tablet. Never a size, a device model or a user agent.
 */
export const VIEWPORT_CLASSES = ["phone", "tablet", "desktop"] as const;
export type ViewportClass = (typeof VIEWPORT_CLASSES)[number];

/**
 * The primary subtag of the language the browser or operating system asks
 * for, such as `de` from `de-AT`. The app's own interface languages are listed,
 * plus a few more that are common on the web. Any other language is `other`.
 * Never a region subtag, a script or the full list of preferred languages.
 */
export const UI_LANGUAGES = [
  "ar",
  "cs",
  "da",
  "de",
  "en",
  "es",
  "fi",
  "fr",
  "he",
  "hi",
  "hu",
  "id",
  "it",
  "ja",
  "ko",
  "nb",
  "nl",
  "pl",
  "pt",
  "ro",
  "ru",
  "sv",
  "th",
  "tr",
  "uk",
  "vi",
  "zh",
  "other"
] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];

/**
 * The continent of the device's time zone, from the first part of its IANA
 * name (`Europe/Berlin` is `europe`). Ocean, polar and UTC zones are `other`.
 * Never a country, a city or the time zone itself.
 */
export const TIME_ZONE_REGIONS = [
  "africa",
  "americas",
  "asia",
  "europe",
  "oceania",
  "other"
] as const;
export type TimeZoneRegion = (typeof TIME_ZONE_REGIONS)[number];

/** Where product analytics was turned on: the one-time prompt or Settings → Privacy. */
export const CONSENT_SURFACES = ["prompt", "settings"] as const;
export type ConsentSurface = (typeof CONSENT_SURFACES)[number];

/** The first-run starters on Home. */
export const FIRST_RUN_STARTERS = [
  "first_task",
  "game",
  "storyboard",
  "template"
] as const;
export type FirstRunStarter = (typeof FIRST_RUN_STARTERS)[number];

/**
 * The kind of tab opened in the web or desktop workspace: a document or tool
 * kind, or a project or guided-flow view. Never which document or project.
 */
export const DOCUMENT_KINDS = [
  "workflow",
  "image",
  "svg",
  "sketch",
  "timeline",
  "storyboard",
  "script",
  "jsscript",
  "skill",
  "model3d",
  "audio",
  "text",
  "document",
  "application",
  "example_app",
  "game",
  "chat",
  "workspace_file",
  "create",
  "project_list",
  "project",
  "project_new",
  "guided_flow"
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/** An app page opened as a workspace tab. A page missing here reports `other`. */
export const APP_PAGES = [
  "assets",
  "tutorials",
  "examples",
  "costs",
  "models",
  "packages",
  "collections",
  "entities",
  "lipsync",
  "effects",
  "memory",
  "settings",
  "admin",
  "other"
] as const;
export type AppPage = (typeof APP_PAGES)[number];

/**
 * A side panel view, a bottom panel view or the inspector. The left panel's
 * views come first, then the bottom panel's, then `inspector`. `logs`,
 * `queue`, `generations`, `workers` and `trace` were bottom panel views until
 * `activity` replaced them; they stay for earlier events.
 */
export const PANELS = [
  "documents",
  "workflows",
  "chats",
  "sketches",
  "timelines",
  "storyboards",
  "entities",
  "examples",
  "scripts",
  "jsscripts",
  "skills",
  "apps",
  "settings",
  "history",
  "favorites",
  "assets",
  "library",
  "files",
  "nodes",
  "more",
  "logs",
  "queue",
  "generations",
  "workers",
  "versions",
  "trace",
  "activity",
  "inspector"
] as const;
export type Panel = (typeof PANELS)[number];

/** The document a cut left from. */
export const EXPORT_DOCUMENT_KINDS = ["timeline", "storyboard"] as const;
export type ExportDocumentKind = (typeof EXPORT_DOCUMENT_KINDS)[number];

/**
 * What an export wrote: a rendered video file, a rendered video saved to the
 * asset library, the project archive, an editor sequence with its media, or
 * the media files alone.
 */
export const EXPORT_FORMATS = [
  "video",
  "asset",
  "project_zip",
  "premiere_xml",
  "fcpxml",
  "media_zip"
] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** The kind of document a share link was made for. Never which document. */
export const SHARED_DOCUMENT_KINDS = [
  "workflow",
  "storyboard",
  "script",
  "timeline",
  "sketch",
  "application",
  "jsscript"
] as const;
export type SharedDocumentKind = (typeof SHARED_DOCUMENT_KINDS)[number];

/**
 * Documents with a Simple and an Expert editor. `image` is the sketch editor
 * opened on a picture from the library.
 */
export const MODE_DOCUMENT_KINDS = ["sketch", "image", "timeline"] as const;
export type ModeDocumentKind = (typeof MODE_DOCUMENT_KINDS)[number];

/** Which editor a document with two editors was switched to. */
export const EDITOR_MODES = ["simple", "expert"] as const;
export type EditorMode = (typeof EDITOR_MODES)[number];

/** What a share link grants. `public` opens without an account. */
export const SHARE_LINK_ROLES = ["viewer", "editor", "public"] as const;
export type ShareLinkRole = (typeof SHARE_LINK_ROLES)[number];

/**
 * The product area a backend execution or a first result belongs to. `create`
 * is a Create tab take: a picture, clip or voice line.
 */
export const FEATURES = [
  "workflow",
  "agent",
  "chat",
  "storyboard",
  "timeline",
  "game",
  "app",
  "create"
] as const;
export type Feature = (typeof FEATURES)[number];

/**
 * The top-level CLI command, as a category. Subcommands, arguments and flags
 * are never reported. A command missing from this list reports `other`.
 */
export const COMMAND_CATEGORIES = [
  "run",
  "workflows",
  "chat",
  "agent",
  "serve",
  "mcp",
  "debug",
  "validate",
  "node",
  "models",
  "packs",
  "deploy",
  "worker",
  "timeline",
  "sketch",
  "game",
  "app",
  "projects",
  "settings",
  "secrets",
  "telemetry",
  "info",
  "other"
] as const;
export type CommandCategory = (typeof COMMAND_CATEGORIES)[number];

/**
 * A way to start on Home: the prompt's send, a skill chip, a creation card
 * (by kind), a Studio, the "More ways to start" fold, an action offered for
 * attached files, or the returning Home's recent work. Never which project,
 * document or skill.
 */
export const HOME_ENTRIES = [
  "prompt",
  "skill_chip",
  "card_image",
  "card_video",
  "card_storyboard",
  "card_app",
  "card_workflow",
  "card_script",
  "card_speech",
  "card_game",
  "card_entity",
  "card_model3d",
  "card_examples",
  "card_blank_document",
  "card_comfy",
  "studio",
  "more_ways",
  "file_action",
  "recent_project",
  "all_projects",
  "recent_document",
  "recent_chat",
  "project_files"
] as const;
export type HomeEntry = (typeof HOME_ENTRIES)[number];

/** Home before the first result (the first-run starters) or after it. */
export const HOME_STATES = ["first_run", "returning"] as const;
export type HomeState = (typeof HOME_STATES)[number];

/**
 * Why the provider setup dialog opened: a feature needed a provider that is
 * not connected, a provider refused the saved credential during a run, or the
 * person opened it to look (no feature named).
 */
export const PROVIDER_SETUP_TRIGGERS = ["blocked", "auth_failure", "browse"] as const;
export type ProviderSetupTrigger = (typeof PROVIDER_SETUP_TRIGGERS)[number];

/** The model capability the provider setup dialog was filtered to, or `any`. */
export const PROVIDER_CAPABILITIES = [
  "generate_message",
  "text_to_image",
  "text_to_speech",
  "automatic_speech_recognition",
  "text_to_music",
  "audio_to_audio",
  "lip_sync",
  "text_to_video",
  "generate_embedding",
  "text_to_3d",
  "image_to_3d",
  "any"
] as const;
export type ProviderCapability = (typeof PROVIDER_CAPABILITIES)[number];

/**
 * The provider whose key was saved, from a fixed list of well-known
 * providers. Any other key, including custom and service keys, is `other`.
 */
export const KEY_PROVIDERS = [
  "openai",
  "anthropic",
  "gemini",
  "google_vertex",
  "azure_openai",
  "groq",
  "mistral",
  "deepseek",
  "xai",
  "openrouter",
  "together",
  "cerebras",
  "minimax",
  "kimi",
  "dashscope",
  "huggingface",
  "replicate",
  "fal",
  "kie",
  "elevenlabs",
  "meshy",
  "kling",
  "bfl",
  "comfy",
  "runpod",
  "other"
] as const;
export type KeyProvider = (typeof KEY_PROVIDERS)[number];

/**
 * Where a provider key was saved: the provider setup dialog, Settings → API
 * keys, a key an assistant asked for in chat, or the GPU worker setup.
 */
export const KEY_SURFACES = ["provider_setup", "settings", "chat_request", "worker_setup"] as const;
export type KeySurface = (typeof KEY_SURFACES)[number];
