"use client";
import React from "react";
import { motion } from "framer-motion";
import { AdLibraryFan, AdLibraryGrid } from "@/components/AdLibraryOverview";
import { Sparkles, Play, ArrowRight, Check, Download } from "lucide-react";
import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../components/SiteFooter";
import { SmartDownloadButton } from "../SmartDownloadButton";
import { adRecipes } from "../../data/adLibrary";
import PageUpdated from "@/components/PageUpdated";
import { AD_LIBRARY_INTRO, MARKETING_FAQ, MARKETING_LEAD, MORE_FOR_AD_TEAMS } from "@/data/marketingPage";
import FaqSection from "@/components/FaqSection";

/*
 * The ad library, on the page (site-editorial.spec.md § Page ownership). The
 * hero fans out three rendered ads and the section below plays every
 * template; storyboards, recipes, and other workflows sit behind links.
 */
export default function MarketingSegmentPage() {
  return (
    <main className="relative min-h-screen overflow-hidden text-white bg-[#040408]">
      {/* Background */}
      <div className="fixed inset-0 -z-10 overflow-hidden">
        <motion.div
          className="absolute top-[24%] -left-40 h-[520px] w-[520px] rounded-full bg-amber-600/20 blur-[140px]"
          animate={{ opacity: [0.5, 0.8, 0.5] }}
          transition={{ duration: 8, repeat: Infinity, ease: "easeInOut" }}
        />
        <motion.div
          className="absolute top-[24%] -right-40 h-[480px] w-[480px] rounded-full bg-emerald-500/15 blur-[140px]"
          animate={{ opacity: [0.45, 0.75, 0.45] }}
          transition={{ duration: 9, repeat: Infinity, ease: "easeInOut", delay: 1 }}
        />
        <div
          aria-hidden
          className="absolute inset-0 opacity-[0.06]"
          style={{
            backgroundImage:
              "radial-gradient(circle at 1px 1px, rgba(255,255,255,0.6) 1px, transparent 0)",
            backgroundSize: "120px 120px",
          }}
        />
      </div>

      <SiteHeader />

      <div className="relative pt-28">
        {/* Hero: the copy beside the ad library's rendered ads */}
        <section className="relative pt-12 pb-24 lg:pt-16 lg:pb-32 overflow-hidden">
          <div className="mx-auto grid max-w-7xl items-center gap-x-14 gap-y-10 px-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:grid-rows-[auto_auto] lg:px-8">
            {/* On a phone the ads sit between the headline and the lead. */}
            <div className="text-center lg:col-start-1 lg:row-start-1 lg:self-end lg:text-left">
              <div className="relative inline-flex items-center gap-2.5 px-6 py-2.5 rounded-full border border-amber-500/30 bg-gradient-to-r from-amber-500/[0.08] via-emerald-500/[0.05] to-cyan-500/[0.08] mb-8 lg:mb-10 shadow-[0_0_40px_-10px_rgba(245,158,11,0.35)]">
                <Sparkles className="w-4 h-4 text-amber-400" />
                <span className="text-sm font-medium text-white tracking-wide">
                  Advertising and marketing
                </span>
              </div>

              <h1 className="text-5xl md:text-7xl font-bold tracking-tight leading-[1.05]">
                <span className="text-white">AI for</span>{" "}
                <span className="text-transparent bg-clip-text bg-gradient-to-r from-amber-400 via-emerald-300 to-cyan-400">
                  advertising.
                </span>
              </h1>
            </div>

            <figure className="m-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
              <a
                href="/ad-library"
                aria-label={`Open the ad library: ${adRecipes.length} video ad templates`}
                className="focus-ring block rounded-3xl"
              >
                <AdLibraryFan className="h-[340px] max-w-[320px] sm:h-[480px] sm:max-w-[450px]" />
              </a>
              <figcaption className="mt-4 text-center text-sm text-slate-400">
                Three of the {adRecipes.length} templates in the{" "}
                <a
                  href="/ad-library"
                  className="focus-ring rounded text-amber-300 underline decoration-amber-300/40 underline-offset-4 hover:decoration-amber-300"
                >
                  ad library
                </a>
                , each rendered from an editable NodeTool timeline.
              </figcaption>
            </figure>

            <div className="text-center lg:col-start-1 lg:row-start-2 lg:self-start lg:text-left">
              <p className="text-lg md:text-xl text-slate-400 mb-10 max-w-2xl mx-auto lg:mx-0 leading-relaxed">
                {MARKETING_LEAD}
              </p>

              {/* Two countable credibility chips beside the CTA
                  (NARRATIVE.md § Vertical pages). */}
              <div className="flex flex-wrap items-center justify-center lg:justify-start gap-3 mb-12 text-sm">
                <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-4 py-2 text-slate-300">
                  <Check className="h-4 w-4 text-emerald-400" />
                  {adRecipes.length} example ads you can open and edit
                </span>
                <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-4 py-2 text-slate-300">
                  <Check className="h-4 w-4 text-emerald-400" />
                  Flux, Veo, Kling, and Seedance on your keys
                </span>
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-center lg:justify-start gap-4">
                <SmartDownloadButton
                  icon={<Download className="w-5 h-5" />}
                  classNameOverride="group relative inline-flex items-center gap-2.5 px-9 py-4 rounded-full bg-amber-500 text-white font-semibold transition-all shadow-[0_10px_30px_-10px_rgba(245,158,11,0.6)] hover:bg-amber-400 hover:shadow-[0_14px_40px_-10px_rgba(245,158,11,0.75)]"
                />
                <a
                  href="#ad-library"
                  className="inline-flex items-center gap-2.5 px-9 py-4 rounded-full border border-white/15 bg-[#0a0a14]/70 backdrop-blur-xs text-white font-semibold hover:bg-white/5 hover:border-white/25 transition-all"
                >
                  <Play className="w-5 h-5" />
                  Browse the ad library
                </a>
              </div>
            </div>
          </div>
        </section>

        <section
          id="ad-library"
          aria-labelledby="ad-library-title"
          className="relative scroll-mt-28 border-t border-white/10 py-16 sm:py-24"
        >
          <div className="mx-auto max-w-7xl px-6 lg:px-8">
            <div className="mb-12 flex flex-col justify-between gap-6 md:flex-row md:items-end">
              <header className="max-w-3xl">
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-amber-300">
                  Ad library
                </p>
                <h2
                  id="ad-library-title"
                  className="mt-3 text-3xl md:text-5xl font-bold tracking-tight text-white"
                >
                  Pick a video ad template.
                </h2>
                <p className="mt-4 text-lg leading-relaxed text-slate-400">
                  {AD_LIBRARY_INTRO}
                </p>
              </header>
              <a
                href="/ad-library"
                className="inline-flex shrink-0 items-center gap-2 text-sm font-semibold text-amber-300 transition-colors hover:text-amber-200 focus-ring"
              >
                Go to the ad library page
                <ArrowRight className="h-4 w-4" />
              </a>
            </div>
            <AdLibraryGrid />
          </div>
        </section>

        <section aria-labelledby="more-title" className="relative py-16">
          <div className="mx-auto max-w-7xl px-6 lg:px-8">
            <h2
              id="more-title"
              className="text-2xl font-bold tracking-tight text-white md:text-3xl"
            >
              More for ad teams
            </h2>
            <ul className="mt-6 grid border-t border-white/10 md:grid-cols-2">
              {MORE_FOR_AD_TEAMS.map((item) => (
                <li key={item.href} className="border-b border-white/10 md:odd:pr-6 md:even:pl-6">
                  <a
                    href={item.href}
                    className="group flex items-start justify-between gap-4 py-5 focus-ring"
                  >
                    <span>
                      <span className="block font-semibold text-white group-hover:text-amber-200">
                        {item.title}
                      </span>
                      <span className="mt-1 block text-sm leading-relaxed text-slate-400">
                        {item.body}
                      </span>
                    </span>
                    <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-slate-500 group-hover:text-amber-200" />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <FaqSection
          items={MARKETING_FAQ}
          heading="AI ad creative: common questions"
          className="mx-auto max-w-3xl px-6 py-16"
        />

        <section className="py-24 relative">
          <div className="mx-auto max-w-3xl px-6 lg:px-8 text-center">
            <h2 className="text-3xl md:text-4xl font-bold text-white mb-6">
              Make your next ad from a template.
            </h2>
            <p className="text-lg text-slate-400 mb-10 max-w-2xl mx-auto">
              Download the free, open-source studio for macOS, Windows, and
              Linux, and open any ad template as a mini app.
            </p>
            <SmartDownloadButton
              icon={<Download className="w-5 h-5" />}
              classNameOverride="inline-flex items-center gap-2.5 px-9 py-4 rounded-full bg-amber-500 text-white font-semibold transition-all shadow-[0_10px_30px_-10px_rgba(245,158,11,0.6)] hover:bg-amber-400"
            />
          </div>
        </section>
      </div>

      <div className="mx-auto max-w-7xl px-6 pb-12 lg:px-8">
        <PageUpdated route="/marketing" className="text-sm text-slate-400" />
      </div>

      <SiteFooter />
    </main>
  );
}
