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
      "Currently, I already use NodeTool for screenwriting, directing, and working with agents in film production. Going forward, I plan to integrate its well-thought-out Storyboard system, as well as test its 3D animatics, video editor, and DAW. I see NodeTool as a unified environment for AI filmmaking, where trained agents will take over the routine work and eliminate the need to switch between different programs, making the process faster and more professional!",
    name: "Oleg Airen",
    image: "/testimonials/oleg-airen.webp",
    imageKind: "portrait",
  },
  {
    id: "readya",
    quote:
      "We use NodeTool to turn Readya’s frequent feature updates into clear, professional tutorials and application guides for therapists. A short brief becomes an editable storyboard and timeline we can refine by hand, then quickly regenerate only the shots that change when the product does.",
    name: "Readya",
    href: "https://readya.io/",
    image: "/testimonials/readya.webp",
    imageKind: "logo",
  },
];
