"use client";
import React from "react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { track } from "../lib/analytics";
import { DISCORD_URL, X_URL } from "../lib/community";
import { footerCompareLinks } from "../data/competitorEntries";
import { EDITIONS } from "../data/editions";
import { LANGUAGE_PAGES } from "../data/languagePages";
import { localeOfPath, localizedPath, type Locale } from "../i18n/routes";
import { ZH_FOOTER, ZH_NAV_GROUPS, ZH_NAV_LABELS } from "../i18n/zh/chrome";
import { JA_FOOTER, JA_NAV_GROUPS, JA_NAV_LABELS } from "../i18n/ja/chrome";
import { KO_FOOTER, KO_NAV_GROUPS, KO_NAV_LABELS } from "../i18n/ko/chrome";

/**
 * Single shared site footer used by every route (P3/C4). Gives consistent
 * cross-linking between editions, personas, resources, and legal pages.
 */

const GITHUB_URL = "https://github.com/nodetool-ai/nodetool";

type Col = { title: string; links: { name: string; href: string; external?: boolean; onClick?: () => void }[] };

const COLUMNS: Col[] = [
  {
    title: "Product",
    links: [
      { name: "Download", href: "/download" },
      { name: "Live demo", href: "/demo" },
      { name: "Studio", href: "/studio" },
      { name: EDITIONS.cloud.navLabel, href: "/cloud" },
      { name: "Node-based AI", href: "/node-based-ai" },
      { name: "Node-based workflows", href: "/node-based-workflows" },
      { name: "Templates", href: "/templates" },
      { name: "Recipes", href: "/recipes" },
      { name: "Storyboards", href: "/storyboards" },
      { name: "Presets", href: "/presets" },
      { name: "AI image editor", href: "/ai-image-editor" },
      { name: "AI video editor", href: "/ai-video-editor" },
      { name: "3D blockout", href: "/3d-blockout" },
      { name: "MCP server", href: "/mcp" },
      { name: "Tasks", href: "/tasks" },
      { name: "Pricing", href: "/pricing" },
    ],
  },
  {
    title: "Solutions",
    links: [
      { name: "Agents", href: "/agents" },
      { name: "Developers", href: "/developers" },
      { name: "Marketing", href: "/marketing" },
      { name: "Game development", href: "/gamedev" },
      { name: "AI game engines compared", href: "/gamedev/ai-game-engines" },
      { name: "Local-first", href: "/solutions/local-first" },
      { name: "Researchers", href: "/solutions/researchers" },
      { name: "Indian languages", href: "/indian-languages" },
      { name: "All solutions", href: "/solutions" },
    ],
  },
  {
    title: "Compare",
    links: [...footerCompareLinks, { name: "All comparisons", href: "/alternatives" }],
  },
  {
    title: "Resources",
    links: [
      { name: "Blog", href: "/blog" },
      { name: "Docs", href: "https://docs.nodetool.ai", external: true, onClick: () => track("Open Docs") },
      { name: "Supported models", href: "/models" },
      { name: "Providers", href: "/providers" },
      { name: "Ad library", href: "/ad-library" },
      { name: "Showcase", href: "/showcase" },
      { name: "Workflow ideas", href: "/ideas" },
      { name: "FAQ", href: "/faq" },
      { name: "@nodetool-ai/browser", href: "/libraries/browser" },
      { name: "Sandbox compiler", href: "/libraries/sandbox-compiler" },
      { name: "GitHub", href: GITHUB_URL, external: true, onClick: () => track("Star GitHub") },
      { name: "Discord", href: DISCORD_URL, external: true, onClick: () => track("Join Discord") },
      { name: "X (@mgeorgi)", href: X_URL, external: true, onClick: () => track("Follow on X") },
    ],
  },
  {
    title: "Legal",
    links: [
      { name: "Imprint", href: "/imprint" },
      { name: "Privacy", href: "/privacy" },
      { name: "Terms", href: "/terms" },
    ],
  },
];

