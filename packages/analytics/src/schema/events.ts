import {
  GUI_CLIENT_TYPES,
  INTERACTIVE_CLIENT_TYPES,
  type AnalyticsClientType
} from "./clients.js";
import {
  APP_PAGES,
  COMMAND_CATEGORIES,
  CONSENT_SURFACES,
  DOCUMENT_KINDS,
  COUNT_BUCKETS,
  DURATION_BUCKETS,
  EDITOR_MODES,
  ERROR_CATEGORIES,
  EXECUTION_MODES,
  EXPORT_FORMATS,
  EXPORT_DOCUMENT_KINDS,
  FEATURES,
  FIRST_RUN_STARTERS,
  HOME_ENTRIES,
  HOME_STATES,
  KEY_PROVIDERS,
  KEY_SURFACES,
  MODE_DOCUMENT_KINDS,
  NODE_COUNT_BUCKETS,
  PANELS,
  PROVIDER_CAPABILITIES,
  PROVIDER_SETUP_TRIGGERS,
  SHARED_DOCUMENT_KINDS,
  SHARE_LINK_ROLES,
  TIME_ZONE_REGIONS,
  UI_LANGUAGES,
  VIEWPORT_CLASSES
} from "./properties.js";

/**
 * One allowlisted event: which clients may emit it and the exact set of
 * properties it carries. Every property is required and takes one value from
 * its enum. There is no optional or free-form property.
 */
export interface AnalyticsEventDefinition {
  readonly clients: readonly AnalyticsClientType[];
  readonly properties: Readonly<Record<string, readonly string[]>>;
}

const BACKEND_ONLY = ["cloud_backend"] as const;

/**
 * The complete event table. An event or property missing here cannot be
 * emitted, serialized or ingested. Prefer one shared event with a
 * `clientType` over a per-client event with the same meaning.
 */
