/** Load the selected effect panel inside a track's FX rack. */

import type * as React from "react";
import { Suspense } from "react";

import type { FableEffectKind } from "@nodetool-ai/timeline";

import { LoadingSpinner } from "@nodetool-ai/ui";
import { fxView } from "../devices/fxViews.js";

export function FableFxInline({
  trackId,
  effectId,
  kind
}: {
  trackId: string | null;
  effectId: string;
  kind: FableEffectKind;
}): React.ReactElement | null {
  const View = fxView(`fable:${kind}`);
  if (!View) return null;
  return (
    <Suspense fallback={<LoadingSpinner size="small" />}>
      <View trackId={trackId} effectId={effectId} />
    </Suspense>
  );
}
