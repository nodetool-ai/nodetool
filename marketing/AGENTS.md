# Marketing Site

This directory contains the Next.js marketing site, generated catalogs, recipe
guides, and public production media. Follow the repository
[development standards](../docs/DEVELOPMENT_STANDARDS.md),
[writing style](../docs/WRITING_STYLE.md), and
[brand guidelines](../docs/BRAND.md). Page copy follows
[NARRATIVE.md](NARRATIVE.md) for the message and
[site-editorial.spec.md](site-editorial.spec.md) for which page owns which
argument. Read both before adding a section to a page.

## Recipe Sources

- Edit recipe presentation and accepted-run metadata in
  `scripts/recipes.mjs`.
- Edit guided steps in `scripts/recipe-guides.mjs`.
- Treat `src/data/recipeEntries.generated.ts` as generated output. Run
  `npm run gen:recipes` from this directory after changing either source file.
  Verify drift with `npm run gen:recipes -- --check`.
- Keep public files under `public/recipes/runs/<run-id>/`. Keep source prompts,
  intermediate renders, evidence, and editable masters under
  `recipe-assets/<run-id>/` when the production record needs them.
- Record only measured media facts. Read dimensions, duration, frame rate,
  codecs, and audio channels from the final files before updating claims.

## Preset Showcase

`/presets` lists every camera, look and effect preset that has a preview, with
the poster, a hover or focus loop and the model that rendered it.

- Treat `src/data/presetShowcase.generated.ts` as generated output. Run
  `npm run gen:presets` after changing `packages/presets/catalog` or
  `packages/presets/runs`. Verify drift with `npm run gen:presets -- --check`,
  which `npm run seo:check` also runs.
- The generator builds each entry from an allow-list of fields. Run records
  hold `output_path` (a local path), `credits` and `cost_usd`, and none of them
  may reach the page or the generated file. Dreamina credits are not a list
  price. `npm run test:preset-showcase` pins this.
- The previews are drafts or edits rendered on Dreamina, mostly at 480p. State
  only what the record holds: the model, the resolution and the render mode.
  Make no quality, resolution or cost claim beyond that, and no BYOK claim.
- A video restyle renders as reference-to-video from another preset's preview
  (`source_url`), not as the `VideoToVideo` graph that eject builds. The page
  says so.
- A model id the generator has no display name for fails the run. Add its name
  to `MODEL_LABELS` in `scripts/generate-preset-showcase.mjs`.

## Guided Step Diagrams

Every recipe step shows a diagram that explains what the step does: what goes
in, where in NodeTool it happens and what it does, and what comes out. Each
recipe has its own file in `src/components/recipeSteps/`, keyed by the guide
step ids in `scripts/recipe-guides.mjs`, and registered by slug in
`src/components/recipeSteps/index.ts`. Build diagrams from the shared parts in
`StepDiagram.tsx`.

- Ground every picture and value in the recipe's accepted run. Pictures are
  frames or resizes of run files, made by
  `scripts/build-recipe-step-media.sh` into `public/recipes/step-media/`.
  Quoted fields, shot text, lines and timings come from the run's documents.
- Draw timelines to scale from recorded start and end times. Mark planned or
  pending work as planned, and say when a step happened outside NodeTool.
- Name a model or provider only when the run record names it.
- Keep each step description to one or two short sentences and each action to
  one direct verb phrase. Move production history into the example note.
- A step may keep an `image` in the guide data when it is a real capture of
  that step. The page links to it below the diagram. Store its exact
  intrinsic width and height.
- `tests/e2e/smoke.spec.ts` opens every step of every recipe and checks that
  the diagram is visible and its pictures load.

## Production Media

Use a stable, accepted render as the source for published media. Keep the
public set small: card or hero image, proof image when needed, poster, and final
video. Do not publish contact sheets, transcripts, extracted audio, prompts, or
temporary alignment files unless the page links to them.

Upscale photographic stills and final videos only after the edit is approved.
Do not apply generative upscalers to NodeTool UI screenshots because they can
alter labels, icons, and graph details.

For AtlasCloud enhancement:

- Use `atlascloud/image-upscaler` with `outscale: 2` and preserve the intended
  output format.
