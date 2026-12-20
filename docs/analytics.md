# Product Analytics

NodeTool's product analytics are opt-in, anonymous, and limited to a fixed list
of typed events. This page describes what is collected, how each client asks
for consent, and how events travel and are stored. The code lives in
`packages/analytics` (`@nodetool-ai/analytics`).

## Rules

1. Nothing is sent until the person grants consent on that client. The one
   exception is the [consent prompt count](#consent-prompt-count) in the web
   clients: a record that the prompt was shown, with no ID, time or answer.
   The desktop app sends nothing before consent.
2. Events carry no account, organization, project, workflow, job or asset ID,
   and no IP address, hostname, port, path, URL or user agent.
3. Every event name and property is declared in
   `packages/analytics/src/schema/events.ts`. Values are
   enums or buckets. There is no `track(name, props)` with free-form data.
4. The client validates every event before it is queued, and the server
   validates it again before it is relayed or stored.
5. Analytics never changes product behavior. Every call swallows its own errors.

Session replay, DOM autocapture, keystroke tracking, prompt or content capture,
command-line capture, account-linked tracking and cross-client tracking are out
of scope. Do not add them.

## Clients

The client type is an explicit enum set by the code that creates the client. It
is never derived from a user agent.

| Client | Set by | Consent and ID stored in |
|---|---|---|
| `cloud_web` | web app when `/api/config` reports `cloudProfile` | browser `localStorage`, key prefix `nodetool.analytics.cloud_web` |
| `local_web` | web app outside Electron without the cloud profile | browser `localStorage`, key prefix `nodetool.analytics.local_web` |
| `local_desktop` | web app inside Electron (`window.api`) | the desktop app's own `localStorage`, key prefix `nodetool.analytics.local_desktop` |
| `npm_cli` | the `nodetool` CLI | `~/.nodetool/telemetry.json`, mode 0600 |
| `cloud_backend` | the API server | nothing stored; enabled by the operator |

Consent never moves between clients. Granting it in the Cloud web app does not
enable the desktop app, the local web UI or the CLI, and the reverse is also
true. Signing in or out does not read or change analytics state, so the
anonymous ID is the same before and after sign-in and is never merged with an
account.

## Consent

Each client stores three separate decisions: `productAnalytics`,
`diagnostics` and `crashReports`. Each is `unset`, `granted` or `denied`. Only
product analytics has a sender. Diagnostics and crash reports have no
implementation and stay off.

- Web and desktop: Settings → Privacy has the switch, the list of what is and
  is not collected, and the recent events exactly as serialized. A small
  non-modal card asks once: after the first successful workflow run, in the
  Cloud web app when Home first shows the first-run starters, or after two
  minutes of use in a session (time counts only while the window is visible
  and focused). Answering or ignoring it records that it was asked, and the
  timer never starts for someone already asked.
- Cloud web app only: while the answer is pending, that session's events stay
  in memory. They are queued if the answer is yes and discarded if it is no,
  on reload, or when the page closes. They are never stored or sent before a
  yes, so the first steps of a first session are counted only with consent.
- CLI: `nodetool telemetry enable|disable|status|inspect`. The CLI never
  prompts. Installing, upgrading, `npx`, CI and importing a package never
  enable it or reset the decision.
- `NODETOOL_TELEMETRY=0` (or `false`, `off`, `no`) and `DO_NOT_TRACK=1` turn
  the CLI and backend off regardless of stored consent. No environment variable
  turns analytics on.

Revoking consent deletes the anonymous ID, the unsent queue and the session
counters right away.

### Consent prompt count

A person who says no or ignores the card sends nothing, so consented events
alone cannot give an opt-in rate. When the card appears in `cloud_web` or
`local_web`, the client posts one record to
`POST /api/analytics/v1/consent-prompt`, once per page load. The desktop app
(`local_desktop`) sends nothing before consent, and the server rejects a
record from it, so the opt-in rate covers the web clients only.

```json
{
  "schemaVersion": 1,
  "clientType": "cloud_web",
  "appVersion": "0.8.4",
  "platform": "web",
  "viewport": "phone"
}
```

It has no anonymous ID, session ID, time or answer, and the server rejects any
other field. The server keeps only a daily count of these records, under the
event name `consent_prompt_shown`. The opt-in rate is the sum of
`consent_granted` events with `surface` `prompt` divided by the sum of
`consent_prompt_shown` counts over the same days. The shape and its validator
are in `packages/analytics/src/schema/consent-prompt.ts` and
`validateConsentPromptShown`.

## Identity

- Anonymous ID: a random UUID created after consent. It rotates every 30 days
  and can be reset from Settings → Privacy.
- Session ID: a random UUID per app launch or CLI invocation.
- `cloud_backend` events carry neither.

Neither ID is derived from an account, a machine, a path or a hostname.

## Events

Every event has this envelope. `timestamp` is truncated to the hour.

```json
{
  "schemaVersion": 1,
  "event": "workflow_run_failed",
  "clientType": "local_desktop",
  "anonymousId": "3b241101-e2bb-4255-8caf-4136c566a962",
  "sessionId": "6fa459ea-ee8a-4ca4-894e-db77e160355e",
  "timestamp": "2026-10-17T21:00:00.000Z",
  "appVersion": "0.8.4",
  "platform": "macos",
  "properties": {
    "executionMode": "local",
    "nodeCountBucket": "6-20",
    "durationBucket": "10-30s",
    "errorCategory": "provider"
  }
}
```

| Event | Clients | Properties |
|---|---|---|
| `app_started` | web, desktop | none |
| `app_locale` | web, desktop | `language` (primary subtag such as `de`, one of 27 listed languages or `other`), `region` (`africa`, `americas`, `asia`, `europe`, `oceania`, `other`). Once per session, after `app_started` |
| `consent_granted` | web, desktop | `surface` (`prompt`, `settings`) |
| `cli_started` | CLI | `commandCategory` |
| `workflow_created` | web, desktop | none |
| `first_run_viewed` | web, desktop | `viewport` (`phone`, `tablet`, `desktop`) |
| `starter_selected` | web, desktop | `starter` (`first_task`, `game`, `storyboard`, `template`), `viewport` |
| `first_result` | web, desktop | `feature` (`workflow`, `agent`, `chat`, `storyboard`, `timeline`, `game`, `app`, `create` for a Create tab take), `durationBucket` since page load, `viewport`. Once per browser |
| `document_opened` | web, desktop | `documentKind` (tab kind such as `workflow`, `timeline`, `chat`, `project_list`), `viewport` |
| `page_opened` | web, desktop | `page` (`settings`, `costs`, `models`, ... or `other`), `viewport` |
| `panel_opened` | web, desktop | `panel` (a left panel view, a bottom panel view or `inspector`), `viewport` |
| `cut_exported` | web, desktop | `documentKind` (`timeline`, `storyboard`), `format` (`video`, `asset`, `project_zip`, `premiere_xml`, `fcpxml`, `media_zip`), `viewport`. Sent when the file reaches the person, not when the export starts |
| `share_link_created` | web, desktop | `documentKind` (`workflow`, `storyboard`, `script`, `timeline`, `sketch`, `application`, `jsscript`), `role` (`viewer`, `editor`, `public`), `viewport` |
| `editor_mode_set` | web, desktop | `documentKind` (`sketch`, `image`, `timeline`), `mode` (`simple`, `expert`), `viewport`. Sent when the person switches editors, not for the stored choice a tab opens with |
| `home_start_used` | web, desktop | `entry` (`prompt` when send is pressed, `skill_chip`, a creation card such as `card_image` or `card_blank_document`, `studio`, `more_ways`, `file_action`, `recent_project`, `all_projects`, `recent_document`, `recent_chat`, `project_files`), `homeState` (`first_run`, `returning`), `viewport`. Once per entry and Home state per session |
| `provider_setup_opened` | web, desktop | `trigger` (`blocked`, `auth_failure`, `browse`), `capability` (the model capability the dialog was filtered to, or `any`), `viewport`. Every open |
| `provider_key_saved` | web, desktop | `provider` (one of about 25 well-known providers, any other key is `other`), `surface` (`provider_setup`, `settings`, `chat_request`, `worker_setup`), `viewport`. Sent after the server stored the key |
| `workflow_run` | web, desktop, CLI | `executionMode`, `nodeCountBucket` |
| `workflow_run_succeeded` | web, desktop, CLI | adds `durationBucket` |
| `workflow_run_failed` | web, desktop, CLI | adds `durationBucket`, `errorCategory` |
| `session_summary` | web, desktop, CLI | `workflowRuns`, `workflowsCreated` as count buckets |
| `execution_started` | backend | `executionMode`, `feature` |
| `execution_completed` | backend | adds `durationBucket` |
| `execution_failed` | backend | adds `durationBucket`, `errorCategory` |

The three `*_opened` events are sent at most once per surface per session, so
a count of them is a count of sessions that opened the surface, not of clicks.
Only opens the person makes count: the tab and panels restored from storage at
launch are the baseline and are reported only when opened again. They carry
the kind of surface, never which document, project or page content.
`web/src/lib/surfaceAnalytics.ts` maps tab types and panel views to these
values with exhaustive tables, so a new tab type or panel view fails the type
check until it is mapped. See [Reading surface usage](#reading-surface-usage).

`errorCategory` is computed on the client from the error message, which never
leaves the process. The forbidden-field list in
`packages/analytics/src/privacy/forbidden-fields.ts`
rejects any event that contains an identity, credential or content field at
any depth.

`app_locale` is computed on the client. `language` is the primary subtag of
`navigator.language`, the language the browser or operating system asks for,
which can differ from the language NodeTool shows. `region` is the continent of
the device's time zone, read from the first part of its IANA name, so
`Europe/Vienna` becomes `europe`. The full language tag and the time zone never
leave the process. NodeTool does not send or store a country, a city or the
time zone, and does not derive any of them from the network. The ingest server
reads no geolocation header. Language and region are a separate event from
`app_started` because one invalid event rejects a whole batch, and builds
already in use send `app_started` with no properties.

To add an event, add it to `ANALYTICS_EVENTS` with enum or bucket properties,
bump nothing else unless the envelope changes, and add a test. Changing the
envelope requires a new `ANALYTICS_SCHEMA_VERSION`.

## Flow

```
web / desktop  ──POST same origin──▶  /api/analytics/v1/events  ──relay──▶  analytics endpoint
web / desktop  ──POST same origin──▶  /api/analytics/v1/consent-prompt  ──relay──▶  analytics host
CLI  ───────────────────POST───────────────────────────────────────────────▶  analytics endpoint
backend ── in process ──▶ relay or store
```

- Browser clients post to their own server, so the browser contacts no third
  party. Requests send no cookies and no referrer.
- `POST /api/analytics/v1/events` is exempt from auth, so it never resolves a
  user. It reads only the body, validates it, and then acts by mode:
  - relay (default): forwards the validated body to
    `NODETOOL_ANALYTICS_ENDPOINT` (default
    `https://api.nodetool.ai/api/analytics/v1/events`, the cloud API, which
    runs in ingest mode). No browser header
    travels on.
  - ingest (`NODETOOL_ANALYTICS_INGEST=1`): stores the batch.
  - off (`NODETOOL_ANALYTICS_RELAY=0`): accepts and discards.
- `POST /api/analytics/v1/consent-prompt` works the same way. In relay mode
  it forwards the record to the same path on the host of
  `NODETOOL_ANALYTICS_ENDPOINT`. A self-hosted or local web UI in the default
  relay mode therefore contacts `api.nodetool.ai` once when the card appears,
  before any answer. `NODETOOL_ANALYTICS_RELAY=0` stops it. The desktop app
  never sends the record.
- Clients batch up to 50 events, retry with backoff from 1 minute to 1 hour,
  and cap the offline queue at 500 events. The server refuses events older
  than 7 days.

## Storage and retention

Ingest writes two tables in `@nodetool-ai/models`:

- `nodetool_analytics_events`: the raw envelope plus the day it was received.
  Rows are deleted after 30 days by a daily sweep.
- `nodetool_analytics_daily`: counts per day, event, client type, platform,
  app version and property set, with no IDs. These are kept. Consent prompt
  records land only here, as `consent_prompt_shown` counted on the day they
  were received.

Neither table has a column for an IP address, header, user agent or account.
Both have row-level security with no policy on PostgreSQL, so only the server
role can read them.

## Reading surface usage

Usage share per surface comes from `nodetool_analytics_daily`, whose rows
count events per day, event, client type, platform, app version and property
set. The denominator is sessions that sent `app_started`, which every GUI
session sends once.

```sql
-- PostgreSQL. Share of GUI sessions that opened each surface, last 28 days.
-- `day` is an ISO date string and `properties` is JSON text.
WITH window_rows AS (
  SELECT * FROM nodetool_analytics_daily
  WHERE day >= to_char(CURRENT_DATE - 28, 'YYYY-MM-DD')
),
sessions AS (
  SELECT client_type, SUM(count) AS n
  FROM window_rows WHERE event = 'app_started'
  GROUP BY client_type
)
SELECT w.client_type,
       w.event,
       COALESCE(p ->> 'documentKind', p ->> 'page', p ->> 'panel') AS surface,
       SUM(w.count) AS opened,
       ROUND(SUM(w.count)::numeric / s.n, 3) AS share
FROM window_rows w
CROSS JOIN LATERAL (SELECT w.properties::jsonb AS p) props
JOIN sessions s USING (client_type)
WHERE w.event IN ('document_opened', 'page_opened', 'panel_opened')
GROUP BY w.client_type, w.event, surface, s.n
HAVING SUM(w.count) >= 20
ORDER BY w.client_type, share DESC;
```

Read the result with these limits:

- It covers only people who opted in, so it is biased toward engaged users.
  Compare surfaces with each other, not with an absolute target.
- A surface that is never opened appears as no row. Compare against the full
  value lists in `packages/analytics/src/schema/properties.ts` to list them.
- Report by `client_type`. Cloud, desktop and local web have different
  surfaces and audiences.
- Apply the minimum count (20 above) before publishing any figure, so a rare
  combination of version, platform, viewport, language or region cannot
  single out a person.
- The query groups `viewport` out. Add `p ->> 'viewport'` to the select and
  group to see what phones and tablets use.

## Reading the Home and provider funnels

`home_start_used` is sent once per entry and Home state per session, so its
count over `app_started` is the share of sessions that used that way to start.
Entries that stay near zero on `returning` Home are the removal candidates for
the subtraction studies. `homeState` separates the first-run Home (before the
first result) from the returning one, which show different controls.

```sql
-- PostgreSQL. Share of GUI sessions that used each way to start on Home.
WITH window_rows AS (
  SELECT * FROM nodetool_analytics_daily
  WHERE day >= to_char(CURRENT_DATE - 28, 'YYYY-MM-DD')
),
sessions AS (
  SELECT client_type, SUM(count) AS n
  FROM window_rows WHERE event = 'app_started'
  GROUP BY client_type
)
SELECT w.client_type,
       p ->> 'homeState' AS home_state,
       p ->> 'entry' AS entry,
       SUM(w.count) AS used,
       ROUND(SUM(w.count)::numeric / s.n, 3) AS share
FROM window_rows w
CROSS JOIN LATERAL (SELECT w.properties::jsonb AS p) props
JOIN sessions s USING (client_type)
WHERE w.event = 'home_start_used'
GROUP BY w.client_type, home_state, entry, s.n
HAVING SUM(w.count) >= 20
ORDER BY w.client_type, home_state, share DESC;
```

The provider funnel compares `provider_setup_opened` with
`provider_key_saved` whose `surface` is `provider_setup`, per day and client
type. The difference approximates dialogs closed without a saved key. It is
an approximation: one open can save two keys, and a sign-in with a ChatGPT or
Claude subscription saves no key and is not counted. Group the opens by
`trigger` and `capability` to see which blocked feature sends people there
most, and which of them end without a key.

The same limits as surface usage apply: opted-in users only, report per
`client_type`, and a minimum count before publishing a figure.

## Configuration

| Variable | Where | Effect |
|---|---|---|
| `NODETOOL_TELEMETRY=0` | CLI, backend | Off, whatever consent says |
| `DO_NOT_TRACK=1` | CLI, backend | Off, whatever consent says |
| `NODETOOL_ANALYTICS_ENDPOINT` | CLI, server relay | Destination. Must be https (the CLI also accepts localhost http) |
| `NODETOOL_ANALYTICS_INGEST=1` | server | Store batches instead of relaying |
| `NODETOOL_ANALYTICS_RELAY=0` | server | Discard browser batches and consent prompt records |
| `NODETOOL_ANALYTICS_BACKEND=1` | cloud server | Emit `cloud_backend` execution events |

Backend events are product analytics only. Latency, queue depth, worker health
and resource use belong to the OpenTelemetry pipeline in
`packages/runtime`.

## Operator checklist

The ingest code stores no IP address, but the network path in front of it can.
Before enabling ingest on a public host:

1. Turn off access logs, or drop the client IP and user agent from them, on the
   load balancer, CDN and reverse proxy in front of the analytics endpoint.
2. Keep Fastify's logger off for the analytics server (`logger: false` is the
   default in `packages/websocket/src/server.ts`).
3. Confirm no error tracker or APM captures request bodies or headers on that
   route.
4. Keep the retention sweep running: it starts with the server in ingest mode.
