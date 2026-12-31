declare const resolvedMediaUrlBrand: unique symbol;

/** A renderable URL minted after resolving any stored locator. */
export type ResolvedMediaUrl = string & {
  readonly [resolvedMediaUrlBrand]: true;
};

export function asResolvedMediaUrl(url: string | null | undefined): ResolvedMediaUrl | null {
  if (!url || !url.trim() || /^(asset|package|file):/i.test(url.trim())) {
    return null;
  }
  return isResolvedMediaUrl(url) ? url : null;
}

function isResolvedMediaUrl(url: string): url is ResolvedMediaUrl {
  const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(url.trim())?.[0];
  return !scheme || /^(https?:|blob:|data:|nodetool-cloud:)$/i.test(scheme);
}
