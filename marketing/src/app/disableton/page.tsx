import type { Metadata, Viewport } from "next";

/**
 * Disableton Live 98: a joke DAW, full screen. The app is one self-contained
 * HTML file in public/disableton/app.html (vanilla JS and Web Audio), so the
 * site's CSS and scripts never touch it. This page gives it a route, metadata
 * and a share card.
 */
const TITLE = "Disableton Live 98: the DAW that makes it worse | NodeTool";
const DESCRIPTION =
  "A joke music studio in your browser: Mozart's Turkish March as a hardstyle remix, a MAKE IT WORSE button, and a snare drum that asks Windows for permission.";
const SHARE_IMAGE = {
  url: "/disableton/preview.png",
  width: 1200,
  height: 630,
  alt: "Disableton Live 98, a Windows 98 style music studio playing a hardstyle remix of the Turkish March",
};

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: "/disableton" },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "https://nodetool.ai/disableton",
    siteName: "NodeTool",
    type: "website",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: [SHARE_IMAGE.url],
  },
};

export const viewport: Viewport = {
  themeColor: "#008080",
};

export default function DisabletonPage() {
  return (
    <main className="fixed inset-0 bg-[#008080]">
      <h1 className="sr-only">Disableton Live 98</h1>
      <iframe
        src="/disableton/app.html"
        title="Disableton Live 98, a joke music studio"
        className="block h-full w-full border-0"
        allow="autoplay"
      />
    </main>
  );
}
