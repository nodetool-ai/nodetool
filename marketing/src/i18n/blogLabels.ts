/**
 * The fixed words of a blog post page (/blog/<slug> and its translations at
 * /<locale>/blog/<slug>). The post's own words come from content/blog.
 */
import type { BlogTag } from "@/data/blogEntries";
import type { Locale } from "@/i18n/routes";

export type BlogLabels = {
  blog: string;
  tags: Record<BlogTag, string>;
  minutes: (n: number) => string;
  date: (iso: string) => string;
  onThisPage: string;
  faq: string;
  related: string;
  readNext: string;
  closingTitle: string;
  closingBody: string;
};

const ymd = (iso: string) => iso.split("-").map(Number);

export const BLOG_LABELS: Record<"en" | Extract<Locale, "zh" | "ja">, BlogLabels> = {
  en: {
    blog: "Blog",
    tags: { Tutorial: "Tutorial", Comparison: "Comparison", "Deep dive": "Deep dive", Guide: "Guide", Cost: "Cost", Roundup: "Roundup" },
    minutes: (n) => `${n} min read`,
    date: (iso) =>
      new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }),
    onThisPage: "On this page",
    faq: "Frequently asked questions",
    related: "Related",
    readNext: "Read next",
    closingTitle: "Build it on your own keys.",
    closingBody: "NodeTool Studio is free, open source, and runs on macOS, Windows, and Linux.",
  },
  zh: {
    blog: "博客",
    tags: { Tutorial: "教程", Comparison: "对比", "Deep dive": "深度解析", Guide: "指南", Cost: "成本", Roundup: "盘点" },
    minutes: (n) => `阅读约 ${n} 分钟`,
    date: (iso) => {
      const [y, m, d] = ymd(iso);
      return `${y} 年 ${m} 月 ${d} 日`;
    },
    onThisPage: "本页目录",
    faq: "常见问题",
    related: "相关页面",
    readNext: "继续阅读",
    closingTitle: "用你自己的密钥来搭建。",
    closingBody: "NodeTool Studio 免费、开源，可在 macOS、Windows 和 Linux 上运行。",
  },
  ja: {
    blog: "ブログ",
    tags: { Tutorial: "チュートリアル", Comparison: "比較", "Deep dive": "解説", Guide: "ガイド", Cost: "コスト", Roundup: "まとめ" },
    minutes: (n) => `約${n}分で読めます`,
    date: (iso) => {
      const [y, m, d] = ymd(iso);
      return `${y}年${m}月${d}日`;
    },
    onThisPage: "このページの内容",
    faq: "よくある質問",
    related: "関連ページ",
    readNext: "次に読む",
    closingTitle: "自分のキーで作る。",
    closingBody: "NodeTool Studioは無料のオープンソースで、macOS、Windows、Linuxで動きます。",
  },
};

/** The labels of a locale; Korean has no translated posts yet, so English. */
export function blogLabels(locale: Locale | null): BlogLabels {
  return (locale === "zh" || locale === "ja" ? BLOG_LABELS[locale] : null) ?? BLOG_LABELS.en;
}
