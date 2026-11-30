/*
 * Testimonials, quoted verbatim as the person or team sent them. Do not add
 * titles, roles or company names they did not give (site-editorial.spec.md
 * § No unbacked social proof).
 */
export interface Testimonial {
  id: string;
  quote: string;
  name: string;
  /** Their site, shown as the link under the name. */
  href?: string;
  image: string;
  /** "portrait" renders a round photo, "logo" a square mark. */
  imageKind: "portrait" | "logo";
}

export const TESTIMONIALS: readonly Testimonial[] = [
  {
    id: "edvard-toth",
    quote:
      "Nodetool has become a cornerstone of our pre-production process for an animated series. After evaluating many alternatives for a staging environment to handle our assets, timelines, storyboards, and canvas workflows, nothing came close to integrating with our agent-driven systems as seamlessly as Nodetool. It's a remarkable tool that represents a bold new development paradigm, backed by an unparalleled pace of improvement.",
    name: "Edvard Toth",
    href: "https://edvardtoth.com/",
    image: "/testimonials/edvard-toth.webp",
    imageKind: "portrait",
  },
  {
    id: "oleg-airen",
    quote:
      "I already use NodeTool for screenwriting, directing and working with agents on film production, and Storyboard is next. I see it becoming one environment for filmmaking, where trained agents handle the routine work and I stop switching between programs.",
    name: "Oleg Airen",
    image: "/testimonials/oleg-airen.webp",
    imageKind: "portrait",
  },
  {
    id: "readya",
    quote:
      "Readya ships updates constantly. With NodeTool, a short brief becomes an editable storyboard for our therapist tutorials, and when the product changes we regenerate only the shots that changed instead of starting over.",
    name: "Readya",
    href: "https://readya.io/",
    image: "/testimonials/readya.webp",
    imageKind: "logo",
  },
];