export const ANALYTICS_EVENTS = {
  /** A GUI client finished booting. */
  app_started: { clients: GUI_CLIENT_TYPES, properties: {} },
  /**
   * The language the browser or operating system asks for and the continent
   * of the device's time zone, sent once per session after `app_started`.
   * A separate event so that builds which send `app_started` with no
   * properties stay valid.
   */
  app_locale: {
    clients: GUI_CLIENT_TYPES,
    properties: { language: UI_LANGUAGES, region: TIME_ZONE_REGIONS }
  },
  /** One CLI invocation, reported by top-level command category only. */
  cli_started: {
    clients: ["npm_cli"],
    properties: { commandCategory: COMMAND_CATEGORIES }
  },
  /**
   * Product analytics was just turned on, from the one-time prompt or from
   * Settings. Sent after consent, like every other event. Its `prompt` count
   * divided by the prompt count gives the share of people who said yes.
   */
  consent_granted: {
    clients: GUI_CLIENT_TYPES,
    properties: { surface: CONSENT_SURFACES }
  },
  workflow_created: { clients: GUI_CLIENT_TYPES, properties: {} },
  /** Home showed the first-run starters to someone who has not finished them. */
  first_run_viewed: {
    clients: GUI_CLIENT_TYPES,
    properties: { viewport: VIEWPORT_CLASSES }
  },
  /** A first-run starter on Home was picked. */
  starter_selected: {
    clients: GUI_CLIENT_TYPES,
    properties: { starter: FIRST_RUN_STARTERS, viewport: VIEWPORT_CLASSES }
  },
  /**
   * A way to start on Home was used. Sent at most once per entry and Home
   * state per session, like the `*_opened` events, so its count is a count of
   * sessions that used the entry. Pressing send counts as `prompt` even when
   * the start then waits for a provider or a model.
   */
  home_start_used: {
    clients: GUI_CLIENT_TYPES,
    properties: {
      entry: HOME_ENTRIES,
      homeState: HOME_STATES,
      viewport: VIEWPORT_CLASSES
    }
  },
  /**
   * The provider setup dialog opened. Every open is sent. Against
   * `provider_key_saved` with surface `provider_setup` it gives how often
   * the dialog ends without a connected provider.
   */
  provider_setup_opened: {
    clients: GUI_CLIENT_TYPES,
    properties: {
      trigger: PROVIDER_SETUP_TRIGGERS,
      capability: PROVIDER_CAPABILITIES,
      viewport: VIEWPORT_CLASSES
    }
  },
  /**
   * A provider key was saved and the server accepted it. Never the key, its
   * name when it is not a well-known provider, or whether it was valid.
   */
  provider_key_saved: {
    clients: GUI_CLIENT_TYPES,
    properties: {
      provider: KEY_PROVIDERS,
      surface: KEY_SURFACES,
      viewport: VIEWPORT_CLASSES
    }
  },
  /**
   * The first output this browser saw: a chat reply, a finished workflow run,
   * a screenplay, a game design or a Create tab take. Sent once per browser. The duration is
   * measured from the page load that produced it.
   */
  first_result: {
    clients: GUI_CLIENT_TYPES,
    properties: {
      feature: FEATURES,
      durationBucket: DURATION_BUCKETS,
      viewport: VIEWPORT_CLASSES
    }
  },
  /**
   * A workspace tab of this kind became the active tab. This and the next two
   * events are sent at most once per surface per session, so their count is a
   * count of sessions that opened the surface, not of clicks. A tab or panel
   * restored at launch is not reported until it is opened again.
   */
  document_opened: {
    clients: GUI_CLIENT_TYPES,
    properties: { documentKind: DOCUMENT_KINDS, viewport: VIEWPORT_CLASSES }
  },
  /** An app page tab (Settings, Costs, Model manager, ...) became active. */
  page_opened: {
    clients: GUI_CLIENT_TYPES,
    properties: { page: APP_PAGES, viewport: VIEWPORT_CLASSES }
  },
  /** A left panel view, a bottom panel view or the inspector was shown. */
  panel_opened: {
    clients: GUI_CLIENT_TYPES,
    properties: { panel: PANELS, viewport: VIEWPORT_CLASSES }
  },
  /**
   * An export finished and the file reached the person: a download started or
   * the asset was saved. A cancelled or failed export sends nothing.
   */
  cut_exported: {
    clients: GUI_CLIENT_TYPES,
    properties: {
      documentKind: EXPORT_DOCUMENT_KINDS,
      format: EXPORT_FORMATS,
      viewport: VIEWPORT_CLASSES
    }
  },
  /** The owner made a share link. Invitations by name are not counted. */
  share_link_created: {
    clients: GUI_CLIENT_TYPES,
    properties: {
      documentKind: SHARED_DOCUMENT_KINDS,
      role: SHARE_LINK_ROLES,
      viewport: VIEWPORT_CLASSES
    }
  },
  /**
   * The person switched a document between its Simple and Expert editor,
   * from the bar or the ⋮ menu. The stored choice applied when a tab opens
   * is not reported.
   */
  editor_mode_set: {
    clients: GUI_CLIENT_TYPES,
    properties: {
      documentKind: MODE_DOCUMENT_KINDS,
      mode: EDITOR_MODES,
      viewport: VIEWPORT_CLASSES
    }
  },
  workflow_run: {
    clients: INTERACTIVE_CLIENT_TYPES,
    properties: {
      executionMode: EXECUTION_MODES,
      nodeCountBucket: NODE_COUNT_BUCKETS
    }
  },
  workflow_run_succeeded: {
    clients: INTERACTIVE_CLIENT_TYPES,
    properties: {
      executionMode: EXECUTION_MODES,
      nodeCountBucket: NODE_COUNT_BUCKETS,
      durationBucket: DURATION_BUCKETS
    }
  },
  workflow_run_failed: {
    clients: INTERACTIVE_CLIENT_TYPES,
    properties: {
      executionMode: EXECUTION_MODES,
      nodeCountBucket: NODE_COUNT_BUCKETS,
      durationBucket: DURATION_BUCKETS,
      errorCategory: ERROR_CATEGORIES
    }
  },
  /**
   * Locally aggregated counters for one session, sent once when the session
   * ends instead of an event per interaction.
   */
  session_summary: {
    clients: INTERACTIVE_CLIENT_TYPES,
    properties: {
      workflowRuns: COUNT_BUCKETS,
      workflowsCreated: COUNT_BUCKETS
    }
  },
  execution_started: {
    clients: BACKEND_ONLY,
    properties: { executionMode: EXECUTION_MODES, feature: FEATURES }
  },
  execution_completed: {
    clients: BACKEND_ONLY,
    properties: {
      executionMode: EXECUTION_MODES,
      feature: FEATURES,
      durationBucket: DURATION_BUCKETS
    }
  },
  execution_failed: {
    clients: BACKEND_ONLY,
    properties: {
      executionMode: EXECUTION_MODES,
      feature: FEATURES,
      durationBucket: DURATION_BUCKETS,
      errorCategory: ERROR_CATEGORIES
    }
  }
} as const satisfies Record<string, AnalyticsEventDefinition>;

type EventTable = typeof ANALYTICS_EVENTS;

export type AnalyticsEventName = keyof EventTable;

export const ANALYTICS_EVENT_NAMES = Object.keys(
  ANALYTICS_EVENTS
) as AnalyticsEventName[];

type PropertiesOf<N extends AnalyticsEventName> = {
  -readonly [K in keyof EventTable[N]["properties"]]: EventTable[N]["properties"][K] extends readonly (infer V)[]
    ? V
    : never;
};

/**
 * What application code passes to `track`. A discriminated union derived from
 * {@link ANALYTICS_EVENTS}, so an unknown event name, a missing property, an
 * extra property or a value outside its enum is a type error.
 */
export type AnalyticsEvent = {
  [N in AnalyticsEventName]: { event: N; properties: PropertiesOf<N> };
}[AnalyticsEventName];

export type AnalyticsEventProperties = AnalyticsEvent["properties"];

export function isAnalyticsEventName(
  value: unknown
): value is AnalyticsEventName {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(ANALYTICS_EVENTS, value)
  );
}