const ENGLISH_FOOTER = {
  blurb:
    "Free, open-source software built alongside working artists, designers, and video editors. Describe what you want to create, watch the agent build it, and save the project files.",
  builtInOpen: "Built in the open.",
  languages: "Languages",
};

const FOOTER_COPY: Record<Locale, typeof ENGLISH_FOOTER> = { zh: ZH_FOOTER, ja: JA_FOOTER, ko: KO_FOOTER };
const NAV_GROUPS: Record<Locale, Record<string, string>> = { zh: ZH_NAV_GROUPS, ja: JA_NAV_GROUPS, ko: KO_NAV_GROUPS };
const NAV_LABELS: Record<Locale, Record<string, string>> = { zh: ZH_NAV_LABELS, ja: JA_NAV_LABELS, ko: KO_NAV_LABELS };

/**
 * The columns in a page's language: translated labels, and links to the
 * translated page where one exists. Comparison names stay as they are.
 */
function localizeColumns(locale: Locale): Col[] {
  return COLUMNS.map((col) => ({
    title: NAV_GROUPS[locale][col.title] ?? col.title,
    links: col.links.map((link) => ({
      ...link,
      name: link.external ? link.name : (NAV_LABELS[locale][link.href] ?? link.name),
      href: link.external ? link.href : (localizedPath(locale, link.href) ?? link.href),
    })),
  }));
}

export default function SiteFooter() {
  const locale = localeOfPath(usePathname());
  const columns = locale ? localizeColumns(locale) : COLUMNS;
  const copy = locale ? FOOTER_COPY[locale] : ENGLISH_FOOTER;
  return (
    <footer className="relative border-t border-slate-800/50 bg-slate-950/80">
      <div className="pointer-events-none absolute inset-x-0 -top-px h-px bg-gradient-to-r from-transparent via-blue-800/40 to-transparent" />
      <div className="mx-auto max-w-7xl px-6 lg:px-8 py-12">
        <div className="grid grid-cols-2 gap-8 sm:grid-cols-3 lg:grid-cols-6">
          <div className="col-span-2 sm:col-span-3 lg:col-span-1">
            <a href={locale ? `/${locale}` : "/"} className="inline-flex items-center gap-2 focus-ring rounded" aria-label="NodeTool home">
              <Image
                src="/logo_small.webp"
                alt=""
                width={32}
                height={32}
                className="h-8 w-8 brightness-0 invert"
              />
              <span className="text-lg font-bold tracking-widest text-white">
                nodetool
              </span>
            </a>
            <p className="mt-3 max-w-xs text-sm text-slate-300">{copy.blurb}</p>
          </div>

          {columns.map((col) => (
            <div key={col.title}>
              <h2 className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-300">
                {col.title}
              </h2>
              <ul className="mt-3 space-y-2">
                {col.links.map((link) => (
                  <li key={link.name}>
                    <a
                      href={link.href}
                      {...(link.external
                        ? { target: "_blank", rel: "noopener noreferrer" }
                        : {})}
                      onClick={link.onClick}
                      className="text-sm text-slate-300 transition-colors hover:text-white focus-ring rounded"
                    >
                      {link.name}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="mt-10 flex flex-col items-center justify-between gap-3 border-t border-slate-800/50 pt-6 sm:flex-row">
          <p className="flex items-center gap-2 text-sm text-slate-300">
            <span className="text-rose-400" aria-hidden>
              ♥
            </span>
            {copy.builtInOpen}
          </p>
          <nav aria-label={copy.languages}>
            <ul className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-sm">
              {Object.values(LANGUAGE_PAGES).map((page) => (
                <li key={page.path}>
                  <a href={page.path} hrefLang={page.hreflang} lang={page.hreflang} className="rounded text-slate-300 hover:text-white focus-ring">
                    {page.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <p className="text-xs text-slate-300">AGPL-3.0 · NodeTool</p>
        </div>
      </div>
    </footer>
  );
}
