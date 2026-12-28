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
    slug: "bowl-time",
    name: "Bowl Time",
    description:
      "An old golden retriever catches the cat eating his dinner. She can outrun him, but he knows where she’s headed.",
    tags: ["advertising", "pets", "food", "comedy"],
    brief:
      "Play the theft of a dog’s dinner like a heist. Let the cat win the chase. When she comes back for more, the dog has beaten her to the bowl. Save the last bite for her.",
    style:
      "Keep the camera at dog height. Let afternoon light fall across the worn floorboards. Use the crunch of kibble, the jingle of a collar and claws on wood to set the pace.",
    aspectRatio: "16:9",
    shots: [
      {
        slug: "afternoon nap",
        action: "An old golden retriever snores on the rug in a patch of sunlight.",
        motion: "hold",
        camera: { framing: "wide shot", movement: "static" },
        durationSeconds: 1.458
      },
      {
        slug: "the thief",
        action: "A tabby takes a mouthful of kibble from his bowl. A collar jingles. She looks up.",
        motion: "hold",
        camera: { framing: "close-up", movement: "static" },
        durationSeconds: 2.0
      },
      {
        slug: "caught",
        action: "The dog fills the doorway. The cat takes one more crunch.",
        motion: "hold",
        camera: { framing: "over the shoulder", movement: "static" },
        durationSeconds: 1.917
      },
      {
        slug: "over the bowl",
        action: "The cat clears the bowl and darts through the left doorway. The dog follows.",
        motion: "hold",
        camera: { framing: "low wide shot", movement: "static" },
        durationSeconds: 0.958
      },
      {
        slug: "close behind",
        action: "The dog gains on her as they race past the coats.",
        motion: "handheld",
        camera: { framing: "side view", movement: "lateral tracking" },
        durationSeconds: 0.875
      },
      {
        slug: "the turn",
        action: "His paws skid on the floorboards as he takes the corner.",
        motion: "handheld",
        camera: { framing: "low tracking shot", movement: "following the dog" },
        durationSeconds: 1.5
      },
      {
        slug: "under the table",
        action: "She slips under the coffee table. He catches the edge.",
        motion: "handheld",
        camera: { framing: "wide shot", movement: "handheld" },
        durationSeconds: 1.084
      },
      {
        slug: "books go flying",
        action: "Books scatter across the rug at his feet.",
        motion: "handheld",
        camera: { framing: "low medium shot", movement: "handheld" },
        durationSeconds: 0.75
      },
      {
        slug: "out of reach",
        action: "The cat watches from the top of the bookcase. He stretches up on his hind legs.",
        motion: "hold",
        camera: { framing: "low angle", movement: "static" },
        durationSeconds: 1.375
      },
      {
        slug: "a better idea",
        action: "He stops panting and looks toward the kitchen.",
        motion: "hold",
        camera: { framing: "close-up", movement: "static" },
        durationSeconds: 2.208
      },
      {
        slug: "back at the bowl",
        action: "The cat tiptoes in. The dog is already there with one paw on the bowl.",
        motion: "hold",
        camera: { framing: "wide shot", movement: "static" },
        durationSeconds: 3.583
      },
      {
        slug: "the last bite",
        action: "He eats while she waits. Then he nudges the bowl toward her and lets her finish.",
        motion: "hold",
        camera: { framing: "medium shot", movement: "static" },
        durationSeconds: 5.75
      }
    ]
  },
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
