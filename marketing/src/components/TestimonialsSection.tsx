import React from "react";
import { TESTIMONIALS, type Testimonial } from "@/data/testimonials";

interface TestimonialsSectionProps {
  heading?: string;
  id?: string;
  className?: string;
}

function hostOf(href: string): string {
  return new URL(href).host.replace(/^www\./, "");
}

function TestimonialCard({ testimonial }: { testimonial: Testimonial }) {
  const { quote, name, href, image, imageKind } = testimonial;
  return (
    <figure className="flex h-full flex-col rounded-2xl border border-white/10 bg-slate-950/60 p-6 sm:p-8">
      <blockquote className="flex-1 text-pretty text-base leading-relaxed text-slate-200">
        <p>“{quote}”</p>
      </blockquote>
      <figcaption className="mt-6 flex items-center gap-4 border-t border-white/10 pt-6">
        {/* eslint-disable-next-line @next/next/no-img-element -- 192px WebP, already sized */}
        <img
          src={image}
          alt=""
          width={48}
          height={48}
          loading="lazy"
          decoding="async"
          className={`h-12 w-12 shrink-0 object-cover ${imageKind === "portrait" ? "rounded-full" : "rounded-lg bg-white p-1"}`}
        />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white">{name}</p>
          {href ? (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded text-sm text-blue-300 hover:text-blue-200 focus-ring"
            >
              {hostOf(href)}
            </a>
          ) : null}
        </div>
      </figcaption>
    </figure>
  );
}

/**
 * Quotes from people and teams who use NodeTool, in `TESTIMONIALS` order.
 * Place it after a page's product proof and before its FAQ or closing action.
 */
export default function TestimonialsSection({
  heading = "From people making things with NodeTool.",
  id = "testimonials",
  className = "",
}: TestimonialsSectionProps) {
  const titleId = `${id}-title`;
  return (
    <section
      id={id}
      aria-labelledby={titleId}
      className={`relative scroll-mt-28 ${className}`}
    >
      <div className="mx-auto max-w-7xl px-6 lg:px-8">
        <h2
          id={titleId}
          className="max-w-3xl text-3xl font-semibold tracking-tight text-slate-100 md:text-5xl"
        >
          {heading}
        </h2>
        <ul className="mt-12 grid gap-6 lg:grid-cols-3">
          {TESTIMONIALS.map((testimonial) => (
            <li key={testimonial.id}>
              <TestimonialCard testimonial={testimonial} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