- Use `atlascloud/video-upscaler` with `target_resolution: "2k"` for an
  accepted 1080p master.
- AtlasCloud image jobs accept data URLs. The video upscaler may reject an
  inline video data URL, so pass a stable public HTTPS source URL when needed.
- Prefer the registered NodeTool AtlasCloud node or node-run harness. If the
  local registry does not expose the node, use the shared AtlasCloud transport
  helpers rather than implementing a second HTTP client.
- Download to a temporary directory first. Inspect the output before replacing
  public files.
- Inspect representative video frames from the beginning, middle, and end.
  Check faces, hands, product geometry, lettering, edges, and motion continuity.
- Decode the full video with FFmpeg. Confirm duration, resolution, frame rate,
  video codec, audio codec, and channel count with FFprobe.
- Update `scripts/recipes.mjs` with the actual enhanced dimensions and measured
  media facts, then regenerate the recipe catalog.

## Web Image Copies

Pages show resized WebP copies of large stills, not the source PNG or JPEG.
`scripts/generate-web-images.mjs` lists each source, its copy and the copy's
width. Run `npm run gen:web-images` after adding an entry, and delete a copy to
regenerate it after its source changes. Point share images (`ogImage`) at the
source file. Keep any image a page loads under 400 KB, which
`tests/e2e/image-weight.spec.ts` checks on the pages Search Console flagged
for slow mobile LCP. Give a video with controls `preload="none"`, so the
file does not load before the reader presses play.

## Ad Library Videos

Each concept in `src/data/adLibrary.json` plays a video rendered from a
NodeTool timeline. The builders are
`scripts/example-timelines/ad-library/<slug>.mjs`, and the editable masters
are `recipe-assets/ad-library/<slug>.timeline.json`. From the repository
root, run `node scripts/example-timelines/ad-library.mjs build`, `review`, or
`render` with the slug. `render` writes the web cut and its poster to
`public/ad-library/videos/` and records the measured facts as the concept's
`video`. Start every beat at the time the concept's beat sheet gives it.

## Storyboard Pages

`/storyboards` and `/storyboards/<slug>` come from the example bundles in
`packages/base-nodes/nodetool/examples/storyboards/`. A bundle gets a page only
when its rendered film exists in
`packages/base-nodes/nodetool/assets/nodetool-base/storyboards/<slug>/`.

- Treat `src/data/storyboardEntries.generated.ts` and
  `public/storyboards/` as generated output. Run `npm run gen:storyboards`
  after changing a bundle or a film. Verify drift with
  `npm run gen:storyboards -- --check`. The script needs `ffmpeg` and
  `ffprobe`.
- Films are not in git. They live in the `nodetool-media` R2 bucket under
  `showcase/storyboards/<slug>/<slug>.mp4` and play from
  `media.nodetool.ai`. Upload a re-rendered film to the same key. The generator
  reads a film's facts from a local copy when one exists, else from that URL.
  Neither git nor the app bundle holds the films.
- The generator reads each film's dimensions and duration. Shot start times
  scale the planned shot lengths to the measured duration.
- Add `StoryboardTeaser` to a landing page with a hand-picked `slugs` list that
  matches the page's topic.

## Timeline Editor Demo

`/studio` loads the app's real timeline editor, read-only, in an iframe when
the reader opens it. The page is `web/timeline-embed.html`, its code is in
`web/src/demo/timeline/embed/`, and it shows the Kite, Serein and Cadence
example timelines.

- Treat `public/embed/timeline/` as generated output. After a change to the
  timeline editor or the embed, run `npm run build:packages` at the root,
  then `npm run build:timeline-embed` in `web/`, and commit the result.
- The iframe mounts the English viewer from `@nodetool-ai/timeline-editor/viewer`
  with a read-only memory host. The [build config](../web/vite.timeline-embed.config.ts)
  copies the fonts and licenses for these films. Serve any new media from this
  site so playback works with no API connection.
- [The demo test](tests/e2e/timeline-editor-demo.spec.ts) checks that the editor
  loads on request and blocks edits before they change the film.

## Translated Pages

