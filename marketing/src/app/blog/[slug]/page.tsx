import React from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import BlogPostView from "@/components/BlogPostView";
import { blogPosts, getPost } from "@/data/blogEntries";
import { languageAlternates } from "@/i18n/routes";

const BASE_URL = "https://nodetool.ai";

export function generateStaticParams() {
  return blogPosts.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) return {};
  return {
    title: `${post.title} — NodeTool`,
    description: post.description,
    alternates: { canonical: post.route, languages: languageAlternates(post.route) },
    openGraph: {
      title: post.headline,
      description: post.description,
      url: `${BASE_URL}${post.route}`,
      type: "article",
      publishedTime: post.date,
      modifiedTime: post.updated ?? post.date,
      authors: [post.author],
      tags: [post.tag],
    },
    twitter: {
      card: "summary_large_image",
      title: post.headline,
      description: post.description,
    },
  };
}

export default async function BlogPostPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) notFound();
  return <BlogPostView post={post} />;
}
