"use client";
import React from "react";
import Image from "next/image";
import { MessagesSquare, Star } from "lucide-react";
import { track } from "../lib/analytics";
import { formatStars, useGithubStars } from "../lib/useGithubStars";

export const GITHUB_URL = "https://github.com/nodetool-ai/nodetool";
export const DISCORD_URL = "https://discord.gg/WmQTWZRcYE";

/*
 * Quiet ways to follow the project: no popup, no banner. The star count comes
 * from the GitHub API through useGithubStars and stays hidden until it loads,
 * so the page never shows a made-up number.
 */

/** "Open source (AGPL-3.0)" as a GitHub link, with the live star count. */
export function HeroOpenSourceLink(): React.ReactElement {
  const stars = useGithubStars();
  return (
    <a
      href={GITHUB_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => track("Star GitHub", { placement: "hero" })}
      className="inline-flex items-center gap-1.5 rounded text-slate-300 underline decoration-slate-600 underline-offset-4 hover:text-white hover:decoration-slate-400 focus-ring"
    >
      Open source (AGPL-3.0)
      {stars !== null && (
        <span className="inline-flex items-center gap-0.5 no-underline">
          <Star className="h-3 w-3 fill-amber-300/80 text-amber-300/80" aria-hidden="true" />
          <span>{formatStars(stars)}</span>
          <span className="sr-only">stars on GitHub</span>
        </span>
      )}
    </a>
  );
}

const pill =
  "inline-flex items-center justify-center gap-2 rounded-full border border-slate-700 bg-slate-900/60 px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:border-slate-500 hover:bg-slate-800/70 hover:text-white focus-ring";

/** Star on GitHub and Join Discord, side by side, with email under them. */
export function CommunityRow(): React.ReactElement {
  const stars = useGithubStars();
  return (
    <div className="mt-10 border-t border-white/10 pt-8">
      <p className="text-sm leading-relaxed text-slate-400">
        NodeTool is open source and built in public. Star it to follow
        releases, or ask the team and other users on Discord.
      </p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
        <a
          href={GITHUB_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => track("Star GitHub", { placement: "closing" })}
          className={pill}
        >
          <Image
            src="/github-mark-white.svg"
            alt=""
            width={16}
            height={16}
            role="presentation"
          />
          Star on GitHub
          {stars !== null && (
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
              <Star className="h-3 w-3 fill-amber-300/80 text-amber-300/80" aria-hidden="true" />
              {formatStars(stars)}
              <span className="sr-only">stars</span>
            </span>
          )}
        </a>
        <a
          href={DISCORD_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => track("Join Discord", { placement: "closing" })}
          className={pill}
        >
          <MessagesSquare className="h-4 w-4 text-indigo-300" aria-hidden="true" />
          Join the Discord
        </a>
      </div>
      <p className="mt-4 text-sm text-slate-500">
        Or write to{" "}
        <a
          href="mailto:hello@nodetool.ai"
          className="text-slate-300 underline decoration-slate-600 underline-offset-4 hover:text-white focus-ring"
        >
          hello@nodetool.ai
        </a>
        .
      </p>
    </div>
  );
}