`/zh/<route>`, `/ja/<route>` and `/ko/<route>` pages translate English pages
into Simplified Chinese, Japanese and Korean. They are data:
`src/i18n/routes.ts` lists the translated routes per locale,
`src/i18n/<locale>/pages/` holds one content file per page, and
`components/localized/LocalizedPage.tsx` renders all of them. The language overviews (`/ja`, `/zh`, …) are a separate
set in `src/data/languagePages.ts` and pair with the home page.

- Add a page: its English route in `TRANSLATED_ROUTES`, a content file in
  `src/i18n/<locale>/pages/` registered in `src/i18n/<locale>/index.ts`, and
  a route file under `src/app/<locale>/`. Pass `languageAlternates(route)` as
  the English page's `alternates.languages`. `tests/e2e/zh-pages.spec.ts` and
  `tests/e2e/ja-ko-pages.spec.ts` check all four.
- Chinese and Japanese have more translated routes than Korean
  (`SECOND_PAGES` in `routes.ts`). The `demo` section kind renders the
  timeline or node editor demo with translated words around it. The editor
  inside the frame stays English.
- Translate published English copy. Read prices and counts through the
  `{token}` placeholders in `LocalizedPage.tsx`, never as typed numbers.
- Chinese pages only: lead provider lines with DeepSeek, Qwen (DashScope) and GLM, and reuse the
  mainland notes in `src/i18n/zh/shared.ts`. They name the `*_REGION` and
  `HF_ENDPOINT` settings, which the spec checks against the setting catalog.
  ChatGPT and Claude plans are not sold in mainland China, so only
  `/zh/pricing` mentions plan sign-in. BytePlus stays 国际版 until it has a
  mainland host.
- Japanese and Korean pages follow the English provider lines, including
  ChatGPT, Claude and Gemini plan sign-in, which is sold in both countries.
  The app UI in both languages is machine translated and partial, so say so
  where a page mentions the interface language.
- Links name English routes. The renderer sends a link to the translated page
  when there is one and marks the rest `hrefLang="en"` with the locale's
  `englishSuffix`.
- The header, footer, announcement bar and demo player read the locale from
  the path. Their strings are in `src/i18n/<locale>/chrome.ts`, and the
  catalog card words are in `LocalizedCatalog.tsx`. An English page shows a
  switch to each of its translations.
- An inline script in `app/layout.tsx` sets `<html lang>` from the path, and
  unlayered `:lang()` rules at the end of `globals.css` give CJK text system
  fonts, normal tracking and Japanese phrase wrapping in headings. Translated
  pages share `public/preview-<locale>.png` (from
  `scripts/generate-localized-share-images.mjs`) and the keywords in
  `src/i18n/keywords.ts`. `tests/e2e/cjk-pages.spec.ts` checks all three.
- Detail pages (`/<locale>/storyboards/<slug>`, `/<locale>/recipes/<slug>`,
  `/<locale>/ad-library/<slug>`, in Chinese, Japanese and Korean) render the English
  page's component with a translated entry. `src/i18n/details.ts` picks each
  entry's visible text, the translation in `src/i18n/<locale>/details/*.json`
  holds that shape per slug, and the page's fixed words are in
  `src/i18n/<locale>/detailLabels.ts`.
  `TRANSLATED_DETAIL_SECTIONS` lists the sections.
  `tests/e2e/localized-detail-pages.spec.ts` fails when an English entry gains,
  loses or renames a shot, beat, step or slug, so translate the change in the
  same PR. Recipe step diagrams and example briefs stay in the run's English.
- Blog posts translate as Markdown files in `content/blog/<locale>/<slug>.md`
  with the English post's body layout (the `## FAQ` and `## Read next`
  markers stay in English) and five front matter keys: `title`,
  `description`, `headline`, `excerpt` and `source`, the English post's
  `updated` (or `date`) the translation was made from. `npm run gen:blog`
  fails when the English post is updated after `source`, or when the
  translation's sections, links or FAQ count differ, so translate an English
  post edit in the same PR or delete the translation. `components/BlogPostView.tsx`
  renders both, and `i18n/blogLabels.ts` holds the fixed words.
  `tests/e2e/localized-blog.spec.ts` checks the served pages.

