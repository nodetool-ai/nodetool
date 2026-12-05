import React from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Check, Minus, Download, ArrowRight } from "lucide-react";
import SiteHeader from "../../../components/SiteHeader";
import SiteFooter from "../../../components/SiteFooter";
import JsonLd from "../../../components/JsonLd";
import FaqSection from "../../../components/FaqSection";
import SearchStarter from "../../../components/SearchStarter";
import HeroDemoPlayer from "../../../components/HeroDemoPlayer";
import AlternativeMedia from "../../../components/AlternativeMedia";
import { alternativeVisuals } from "../../../data/alternativesVisuals";
import { breadcrumbSchema, itemListSchema } from "../../../lib/jsonld";
import { SmartDownloadButton } from "../../SmartDownloadButton";
import ByokCalculator from "../../../components/ByokCalculator";
import {
  competitors,
  getCompetitor,
  alternativesFor,
  shortAnswer,
  THEMES,
  type FeatureRow,
} from "../../../data/competitorEntries";
import { languageAlternates } from "@/i18n/routes";

export function generateStaticParams() {
  return competitors.map((c) => ({ slug: c.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const c = getCompetitor(slug);
  if (!c) return {};
  const title = c.seo?.title ?? `${c.name} Alternative for ${c.category} | NodeTool`;
  const description =
    c.seo?.description ??
    `${c.limitation} Compare NodeTool with other ${c.category.toLowerCase()} alternatives: open source, run with your own keys, one canvas for image, video, audio, and text.`;
  return {
    title,
    description,
    alternates: {
      canonical: `/alternatives/${c.slug}`,
      languages: languageAlternates(`/alternatives/${c.slug}`),
    },
    openGraph: {
      title,
      description,
      url: `https://nodetool.ai/alternatives/${c.slug}`,
      type: "website",
    },
  };
}

/** Facts the hero states for every comparison; each is backed by the feature tables. */
const HERO_CHIPS = ["Open source", "Local and hosted models", "Your own provider accounts"];

function Cell({ value }: { value: string | boolean }) {
  if (value === true)
    return <Check className="mx-auto h-5 w-5 text-emerald-400" aria-label="Yes" />;
  if (value === false)
    return <Minus className="mx-auto h-5 w-5 text-slate-600" aria-label="No" />;
  return <span className="text-sm text-slate-300">{value}</span>;
}

export default async function AlternativesPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const c = getCompetitor(slug);
  if (!c) notFound();

  const theme = THEMES[c.theme];
  const visuals = alternativeVisuals(c);
  const tools = alternativesFor(c.slug);
  const rows: FeatureRow[] = c.rows;
  const breadcrumb = breadcrumbSchema([
    { name: `${c.name} alternatives`, url: `/alternatives/${c.slug}` },
  ]);

  const itemList = itemListSchema(
    `${c.name} alternatives`,
    // Only this site's comparison pages get a URL. A project's own page is a
    // source for its facts, not the list item's address.
    tools.map((t) => ({
      name: t.name,
      ...(t.href && !t.external ? { url: t.href } : {}),
    }))
  );

  return (
    <main className="relative min-h-screen overflow-hidden text-white">
      <JsonLd data={breadcrumb} />
      <JsonLd data={itemList} />

      {/* Background glows */}
      <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div
          className={`absolute -top-40 left-1/3 h-[28rem] w-[28rem] rounded-full ${theme.glowA} blur-[120px]`}
        />
        <div
          className={`absolute top-1/2 -right-24 h-[24rem] w-[24rem] rounded-full ${theme.glowB} blur-[120px]`}
        />
      </div>

      <SiteHeader />

      <div className="relative isolate pt-28 sm:pt-36">
        {/* Hero: the competitor keyword stays in the H1, the promise leads,
            and a NodeTool reel carries the argument. */}
        <section aria-labelledby="alt-title" className="mx-auto max-w-6xl px-6">
          <div className="mx-auto max-w-3xl text-center">
            <h1 id="alt-title">
              <span
                className={`inline-flex items-center gap-2 rounded-full border ${theme.chip} px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em]`}
              >
                {c.name} alternative
              </span>
              <span className="sr-only">: </span>
              <span className="mt-6 block text-4xl font-semibold tracking-tight text-white md:text-6xl">
                {visuals.headline}
              </span>
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-lg leading-relaxed text-slate-300">
              {visuals.subline}
            </p>
            <ul className="mt-6 flex flex-wrap justify-center gap-2 text-sm text-slate-200">
              {(c.heroChips ?? HERO_CHIPS).map((chip) => (
                <li
                  key={chip}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900/60 px-3 py-1"
                >
                  <Check className="h-4 w-4 text-emerald-400" aria-hidden />
                  {chip}
                </li>
              ))}
            </ul>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <SmartDownloadButton
                placement="hero"
                {...(c.starter ? { source: c.starter.source, starter: c.starter.id } : {})}
                icon={<Download className="h-5 w-5" />}
                classNameOverride={`inline-flex items-center justify-center gap-2 rounded-xl ${theme.button} px-6 py-3.5 text-sm font-semibold text-white shadow-lg transition-all focus-ring`}
              />
              <a
                href="#glance-title"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 px-6 py-3.5 text-sm font-semibold text-slate-200 transition-colors hover:border-slate-500 focus-ring"
              >
                Compare with {c.name} <ArrowRight className="h-4 w-4" aria-hidden />
              </a>
              {c.listAnswer && (
                <a
                  href="#alt-list-title"
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-800 px-6 py-3.5 text-sm font-semibold text-slate-300 transition-colors hover:border-slate-600 hover:text-white focus-ring"
                >
                  See all alternatives <ArrowRight className="h-4 w-4" aria-hidden />
                </a>
              )}
            </div>
          </div>
          <div className="mx-auto mt-12 max-w-5xl rounded-2xl border border-slate-800/70 bg-slate-900/40 p-2 shadow-2xl ring-1 ring-white/5">
            <HeroDemoPlayer
              mediaBase={visuals.heroReel.base}
              alt={visuals.heroReel.alt}
              caption={visuals.heroReel.caption}
            />
          </div>
          {c.quickPicks && (
            <div className="mx-auto mt-12 max-w-3xl rounded-2xl border border-slate-800/70 bg-slate-950/50 p-6 text-left ring-1 ring-white/5">
              <h2 id="quick-picks-title" className="text-base font-semibold text-white">
                {c.name} alternatives by need
              </h2>
              <dl className="mt-3 divide-y divide-slate-800/70 text-sm">
                {c.quickPicks.map((pick) => (
                  <div key={pick.need} className="grid gap-1 py-2.5 sm:grid-cols-[14rem_1fr] sm:gap-4">
                    <dt className="font-medium text-slate-200">{pick.need}</dt>
                    <dd className="text-slate-300">{pick.tools}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </section>

        {/* Product evidence: three stages of one project, each in its editor. */}
        <section aria-labelledby="stages-title" className="mx-auto mt-20 max-w-6xl px-6">
          <h2
            id="stages-title"
            className="text-center text-2xl font-semibold tracking-tight text-white md:text-3xl"
          >
            {visuals.stagesHeading}
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-center leading-relaxed text-slate-400">
            {visuals.stagesIntro}
          </p>
          <ol className="mt-10 grid gap-6 md:grid-cols-3">
            {visuals.stages.map((stage) => (
              <li
                key={stage.label}
                className="flex flex-col overflow-hidden rounded-2xl border border-slate-800/70 bg-slate-900/50 ring-1 ring-white/5"
              >
                <div className="border-b border-slate-800/70 bg-slate-950">
                  <AlternativeMedia media={stage.media} />
                </div>
                <div className="p-6">
                  <p className="font-jetbrains text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
                    {stage.label}
                  </p>
                  <h3 className="mt-2 text-lg font-semibold text-white">{stage.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-300">{stage.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        {/* The one comparison table. The short answer leads so an answer
            engine can lift it. */}
        <section aria-labelledby="glance-title" className="mx-auto mt-20 max-w-5xl scroll-mt-28 px-6">
          <h2
            id="glance-title"
            className="mb-4 text-center text-2xl font-semibold tracking-tight text-white md:text-3xl"
          >
            NodeTool vs {c.name}
          </h2>
          <p className="mx-auto mb-8 max-w-3xl text-center text-lg leading-relaxed text-slate-300">
            {shortAnswer(c)}
          </p>
          <div className="overflow-x-auto rounded-2xl border border-slate-800/70 ring-1 ring-white/5">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="bg-slate-900/60 text-sm">
                  <th className="px-5 py-4 font-medium text-slate-400">Feature</th>
                  <th className="px-5 py-4 text-center font-semibold text-white">{c.name}</th>
                  <th className="px-5 py-4 text-center font-semibold text-emerald-300">NodeTool</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr
                    key={row.label}
                    className={i % 2 ? "bg-slate-950/40" : "bg-slate-900/20"}
                  >
                    <td className="px-5 py-4 text-sm font-medium text-slate-200">{row.label}</td>
                    <td className="px-5 py-4 text-center"><Cell value={row.competitor} /></td>
                    <td className="px-5 py-4 text-center"><Cell value={row.nodetool} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {c.sources && (
            <p className="mt-6 text-center text-sm leading-relaxed text-slate-400">
              Check current capabilities and plan terms: {c.sources.map((source, index) => (
                <React.Fragment key={source.href}>
                  {index > 0 ? " · " : ""}
                  <a href={source.href} className="text-blue-300 underline underline-offset-2 hover:text-blue-200 focus-ring">{source.title}</a>
                </React.Fragment>
              ))}
            </p>
          )}
        </section>

        {/* The credit-plan calculator names a product, so it lives on that
            product's comparison page and not on /pricing. */}
        {c.slug === "figma-weave" && <ByokCalculator compare />}

        {c.costComparison && (
          <section aria-labelledby="cost-title" className="mx-auto mt-20 max-w-5xl px-6">
            <h2
              id="cost-title"
              className="mb-2 text-center text-2xl font-semibold tracking-tight text-white md:text-3xl"
            >
              What it costs
            </h2>
            <p className="mx-auto mb-6 max-w-2xl text-center text-sm text-slate-400">
              Rates checked {c.costComparison.checkedDate}.
            </p>
            <div className="overflow-x-auto rounded-2xl border border-slate-800/70 ring-1 ring-white/5">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="bg-slate-900/60 text-sm">
                    <th className="px-5 py-4 font-medium text-slate-400">Output</th>
                    <th className="px-5 py-4 font-semibold text-white">{c.costComparison.competitorLabel}</th>
                    <th className="px-5 py-4 font-semibold text-emerald-300">{c.costComparison.byokLabel}</th>
                    <th className="px-5 py-4 font-semibold text-emerald-300">{c.costComparison.localLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {c.costComparison.rows.map((row, i) => (
                    <tr
                      key={row.output}
                      className={i % 2 ? "bg-slate-950/40" : "bg-slate-900/20"}
                    >
                      <td className="px-5 py-4 text-sm font-medium text-slate-200">{row.output}</td>
                      <td className="px-5 py-4 text-sm text-slate-300">{row.competitor}</td>
                      <td className="px-5 py-4 text-sm text-slate-300">{row.byok}</td>
                      <td className="px-5 py-4 text-sm text-slate-300">{row.local}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {c.costComparison.footnote && (
              <p className="mt-4 text-center text-sm leading-relaxed text-slate-400">
                {c.costComparison.footnote}
              </p>
            )}
          </section>
        )}

        {c.presetMap && c.presetMap.length > 0 && (
          <section aria-labelledby="preset-map-title" className="mx-auto mt-20 max-w-5xl px-6">
            <h2
              id="preset-map-title"
              className="mb-2 text-center text-2xl font-semibold tracking-tight text-white md:text-3xl"
            >
              {c.name} presets to NodeTool templates
            </h2>
            <p className="mx-auto mb-6 max-w-2xl text-center text-sm text-slate-400">
              Each preset maps to an open workflow template you can run as-is or edit on the canvas.
            </p>
            <div className="overflow-x-auto rounded-2xl border border-slate-800/70 ring-1 ring-white/5">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="bg-slate-900/60 text-sm">
                    <th className="px-5 py-4 font-medium text-slate-400">{c.name} studio / preset</th>
                    <th className="px-5 py-4 font-semibold text-emerald-300">NodeTool template</th>
                  </tr>
                </thead>
                <tbody>
                  {c.presetMap.map((item, i) => (
                    <tr
                      key={item.href}
                      className={i % 2 ? "bg-slate-950/40" : "bg-slate-900/20"}
                    >
                      <td className="px-5 py-4 text-sm font-medium text-slate-200">{item.preset}</td>
                      <td className="px-5 py-4 text-sm">
                        <a
                          href={item.href}
                          className="font-medium text-emerald-300 underline underline-offset-2 hover:text-emerald-200 focus-ring"
                        >
                          {item.template}
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {c.starter && (
          <div className="mt-10">
            <SearchStarter
              starter={c.starter.id}
              source={c.starter.source}
              heading={c.starter.heading}
            />
          </div>
        )}

        {/* When the other tool is the better choice. One paragraph: the
            table and the stages already state the difference. */}
        <section aria-labelledby="explainer-title" className="mx-auto mt-20 max-w-3xl px-6">
          <div className="rounded-2xl border border-slate-800/70 bg-slate-950/40 p-8 md:p-10">
            <h2
              id="explainer-title"
              className="text-2xl font-semibold tracking-tight text-white"
            >
              When {c.name} is the better choice
            </h2>
            <p className="mt-4 leading-relaxed text-slate-300">
              {c.explainerParagraph}
            </p>
            {c.slug === "comfyui" && (
              <p className="mt-4 text-sm text-slate-400">
                ComfyUI video support: <a className="text-blue-300 underline" href="https://docs.comfy.org/tutorials/video/wan/wan2_2">official Wan workflow guide</a>.
              </p>
            )}
            {c.slug === "lm-studio" && (
              <p className="mt-4 text-sm text-slate-400">
                LM Studio capabilities: <a className="text-blue-300 underline" href="https://lmstudio.ai/docs/app/basics/rag">document chat</a> and <a className="text-blue-300 underline" href="https://lmstudio.ai/docs/developer/core/mcp">MCP tools</a>.
              </p>
            )}
          </div>
        </section>

        {/* Tool list: other alternatives, after the product argument. */}
        <section
          aria-labelledby="alt-list-title"
          className="mx-auto mt-20 max-w-5xl px-6"
        >
          <h2
            id="alt-list-title"
            className="mb-6 text-2xl font-semibold tracking-tight text-white"
          >
            What are the best {c.name} alternatives?
          </h2>
          {c.listAnswer && (
            <p className="mb-6 max-w-3xl text-lg leading-relaxed text-slate-300">
              {c.listAnswer}
            </p>
          )}
          <ul className="grid gap-4 md:grid-cols-2">
            {tools.map((t) => (
              <li
                key={t.name}
                className={`rounded-2xl border p-5 ${
                  t.isNodetool
                    ? "border-emerald-500/30 bg-emerald-500/5 ring-1 ring-emerald-500/10 md:col-span-2"
                    : "border-slate-800/70 bg-slate-900/40"
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-base font-semibold text-white">
                    {t.name}
                    {t.isNodetool && (
                      <span className="ml-2 align-middle text-[11px] font-semibold uppercase tracking-[0.14em] text-emerald-300">
                        Recommended
                      </span>
                    )}
                  </h3>
                  {t.href && (
                    <a
                      href={t.href}
                      {...(t.external ? { rel: "noopener noreferrer" } : {})}
                      className="inline-flex shrink-0 items-center gap-1 text-sm text-slate-300 transition-colors hover:text-white focus-ring rounded"
                    >
                      {t.external ? "Project page" : "Compare"}{" "}
                      <ArrowRight className="h-4 w-4" aria-hidden />
                    </a>
                  )}
                </div>
                <p className="mt-2 text-sm leading-relaxed text-slate-300">
                  {t.note}
                </p>
                {t.facts && (
                  <p className="mt-2 text-xs leading-relaxed text-slate-400">
                    {t.facts}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {c.otherTools && (
            <p className="mt-4 text-sm leading-relaxed text-slate-400">
              Platforms and licenses checked {c.otherTools.checked} on each
              project&apos;s page.
            </p>
          )}
        </section>

        {/* Visible FAQ — and the FAQPage schema, built from these same rows. */}
        <FaqSection items={c.faq} />

        {/* Closing CTA */}
        <section className="mx-auto my-24 max-w-2xl px-6 text-center">
          <h2 className="text-3xl font-semibold tracking-tight text-white md:text-4xl">
            {c.ctaHeading}
          </h2>
          <p className="mt-4 text-lg text-slate-300">{c.ctaParagraph}</p>
          <div className="mt-8 flex justify-center">
            <SmartDownloadButton
              placement="closing"
              {...(c.starter ? { source: c.starter.source, starter: c.starter.id } : {})}
              icon={<Download className="h-5 w-5" />}
              classNameOverride={`inline-flex items-center justify-center gap-2 rounded-xl ${theme.button} px-6 py-3.5 text-sm font-semibold text-white shadow-lg transition-all focus-ring`}
            />
          </div>
        </section>
      </div>

      <SiteFooter />
    </main>
  );
}
