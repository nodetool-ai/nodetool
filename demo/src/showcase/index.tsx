import React from "react";
import { Composition, registerRoot } from "remotion";

import { NewDesignShowcase } from "./NewDesignShowcase";
import {
  SHOWCASE_FPS,
  SHOWCASE_HEIGHT,
  SHOWCASE_WIDTH,
  totalShowcaseFrames
} from "./catalog";

function ShowcaseRoot(): React.JSX.Element {
  return (
    <Composition
      id="NewDesignShowcase"
      component={NewDesignShowcase}
      durationInFrames={totalShowcaseFrames()}
      fps={SHOWCASE_FPS}
      width={SHOWCASE_WIDTH}
      height={SHOWCASE_HEIGHT}
    />
  );
}

registerRoot(ShowcaseRoot);