## Page and Film Dates

`src/data/contentDates.generated.ts` holds the commit day each capability page
and storyboard page last changed, and the day each published film was added.
It feeds the "Updated" line, `dateModified`, sitemap `lastmod`, and video
`uploadDate`. Run `npm run gen:content-dates` after changing a page listed in
`ROUTE_SOURCES` in `scripts/generate-content-dates.mjs`, with full git history
(`git fetch --unshallow`). CI runs `npm run gen:content-dates -- --check`,
which compares content hashes and needs no history.

## Product Commercial Direction

Build product commercials around a short sequence of consequential actions.
Each shot must change the scene or advance the subject. A polished still with
minor camera movement is not enough when the shot is meant to sell taste,
texture, use, or intent.

- Lock the product from its reference image. Describe its identity once, then
  direct the action without adding shape, lid, material, colour, or branding
  details that could cause the video model to redesign it.
- Write physical changes in observable terms. For a pour, state that the liquid
  level rises against the inner wall, the stream stops before overflow, and the
  final level remains visible. Do not rely on words such as `realistic` or
  `cinematic` to supply the physics.
- Give food and drink shots sensory evidence: fresh steam, surface movement,
  condensation, controlled highlights, close sound, and a clear serving action.
  Keep the product clean and plausible rather than exaggerating the effect.
- State screen direction and body orientation for entrances and exits. For a
  departure, identify where the camera is, which way the subject faces, what
  crosses the threshold first, and where the subject ends the shot. Check the
  last frame as well as the first.
- Keep an approved shot's source, in and out points, framing, speed, and order
  fixed while replacing other shots. Normal export encoding may change pixels,
  so describe the footage as preserved only when those editorial choices match.
- Direct one primary action per shot. Let it complete before the cut. Use the
  sequence to create appetite or desire: preparation, human response, then the
  product continuing into the subject's day.
- Treat image quality and shot effectiveness as separate reviews. Inspect the
  reference for detail and consistency, then inspect the video for believable
  motion, cause and effect, hand contact, gaze, and narrative direction.
- Plan sound per shot before assembly. Keep useful native sound, balance it
  across cuts, and add short fades at joins. Add music, narration, and titles
  only when the brief calls for them.

## Node Editor Demo

`/node-based-workflows` loads the app's real node editor in an iframe when the
reader opens it. The page is `web/node-editor-embed.html` and its code is in
`web/src/demo/nodeEditor/`. Run uses the app's own run path, and a fake
server in the page answers it: generation nodes return the sample stills and
clips in `public/node-editor-demo/`, picked by words in the prompt. No model
runs, and the page says so.

- Treat `public/embed/node-editor/` as generated output. After a change to the
  node editor or the demo, run `npm run build:packages` at the root, then
  `npm run build:node-editor-embed` in `web/`, and commit the result.
- The node types come from the node catalog through
  `npm run generate:node-editor-demo-metadata` in `web/`. A node type the demo
  adds also needs a case in `web/src/demo/nodeEditor/fakeRunPlan.ts`.
- The build writes only the chunks the demo loads. A lazy import the demo
  reaches must be added to `RUNTIME_LAZY_MODULES` in
  `web/vite.node-editor-embed.config.ts`.
- `tests/e2e/node-editor-demo.spec.ts` checks that nothing loads before the
  reader opens the editor and that Run shows the sample still and clip.

## Local Development and Verification

The development server and a production build both write `marketing/.next`.
Do not run them concurrently. Stop one before starting the other, or use an
isolated output directory, because mixed artifacts can produce missing-module
and corrupted-cache failures.

For recipe-only changes, run:

```bash
npm run gen:recipes -- --check
npm run typecheck
npm run lint
```

Also run the focused Playwright recipe smoke test when the production server is
available. Verify the live page at desktop width, click every step, and inspect
the actual rendered composition. A successful asset request does not prove the
image is visible or appropriately sized.

Run the repository-level checks required by the root
[AGENTS.md](../AGENTS.md#mandatory-post-change-verification) before delivery.
If an unrelated working-tree change expands `test:affected` to the full suite,
report that scope and rerun any isolated failure before attributing it to the
marketing change.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
