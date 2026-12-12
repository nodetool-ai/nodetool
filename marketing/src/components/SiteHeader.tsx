"use client";
import React from "react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { Bars3Icon, ChevronDownIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { track } from "../lib/analytics";
import { useGithubStars, formatStars } from "../lib/useGithubStars";
import { DISCORD_URL, X_URL } from "../lib/community";
import DiscordMark from "./DiscordMark";
import XMark from "./XMark";
import { EDITIONS } from "../data/editions";
import AnnouncementBar from "./AnnouncementBar";
import {
  englishRoute,
  LOCALES,
  SWITCH_LABELS,
  localeOfPath,
  localizedPath,
  type Locale,
} from "../i18n/routes";
import { ZH_HEADER, ZH_NAV_GROUPS, ZH_NAV_LABELS } from "../i18n/zh/chrome";
import { JA_HEADER, JA_NAV_GROUPS, JA_NAV_LABELS } from "../i18n/ja/chrome";
import { KO_HEADER, KO_NAV_GROUPS, KO_NAV_LABELS } from "../i18n/ko/chrome";

/**
 * Single shared site header used by every route (P3). Replaces the per-page
 * nav blocks that had drifted apart. Active state derives from the current
 * pathname, so cross-linking between personas is consistent everywhere.
 */

/** `featured` links open the mobile menu, above the groups. */
type NavLink = { name: string; href: string; external?: boolean; featured?: boolean };
type NavGroup = { name: string; links: NavLink[] };
type NavEntry = NavLink | NavGroup;

const DOCS_URL = "https://docs.nodetool.ai";

/**
 * Landing pages belong in a group here, not only in the footer: a page that is
 * linked from every route's header gets found by readers and crawlers alike.
 */
const NAV: NavEntry[] = [
  {
    name: "Product",
    links: [
      { name: "Studio", href: "/studio" },
      { name: EDITIONS.cloud.navLabel, href: "/cloud" },
      { name: "Agents", href: "/agents" },
      { name: "Node-based workflows", href: "/node-based-workflows" },
      { name: "AI video editor", href: "/ai-video-editor" },
      { name: "3D blockout", href: "/3d-blockout" },
      { name: "AI image editor", href: "/ai-image-editor" },
      { name: "Storyboards", href: "/storyboards" },
      { name: "MCP server", href: "/mcp" },
      { name: "Supported models", href: "/models" },
      { name: "Download", href: "/download" },
    ],
  },
  {
    name: "Solutions",
    links: [
      { name: "Developers", href: "/developers" },
      { name: "Marketing", href: "/marketing" },
      { name: "Game development", href: "/gamedev" },
      { name: "Local-first", href: "/solutions/local-first" },
      { name: "Researchers", href: "/solutions/researchers" },
      { name: "Indian languages", href: "/indian-languages" },
      { name: "All solutions", href: "/solutions" },
    ],
  },
  {
    name: "Resources",
    links: [
      { name: "Templates", href: "/templates" },
      { name: "Recipes", href: "/recipes" },
      { name: "Presets", href: "/presets" },
      { name: "Ad library", href: "/ad-library" },
      { name: "Compare alternatives", href: "/alternatives" },
      { name: "FAQ", href: "/faq" },
    ],
  },
  // The two editors that run in the browser, one click from every page.
  { name: "Live demo", href: "/demo", featured: true },
  { name: "Pricing", href: "/pricing" },
  { name: "Blog", href: "/blog" },
  { name: "Docs", href: DOCS_URL, external: true },
];

const isGroup = (entry: NavEntry): entry is NavGroup => "links" in entry;

const ENGLISH_HEADER = {
  skip: "Skip to content",
  star: "Star on GitHub",
  starLabel: "Star NodeTool on GitHub",
  discord: "Join the Discord",
  discordLabel: "Join the NodeTool Discord",
  x: "Follow @mgeorgi on X",
  xLabel: "Follow @mgeorgi on X",
  openMenu: "Open menu",
  closeMenu: "Close menu",
  menu: "Site menu",
  home: "NodeTool home",
};

