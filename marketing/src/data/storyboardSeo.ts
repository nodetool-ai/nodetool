/**
 * Search snippet wording for the English storyboard pages. A story name alone
 * ("Bowl Time") does not tell a searcher what the page is, so the title and
 * meta description name the kind of film and call the page an AI storyboard
 * example. Translations keep their own titles in i18n/<locale>/detailLabels.
 *
 * `kind` reads in "<Story>: <kind> AI storyboard example | NodeTool", so write
 * it as a short noun phrase without an article: "pet food ad".
 */
export const STORYBOARD_SEO_KIND: Readonly<Record<string, string>> = {
  "bowl-time": "pet food ad",
  "clay-monday": "claymation short",
  "clockwork-heart": "steampunk short",
  "cold-brew-pour": "cold brew ad",
  "dawn-run": "running ad",
  "dew-drop-serum": "skincare ad",
  "diver-and-the-whale": "underwater film",
  "duel-in-the-wheat": "samurai duel",
  "dust-ballet": "dance film",
  "fox-in-snow": "wildlife film",
  "ink-dragon": "ink animation",
  "mars-greenhouse": "sci-fi survival",
  "morning-syrup": "pancake ad",
  "mountain-pass-drift": "drift scene",
  "movement-in-gold": "luxury watch ad",
  "noise-off": "headphones ad",
  "puddle-strike": "sneaker ad",
  "rooftop-run": "parkour scene",
  "silent-arrival": "electric car ad",
  "silk-and-glass": "perfume ad",
  "suite-morning": "hotel ad",
  "summit-reveal": "climbing film",
  "the-interrogation": "noir scene",
  "the-long-hallway": "horror short",
  "under-the-bed": "kids animation",
};
