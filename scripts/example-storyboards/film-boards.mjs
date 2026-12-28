// Storyboards of films cut from more than one generation.
//
// A board in `seedance-boards.mjs` is one 15-second generation. A board here is
// an edit: its shots come from several clips rendered from reference images,
// and each still is a frame of the finished film. `durationSeconds` is the
// measured length of the shot in the cut, so it can be a fraction.
//
// The reference images are shown on the storyboard's page. See
// `marketing/src/data/storyboardReferences.ts`.

export const FILM_STORYBOARDS = [
  {
    slug: "mars-greenhouse",
    name: "Storm on Mars",
    description:
      "A dust storm tears open a woman's home on Mars, and she has seconds of air left to save herself.",
    tags: ["film", "science-fiction"],
    brief:
      "A woman lives alone in a small station on Mars. A dust storm hits and rips the wall of her room open. She has to reach her helmet and get out before the air is gone. Quiet at first, then violent, then silent.",
    style:
      "Live-action science-fiction feature film, 65mm look, spherical prime lenses, fine grain. Low light from a few real sources: cold daylight and one warm bulb before the storm, dirty brown storm light and one red lamp after it. Dust, scuffs and patches on every surface.",
    aspectRatio: "16:9",
    shots: [
      {
        slug: "calm station",
        action:
          "A small station of seven patched domes sits on dark gravel under a huge pale sky, a rover parked beside it. A thin brown line lies along the horizon.",
        motion: "hold",
        camera: { framing: "extreme wide shot", movement: "static" },
        durationSeconds: 3.05
      },
      {
        slug: "she looks up",
        action:
          "A woman in a worn pressure suit, bareheaded, drinks coffee at her table. She stops, and her eyes go to the wall.",
        motion: "hold",
        camera: { framing: "medium shot", movement: "static" },
        durationSeconds: 3.75
      },
      {
        slug: "storm hits",
        action:
          "A wall of dust towers over the station and rolls across the domes. Static sparks jump on the metal ribs, the daylight dies, and one spark is left in the dark.",
        motion: "hold",
        camera: { framing: "wide shot", movement: "static" },
        durationSeconds: 4.02
      },
      {
        slug: "wall tears",
        action:
          "The dome wall rips open above the bunk. The bulb dies, a red lamp comes on, books and papers fly, and she is thrown to the floor.",
        motion: "handheld",
        camera: { framing: "wide shot", movement: "handheld" },
        durationSeconds: 2.25
      },
      {
        slug: "last breath",
        action:
          "She hangs from the table leg by one hand and reaches for her helmet. She breathes out one long white breath, lets go of the table, and grabs the helmet with both hands.",
        motion: "handheld",
        camera: { framing: "medium shot", movement: "handheld, low to the floor" },
        durationSeconds: 4.8
      },
      {
        slug: "helmet locks",
        action:
          "She drives the helmet down over her head and locks it to the neck ring. There is frost on her brows. Her breath fogs the visor.",
        motion: "handheld",
        camera: { framing: "close-up", movement: "handheld" },
        durationSeconds: 2.95
      },
      {
        slug: "crawl to the hatch",
        action:
          "Seen through the open hatch, she crawls across the floor toward the camera, the torn room and the red lamp behind her.",
        motion: "hold",
        camera: { framing: "wide shot", movement: "static" },
        durationSeconds: 4.83
      },
      {
        slug: "hatch shut",
        action:
          "The hatch closes and shuts out the storm light. She sits in the dark, her face lit by the helmet lamp.",
        motion: "hold",
        camera: { framing: "medium shot", movement: "static" },
        durationSeconds: 2.4
      }
    ]
  }
];