const HEADER_COPY: Record<Locale, typeof ENGLISH_HEADER> = { zh: ZH_HEADER, ja: JA_HEADER, ko: KO_HEADER };
const NAV_GROUPS: Record<Locale, Record<string, string>> = { zh: ZH_NAV_GROUPS, ja: JA_NAV_GROUPS, ko: KO_NAV_GROUPS };
const NAV_LABELS: Record<Locale, Record<string, string>> = { zh: ZH_NAV_LABELS, ja: JA_NAV_LABELS, ko: KO_NAV_LABELS };

/**
 * The nav in a page's language: translated labels, and links to the
 * translated page where one exists. Other links stay on the English page.
 */
function localizeNav(locale: Locale): NavEntry[] {
  const link = (entry: NavLink): NavLink => ({
    ...entry,
    name: NAV_LABELS[locale][entry.href] ?? entry.name,
    href: entry.external ? entry.href : (localizedPath(locale, entry.href) ?? entry.href),
  });
  return NAV.map((entry) =>
    isGroup(entry)
      ? { name: NAV_GROUPS[locale][entry.name] ?? entry.name, links: entry.links.map(link) }
      : link(entry)
  );
}

type LanguageSwitch = { href: string; label: string; lang: string };

/**
 * A translated page links its English page, and an English page links each
 * of its translations. Pages with neither show no switch.
 */
function languageSwitch(pathname: string | null): LanguageSwitch[] {
  if (!pathname) return [];
  if (localeOfPath(pathname)) {
    return [{ href: englishRoute(pathname), label: "English", lang: "en" }];
  }
  return (Object.keys(LOCALES) as Locale[]).flatMap((locale) => {
    const href = localizedPath(locale, pathname);
    return href ? [{ href, label: SWITCH_LABELS[locale], lang: LOCALES[locale].hreflang }] : [];
  });
}

/** A section is current on its own page and on every page under it. */
const isCurrentSection = (pathname: string | null, link: NavLink): boolean =>
  !link.external &&
  pathname !== null &&
  (pathname === link.href || pathname.startsWith(`${link.href}/`));

const externalProps = (link: NavLink) =>
  link.external ? { target: "_blank", rel: "noopener noreferrer" } : {};

const trackDocs = (link: NavLink) =>
  link.href === DOCS_URL ? () => track("Open Docs") : undefined;

/**
 * Desktop disclosure menu. Hover opens it for a mouse, Enter or Space toggles
 * it for a keyboard, and Escape, moving focus out, or leaving with the pointer
 * closes it.
 */
