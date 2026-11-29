import type { Metadata } from "next";
import { ArrowUpRight, Download } from "lucide-react";
import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../components/SiteFooter";
import FaqSection from "../../components/FaqSection";
import JsonLd from "../../components/JsonLd";
import { SmartDownloadButton } from "../SmartDownloadButton";
import { breadcrumbSchema } from "@/lib/jsonld";

const TITLE = "3D Blockout for AI Video: Direct the Camera First | NodeTool";
const DESCRIPTION =
  "Stage a shot as a grey 3D set, film it with a free camera on the timeline, and send the render to a video model as the camera reference.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/3d-blockout" },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "https://nodetool.ai/3d-blockout",
    siteName: "NodeTool",
    type: "website",
    images: [{ url: "/blockout-chase-render-poster.webp", alt: "A white coupe on a wet street at night, a frame of the rendered car chase" }],
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: ["/blockout-chase-render-poster.webp"] },
};

const STEPS = [
  { title: "Build the set", body: "Boxes, planes and posed figures at real scale, in meters. A car is 4.5 m long and a door is 2 m tall." },
  { title: "Film it on the timeline", body: "A 3D clip carries a free camera: an eye, a target and a lens. Key it at any time, and put a cut between two keys one frame apart." },
  { title: "Apply camera moves", body: "Push in, orbit, crane, truck, dolly zoom and five more presets. Each move starts where the last one ended." },
  { title: "Check the frames", body: "Render clay, depth or normal frames at any timecode and fix the set or the camera before you pay for a clip." },
  { title: "Send the reference", body: "The rendered grey video goes to a model that takes reference video. The prompt describes the look, and the reference fixes the camera and the staging." },
];

const FRAMES = [
  { src: "/blockout-frame-wheel.webp", label: "2.9 s", caption: "Low tracking shot beside the rear wheel" },
  { src: "/blockout-frame-junction.webp", label: "10.2 s", caption: "The truck reaches the junction" },
  { src: "/blockout-frame-jump.webp", label: "21.9 s", caption: "The jump over the bus, from the ground" },
];

const MOVES = ["pan", "tilt", "orbit", "dutch", "pushIn", "truck", "crane", "pedestal", "dollyZoom", "zoom"];

const AGENT_TOOLS = [
  { name: "edit_model3d", body: "Adds boxes, figures, lights and cameras, and sets transforms and colors." },
  { name: "add_model3d_clip", body: "Places the 3D model on the timeline with a free camera." },
  { name: "apply_model3d_camera_move", body: "Applies one of the ten camera move presets over a time span." },
  { name: "preview_timeline_frame", body: "Renders clay, depth or normal frames, or a contact sheet, for review." },
  { name: "render_model3d_reference", body: "Stores the grey reference video on the clip and returns a one-sentence camera description." },
];

const LIMITS = [
  "Figures have five poses (stand, sit, walk, run, lie) and cannot move along a path. The cars in the chase move by a glTF animation that a script wrote into the model.",
  "The reference fixes layout and camera only. The video model invents every surface, so it can swap details: in the first render of the chase it drew the police car as a white sports car, and that shot was rendered again with a stricter prompt.",
  "The reference render is clay, depth or normal. A colored reference, like the one in the chase, is rendered outside the timeline export.",
  "The longest side of a reference is 1280 px.",
];

const FAQ = [
  {
    question: "Which video models follow the reference?",
    answer: "Any model that takes a reference video. The chase on this page used Dreamina Seedance 2.5. For a model that takes no reference video, the clip returns a one-sentence camera description to put in the prompt.",
  },
  {
    question: "Do I need to know 3D software?",
    answer: "No. The set is boxes, planes and posed figures, and the agent can build it from a description. The camera uses film terms: lens in millimeters and moves such as push in and orbit.",
  },
  {
    question: "Can a cut happen inside one 3D clip?",
    answer: "Yes. Put two camera keys one frame apart. The chase on this page is one 30-second clip with 18 cuts.",
  },
];

