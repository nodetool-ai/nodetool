import type { ModuleConfig } from "../types.js";

export const config: ModuleConfig = {
  configs: {
    "mureka/api/lyrics/extend": {
      className: "MurekaApiLyricsExtend",
      docstring:
        "Continues existing song lyrics, accepting section labels alongside the supplied text and returning extended lyrics.",
      tags: ["text-to-text", "mureka", "music", "lyrics", "textcontinuation"]
    },

    "mureka/api/generate/lyrics": {
      className: "MurekaLyrics",
      docstring: "Mureka writes song lyrics from a prompt.",
      tags: ["text", "text-to-text", "lyrics", "music", "mureka"]
    }
  }
};