function NavDropdown({
  group,
  pathname,
}: {
  group: NavGroup;
  pathname: string | null;
}) {
  const [open, setOpen] = React.useState(false);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const panelId = React.useId();
  const current = group.links.some((link) => isCurrentSection(pathname, link));

  return (
    <li
      className="relative list-none"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          setOpen(false);
          buttonRef.current?.focus();
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        // A pointer click after hover would otherwise close the menu it opened.
        onClick={(event) =>
          setOpen((wasOpen) => (event.detail === 0 ? !wasOpen : true))
        }
        className={`inline-flex items-center gap-1 whitespace-nowrap px-3 py-1.5 text-sm font-medium rounded-full lift focus-ring ${
          current
            ? "bg-blue-600/25 text-blue-200 border border-blue-500/40"
            : "text-slate-300 hover:text-blue-200 hover:bg-slate-800/60"
        }`}
      >
        {group.name}
        <ChevronDownIcon
          className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
      <div
        id={panelId}
        className={`absolute left-1/2 top-full -translate-x-1/2 pt-2 ${open ? "block" : "hidden"}`}
      >
        <ul className="min-w-[15rem] rounded-2xl border border-slate-800 bg-slate-950/95 p-2 shadow-xl shadow-black/40 backdrop-blur">
          {group.links.map((link) => {
            const here = pathname === link.href;
            return (
              <li key={link.href} className="list-none">
                <a
                  href={link.href}
                  {...externalProps(link)}
                  onClick={() => setOpen(false)}
                  className={`block whitespace-nowrap rounded-xl px-3 py-2 text-sm focus-ring ${
                    here
                      ? "bg-blue-600/20 text-blue-200"
                      : "text-slate-300 hover:bg-slate-800/70 hover:text-white"
                  }`}
                  aria-current={here ? "page" : undefined}
                >
                  {link.name}
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </li>
  );
}

const GITHUB_URL = "https://github.com/nodetool-ai/nodetool";

function Wordmark({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      className="group flex items-center gap-2 rounded focus-ring"
      aria-label={label}
    >
      <Image
        src="/logo_small.webp"
        alt=""
        width={48}
        height={48}
        priority
        sizes="48px"
        className="h-8 w-8 sm:h-10 sm:w-10 brightness-0 invert transition-all duration-300 group-hover:brightness-100 group-hover:invert-0"
      />
      {/* Solid near-white wordmark — the legacy amber/orange gradient is retired (P5). */}
      <span className="text-base sm:text-xl font-bold tracking-widest text-white">
        nodetool
      </span>
    </a>
  );
}

/**
 * The menu runs on a `data-nav-open` attribute rather than React state, driven
 * by this script, which the browser executes as it parses the header — seconds
 * before React hydrates. The landing page is one big `"use client"` tree, so
 * hydration lands ~2.7s in on a 6x-throttled phone while the hamburger has been
 * on screen since ~0.3s; every tap in that window used to be swallowed.
 * Visibility is CSS (`html[data-nav-open]`, see globals.css), so nothing here
 * waits on a bundle.
 *
 * The listener is delegated on `document`, which outlives a soft navigation —
 * a `next/link` route change re-renders the header but does not re-run an
 * inline script.
 *
 * Opening pins the page rather than only setting `overflow: hidden`, which iOS
 * Safari ignores — without the pin a flick inside the panel scrolls the
 * document behind it.
 */
const NAV_MENU_SCRIPT = `(function(){
if(window.__ntNavMenu)return;
var html=document.documentElement,saved=null,opener=null;
function focusable(){var p=document.querySelector(".mobile-menu-panel");if(!p)return[];return Array.prototype.filter.call(p.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"])'),function(el){return el.offsetParent!==null;});}
function expanded(v){var b=document.querySelector('[data-nav="open"]');if(b)b.setAttribute("aria-expanded",v?"true":"false");}
function open(trigger){
  if(html.hasAttribute("data-nav-open"))return;
  var b=document.body,y=window.scrollY;
  opener=trigger&&trigger.focus?trigger:document.activeElement;
  saved={y:y,position:b.style.position,top:b.style.top,left:b.style.left,right:b.style.right,overflow:b.style.overflow};
  b.style.position="fixed";b.style.top=-y+"px";b.style.left="0";b.style.right="0";b.style.overflow="hidden";
  html.setAttribute("data-nav-open","");expanded(true);
  var first=document.querySelector('[data-nav-initial-focus]');if(first&&first.focus)first.focus();
}
function close(){
  if(!html.hasAttribute("data-nav-open"))return;
  html.removeAttribute("data-nav-open");expanded(false);
  if(!saved)return;
  var b=document.body,s=saved;saved=null;
  b.style.position=s.position;b.style.top=s.top;b.style.left=s.left;b.style.right=s.right;b.style.overflow=s.overflow;
  var behavior=html.style.scrollBehavior;html.style.scrollBehavior="auto";window.scrollTo(0,s.y);html.style.scrollBehavior=behavior;
  if(opener&&opener.focus&&document.contains(opener))opener.focus();opener=null;
}
document.addEventListener("click",function(e){
  var t=e.target;
  if(!t||typeof t.closest!=="function")return;
  var hit=t.closest("[data-nav]");
  if(!hit)return;
  if(hit.getAttribute("data-nav")==="open"){open(hit);}else{close();}
});
document.addEventListener("keydown",function(e){
  if(!html.hasAttribute("data-nav-open"))return;
  if(e.key==="Escape"){e.preventDefault();close();return;}
  if(e.key!=="Tab")return;
  var items=focusable();if(!items.length)return;
  var first=items[0],last=items[items.length-1];
  if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
  else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
});
var wide=window.matchMedia("(min-width: 1280px)");
(wide.addEventListener?wide.addEventListener.bind(wide,"change"):wide.addListener.bind(wide))(function(e){if(e.matches)close();});
window.__ntNavMenu={open:open,close:close};
})();`;

function MobileNavLink({
  link,
  pathname,
}: {
  link: NavLink;
  pathname: string | null;
}) {
  const here = pathname === link.href;
  return (
    <a
      href={link.href}
      {...externalProps(link)}
      onClick={trackDocs(link)}
      className={`block rounded-lg px-3 py-3 text-base font-medium transition-colors focus-ring ${
        isCurrentSection(pathname, link)
          ? "bg-blue-600/20 text-blue-200"
          : "text-slate-200 hover:bg-slate-800/60 hover:text-white"
      }`}
      data-nav="close"
      aria-current={here ? "page" : undefined}
    >
      {link.name}
    </a>
  );
}

export default function SiteHeader() {
  const pathname = usePathname();
  const stars = useGithubStars();
  const locale = localeOfPath(pathname);
  const nav = locale ? localizeNav(locale) : NAV;
  const copy = locale ? HEADER_COPY[locale] : ENGLISH_HEADER;
  const homeHref = locale ? `/${locale}` : "/";
  const switchTo = languageSwitch(pathname);

  return (
    <header>
      <a
        href="#content"
        className="sr-only fixed left-4 top-4 z-[100] rounded-lg bg-blue-600 px-4 py-3 text-sm font-semibold text-white focus:not-sr-only focus-ring"
      >
        {copy.skip}
      </a>
      <script dangerouslySetInnerHTML={{ __html: NAV_MENU_SCRIPT }} />
      <AnnouncementBar />
      <nav
        className="fixed top-[var(--announce-h)] left-0 right-0 z-50 border-b border-slate-800/60 bg-glass supports-[backdrop-filter]:bg-glass shadow-[0_1px_0_0_rgba(59,130,246,0.08)]"
        aria-label="Primary"
      >
        <div className="mx-auto max-w-7xl px-6 lg:px-8 py-2 sm:py-3">
          <div className="flex items-center justify-between gap-4 w-full min-h-[44px] sm:min-h-[56px]">
            <div className="shrink-0 flex items-center h-9 sm:h-10">
              <Wordmark href={homeHref} label={copy.home} />
            </div>

            <ul className="hidden xl:flex items-center gap-1 rounded-full bg-slate-900/40 ring-1 ring-white/5 px-2 py-1 border border-slate-800/50">
              {nav.map((entry) => {
                if (isGroup(entry)) {
                  return (
                    <NavDropdown
                      key={entry.name}
                      group={entry}
                      pathname={pathname}
                    />
                  );
                }
                const active = isCurrentSection(pathname, entry);
                return (
                  <li key={entry.name} className="list-none">
                    <a
                      href={entry.href}
                      {...externalProps(entry)}
                      onClick={trackDocs(entry)}
                      className={`whitespace-nowrap px-3 py-1.5 text-sm font-medium rounded-full lift focus-ring ${
                        active
                          ? "bg-blue-600/25 text-blue-200 border border-blue-500/40"
                          : "text-slate-300 hover:text-blue-200 hover:bg-slate-800/60"
                      }`}
                      aria-current={pathname === entry.href ? "page" : undefined}
                    >
                      {entry.name}
                    </a>
                  </li>
                );
              })}
            </ul>

            <div className="shrink-0 flex items-center gap-2 h-full">
              <button
                type="button"
                className="xl:hidden rounded-md p-1.5 text-slate-300 hover:bg-slate-800/60 transition-colors focus-ring"
                data-nav="open"
                aria-controls="mobile-site-menu"
                aria-expanded={false}
                aria-label={copy.openMenu}
              >
                <Bars3Icon className="h-5 w-5" aria-hidden="true" />
              </button>
              {switchTo.length > 0 && (
                <div className="inline-flex items-center rounded-xl border border-slate-700 bg-slate-900/70 px-1">
                  {switchTo.map((option) => (
                    <a
                      key={option.lang}
                      href={option.href}
                      hrefLang={option.lang}
                      lang={option.lang}
                      className="rounded-lg px-2 py-2 text-sm font-semibold text-slate-100 transition-colors hover:bg-slate-800/70 focus-ring"
                    >
                      {option.label}
                    </a>
                  ))}
                </div>
              )}
              <a
                href={X_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => track("Follow on X", { placement: "header" })}
                className="hidden md:inline-flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900/70 p-2 text-slate-100 transition-all hover:border-slate-500 hover:bg-slate-800/70 focus-ring"
                aria-label={copy.xLabel}
                title={copy.xLabel}
              >
                <XMark className="h-5 w-5" />
              </a>
              <a
                href={DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => track("Join Discord", { placement: "header" })}
                className="hidden md:inline-flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900/70 p-2 text-slate-100 transition-all hover:border-slate-500 hover:bg-slate-800/70 focus-ring"
                aria-label={copy.discordLabel}
                title={copy.discordLabel}
              >
                <DiscordMark className="h-5 w-5" />
              </a>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => track("Star GitHub")}
                className="hidden sm:inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/70 px-3.5 py-2 text-sm font-semibold text-slate-100 transition-all hover:border-slate-500 hover:bg-slate-800/70 focus-ring"
                aria-label={copy.starLabel}
              >
                <Image
                  src="/github-mark-white.svg"
                  alt=""
                  width={18}
                  height={18}
                  role="presentation"
                />
                <span>{copy.star}</span>
                {stars !== null && (
                  <span className="ml-1 rounded-md bg-slate-800 px-1.5 py-0.5 text-xs font-medium text-slate-300">
                    {formatStars(stars)}
                  </span>
                )}
              </a>
            </div>
          </div>
        </div>
      </nav>

      <div
        id="mobile-site-menu"
        className="site-nav-overlay fixed inset-0 z-[70]"
        role="dialog"
        aria-modal="true"
        aria-label={copy.menu}
      >
        <button
          type="button"
          className="absolute inset-0 bg-slate-950/90"
          data-nav="close"
          aria-label={copy.closeMenu}
        />
        <div className="mobile-menu-panel absolute inset-y-0 right-0 w-full overflow-y-auto bg-gradient-to-b from-slate-900 to-slate-950 px-6 py-6 sm:max-w-sm border-l border-slate-800/60">
          <div className="flex items-center justify-between">
            <Wordmark href={homeHref} label={copy.home} />
            <button
              type="button"
              className="rounded-md p-2 text-slate-300 hover:bg-slate-800/60 transition-colors focus-ring"
              data-nav="close"
              data-nav-initial-focus
              aria-label={copy.closeMenu}
            >
              <XMarkIcon className="h-6 w-6" aria-hidden="true" />
            </button>
          </div>
          <div className="mt-6 space-y-2">
            {nav
              .filter((entry): entry is NavLink => !isGroup(entry) && entry.featured === true)
              .map((link) => (
                <MobileNavLink key={link.href} link={link} pathname={pathname} />
              ))}
            {nav.filter((entry) => isGroup(entry) || !entry.featured).map((entry) =>
              isGroup(entry) ? (
                <section
                  key={entry.name}
                  aria-labelledby={`mobile-nav-${entry.name}`}
                  className="pb-2"
                >
                  <h2
                    id={`mobile-nav-${entry.name}`}
                    className="px-3 pt-3 pb-1 text-xs font-semibold uppercase tracking-[0.18em] text-slate-400"
                  >
                    {entry.name}
                  </h2>
                  {entry.links.map((link) => (
                    <MobileNavLink key={link.href} link={link} pathname={pathname} />
                  ))}
                </section>
              ) : (
                <MobileNavLink key={entry.name} link={entry} pathname={pathname} />
              )
            )}
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              data-nav="close"
              onClick={() => track("Star GitHub")}
              className="block px-3 py-3 text-base font-medium text-slate-200 hover:bg-slate-800/60 hover:text-white rounded-lg transition-colors focus-ring"
            >
              {copy.star}
            </a>
            <a
              href={DISCORD_URL}
              target="_blank"
              rel="noopener noreferrer"
              data-nav="close"
              onClick={() => track("Join Discord", { placement: "mobile-menu" })}
              className="block px-3 py-3 text-base font-medium text-slate-200 hover:bg-slate-800/60 hover:text-white rounded-lg transition-colors focus-ring"
            >
              {copy.discord}
            </a>
            <a
              href={X_URL}
              target="_blank"
              rel="noopener noreferrer"
              data-nav="close"
              onClick={() => track("Follow on X", { placement: "mobile-menu" })}
              className="block px-3 py-3 text-base font-medium text-slate-200 hover:bg-slate-800/60 hover:text-white rounded-lg transition-colors focus-ring"
            >
              {copy.x}
            </a>
          </div>
        </div>
      </div>
    </header>
  );
}