const sectionTitle = "max-w-sm text-3xl font-semibold tracking-tight md:text-4xl";
const bodyText = "leading-relaxed text-slate-300";

export default function BlockoutPage() {
  return (
    <>
      <SiteHeader />
      <main id="content" className="bg-slate-950 text-slate-100">
        <div className="mx-auto max-w-7xl px-6 pb-16 pt-36 lg:px-8">
          <section className="mb-16 grid items-end gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div>
              <p className="mb-5 text-base font-medium text-cyan-200">3D blockout</p>
              <h1 className="max-w-3xl text-5xl font-semibold leading-tight tracking-tight md:text-7xl">Direct the camera. Let the model paint the shot.</h1>
            </div>
            <div className="max-w-lg">
              <p className="text-lg leading-relaxed text-slate-300">A prompt cannot hold where every car is or how the camera moves. A grey 3D set can. Film it on the timeline, and a video model follows your camera, your cuts and your staging.</p>
              <div className="mt-7 flex flex-wrap items-center gap-5">
                <SmartDownloadButton icon={<Download className="h-4 w-4" aria-hidden="true" />} classNameOverride="focus-ring inline-flex items-center rounded-full bg-cyan-200 px-6 py-3 font-medium text-slate-950 hover:bg-cyan-100" />
                <a href="#chase" className="focus-ring rounded font-medium text-slate-100 hover:text-cyan-200">Watch the car chase</a>
              </div>
            </div>
          </section>

          <div className="overflow-hidden rounded-xl border border-slate-700 bg-slate-950">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/blockout-chase-render-poster.webp" alt="A white coupe throws sparks on a wet street at night" width={1280} height={720} loading="lazy" decoding="async" className="hidden h-auto w-full motion-reduce:block" />
            <video controls muted playsInline preload="none" poster="/blockout-chase-render-poster.webp" aria-label="The rendered 30-second car chase" className="block h-auto w-full motion-reduce:hidden">
              <source src="https://media.nodetool.ai/showcase/3d-blockout/blockout-chase-render.mp4" type="video/mp4" />
            </video>
          </div>

          <section id="chase" aria-labelledby="chase-title" className="mt-24 grid gap-10 border-t border-slate-700 pt-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <div>
              <h2 id="chase-title" className={sectionTitle}>The blockout and the render, frame for frame</h2>
              <p className={`mt-4 max-w-sm ${bodyText}`}>Top: the 30-second blockout, one 3D clip with 19 shots. Bottom: Dreamina Seedance 2.5, given the blockout as reference video and a prompt for the look. The render keeps the blockout&rsquo;s cuts and camera moves.</p>
            </div>
            <div className="min-w-0">
              <div className="overflow-hidden rounded-xl border border-slate-700">
                <video controls muted playsInline preload="none" poster="/blockout-chase-compare-poster.webp" width={960} height={1080} aria-label="The grey blockout above the rendered car chase" className="block h-auto w-full">
                  <source src="https://media.nodetool.ai/showcase/3d-blockout/blockout-chase-compare.webm" type='video/webm; codecs="vp9"' />
                  <source src="https://media.nodetool.ai/showcase/3d-blockout/blockout-chase-compare.mp4" type="video/mp4" />
                </video>
              </div>
              <ul className="mt-6 grid gap-4 sm:grid-cols-3">
                {FRAMES.map((frame) => (
                  <li key={frame.src}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={frame.src} alt={`${frame.caption}: blockout above, render below`} width={640} height={720} loading="lazy" decoding="async" className="h-auto w-full rounded-lg border border-slate-700" />
                    <p className="mt-2 text-sm text-slate-400"><span className="font-mono text-cyan-200">{frame.label}</span> {frame.caption}</p>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <section aria-labelledby="steps-title" className="mt-24 grid gap-10 border-t border-slate-700 pt-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <div>
              <h2 id="steps-title" className={sectionTitle}>From grey set to finished shot</h2>
              <p className={`mt-4 max-w-sm ${bodyText}`}>Each step is a document you can open and change. Move one camera key, and only that shot changes.</p>
            </div>
            <ol className="grid gap-x-10 gap-y-8 sm:grid-cols-2">
              {STEPS.map((step, index) => (
                <li key={step.title}>
                  <p className="font-mono text-sm text-cyan-200">{String(index + 1).padStart(2, "0")}</p>
                  <h3 className="mt-1 text-xl font-medium">{step.title}</h3>
                  <p className={`mt-2 ${bodyText}`}>{step.body}</p>
                </li>
              ))}
            </ol>
          </section>

          <section aria-labelledby="moves-title" className="mt-24 grid gap-10 border-t border-slate-700 pt-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <div>
              <h2 id="moves-title" className={sectionTitle}>Ten camera moves</h2>
              <p className={`mt-4 max-w-sm ${bodyText}`}>Each move takes an amount in its own unit, degrees or a fraction of the distance, and a start time, a length and an easing.</p>
            </div>
            <ul className="flex max-w-2xl flex-wrap content-start gap-3">
              {MOVES.map((move) => (
                <li key={move} className="rounded-full border border-slate-700 px-4 py-2 font-mono text-sm text-slate-200">{move}</li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="agent-title" className="mt-24 grid gap-10 border-t border-slate-700 pt-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <div>
              <h2 id="agent-title" className={sectionTitle}>The agent can block out the shot</h2>
              <p className={`mt-4 max-w-sm ${bodyText}`}>The built-in agent and external agents use the same tools, with no editor open. Connect yours with the <a href="/mcp" className="focus-ring rounded font-medium text-cyan-200 underline underline-offset-2 hover:text-cyan-100">NodeTool MCP server</a>.</p>
            </div>
            <dl className="min-w-0 max-w-2xl space-y-5 break-words">
              {AGENT_TOOLS.map((tool) => (
                <div key={tool.name}>
                  <dt className="font-mono text-sm text-cyan-200">{tool.name}</dt>
                  <dd className={`mt-1 ${bodyText}`}>{tool.body}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section aria-labelledby="limits-title" className="mt-24 grid gap-10 border-t border-slate-700 pt-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <h2 id="limits-title" className={sectionTitle}>What it does not do yet</h2>
            <ul className="max-w-2xl list-disc space-y-2 pl-5 text-slate-300">
              {LIMITS.map((limit) => <li key={limit}>{limit}</li>)}
            </ul>
          </section>

          <FaqSection items={FAQ} heading="Questions about 3D blockouts" className="mt-24 max-w-3xl" id="blockout-faq" />

          <nav aria-labelledby="blockout-links-title" className="mt-16 max-w-3xl">
            <h2 id="blockout-links-title" className="text-xl font-semibold">Read more</h2>
            <ul className="mt-4 grid gap-3 sm:grid-cols-2">
              <li><a href="/ai-video-editor" className="focus-ring inline-flex items-center gap-1 rounded text-cyan-200 hover:text-cyan-100">AI video editor<ArrowUpRight className="h-4 w-4" aria-hidden="true" /></a></li>
              <li><a href="/storyboards" className="focus-ring inline-flex items-center gap-1 rounded text-cyan-200 hover:text-cyan-100">Films made in NodeTool<ArrowUpRight className="h-4 w-4" aria-hidden="true" /></a></li>
            </ul>
          </nav>

          <div className="mt-16 flex flex-wrap items-center justify-between gap-6 border-t border-slate-700 pt-10">
            <p className="max-w-xl text-lg leading-relaxed text-slate-300">Studio is free and open source. Block out your next shot and send it to the video model you already use.</p>
            <SmartDownloadButton classNameOverride="focus-ring inline-flex items-center rounded-full bg-slate-100 px-6 py-3 font-medium text-slate-950 hover:bg-slate-200" />
          </div>
        </div>
        <JsonLd data={breadcrumbSchema([{ name: "3D blockout", url: "/3d-blockout" }])} />
      </main>
      <SiteFooter />
    </>
  );
}
