import type { LocalizedPageContent } from "@/i18n/content";

/**
 * Translates /alternatives/dreamina (competitorEntries.ts, the comparison
 * template with the video studio visuals, and the list of other tools). Left
 * out: the stage screenshots (the steps carry their text, the hero reel
 * stays), the trailer starter card and the auto-generated related list. The
 * page states no prices.
 */
export const dreamina: LocalizedPageContent = {
  route: "/alternatives/dreamina",
  name: "Dreaminaとの比較",
  title: "Dreaminaの代替：オープンソース、ローカル、オンラインの8選 | NodeTool",
  description:
    "Dreaminaの代替を用途別に紹介します。オンラインはKling AI、Hailuo AI、Pika、Luma Dream Machine、PixVerse、OpenArt。オープンソースとローカルはNodeToolとLTX Desktopです。",
  hero: {
    kicker: "Dreaminaの代替",
    h1: "すべてのショットを、編集できるまま。",
    lead: "選んだ動画モデルで生成し、同じプロジェクトのマルチトラックのタイムラインで、ショットを並べ、トリムし、一つずつ再レンダリングできます。",
    note: "オープンソース · ローカルとホスト型のモデル · 自分のプロバイダーアカウント",
    secondary: { label: "Dreaminaと見比べる", href: "#compare" },
    media: {
      kind: "reel",
      base: "/hero-flow",
      alt: "NodeTool：一つの企画がビートシート、登場人物、静止画とクリップの絵コンテ、完成した編集になるまで",
      caption: "一つの企画が、ビートシート、再利用できるキャストの参照、静止画とクリップの絵コンテ、マルチトラックの編集になります。",
    },
  },
  sections: [
    {
      kind: "table",
      id: "by-need",
      title: "Dreaminaの代替を用途別に",
      intro:
        "ホスト型の動画生成なら、Dreaminaに近い代替はKling AI、Hailuo AI、Pika、Luma Dream Machine、PixVerse、OpenArtです。自分のコンピューターで動くオープンソースのソフトウェアなら、NodeToolとLTX Desktopです。下の各項目に、そのツールがどこで動き、どのようなライセンスや課金かを記しています。",
      head: ["用途", "ツール"],
      rows: [
        ["ホスト型の動画生成", "Kling AI、Hailuo AI、Pika、Luma Dream Machine、PixVerse"],
        ["画像、動画、音声を一つのホスト型アプリで", "OpenArt、Pika"],
        ["API経由での生成", "PixVerse、Pika"],
        ["オープンソースで、自分のコンピューターで", "NodeTool、LTX Desktop"],
      ],
    },
    {
      kind: "steps",
      id: "stages",
      title: "生成から、変更できるカットまで",
      intro: "ステップごとに専用のエディターがあり、エージェントもあなたと同じエディターで作業します。",
      steps: [
        {
          title: "エージェントとノードグラフ",
          body: "作りたい映像を説明すると、エージェントがワークフローを書きます。どのステップもノードエディターで見えるまま残ります。",
          meta: "1. 組み立てる",
        },
        {
          title: "ショットとテイク",
          body: "絵コンテ上の静止画で見た目を決めます。承認したショットだけが動画になります。",
          meta: "2. 生成する",
        },
        {
          title: "編集できるカット",
          body: "タイムラインでクリップを並べ、トリムし、重ねます。冒頭を詰めるようエージェントに頼むこともできます。",
          meta: "3. 仕上げる",
        },
      ],
    },
    {
      kind: "table",
      id: "compare",
      title: "NodeToolとDreamina",
      intro:
        "Dreaminaは、画像、動画、アバターのためのホスト型のクリエイティブプラットフォームです。NodeToolは、画像、動画、音声、テキストのワークフローのためのオープンソースの制作ワークスペースで、エージェントを備え、デスクトップまたはセルフホストで動かせ、自分のプロバイダーアカウントを使います。",
      head: ["機能", "Dreamina", "NodeTool"],
      rows: [
        ["出発点", "クリエイティブテンプレートと、用途別のスタジオ", "エージェント、保存したグラフ、同梱のワークフロー"],
        ["動画の演出", "画像、スケッチ、参照を軸にしたツール", "絵コンテと、モデルごとのプロバイダー設定"],
        ["アバター", "専用のアバター作成ツール", "選んだプロバイダーノードの機能"],
        ["ワークスペースの管理", "Dreaminaのホスト型の体験", "オープンソースのワークスペースと、プロバイダーへの直接のアカウント"],
      ],
      note: "Dreaminaの機能は、dreamina.capcut.comで確認してください。",
    },
    {
      kind: "text",
      id: "when-dreamina",
      title: "Dreaminaが向いているとき",
      body: [
        "テンプレートと、マーケティングやアバターの専用ツールを使いたいクリエイターには、Dreaminaが合います。企画を見直し、生成のステップを切り替え、結果を確かめる作業を繰り返す場合には、NodeToolが合います。テンプレートの手軽さとワークフローのコントロールは、制作で求めるものが違います。",
      ],
    },
    {
      kind: "cards",
      id: "other-tools",
      title: "ほかの代替ツール",
      intro: "ホスト型のツールとオープンソースのツールを、それぞれ一つずつ紹介します。",
      cards: [
        {
          title: "Hailuo AI",
          body: "MiniMaxのWebアプリで、テキストや写真から動画と画像を作ります。",
          meta: "ブラウザ、ホスト型 · 月額プラン",
          link: { label: "プロジェクトのページ", href: "https://hailuoai.video/" },
        },
        {
          title: "LTX Desktop",
          body: "Lightricksのデスクトップアプリで、自分のGPUでLTXモデルを使って動画を生成します。ベータ版です。",
          meta: "24 GBのNVIDIA GPUを積んだWindowsとLinux、Apple SiliconのMac · オープンソース（Apache-2.0）",
          link: { label: "プロジェクトのページ", href: "https://github.com/Lightricks/LTX-Desktop" },
        },
      ],
      note: "プラットフォームとライセンスは、2026年12月6日に各プロジェクトのページで確認しました。",
    },
  ],
  faq: {
    heading: "よくある質問",
    items: [
      {
        question: "Dreaminaは画像生成だけですか？",
        answer:
          "いいえ。Dreaminaは、画像の生成と編集に加えて、動画、アバター、マーケティングのスタジオを挙げています。",
      },
      {
        question: "スターターはSeedanceを使いますか？",
        answer:
          "同梱のトレーラーのスターターは、GeminiとKIEを使い、Veoの動画も含みます。ほかのモデルには、対応するプロバイダーノードとアカウントが必要です。",
      },
      {
        question: "NodeToolはワークスペースをローカルで動かせますか？",
        answer:
          "はい。Studioはデスクトップで動きます。ホスト型のモデルの呼び出しは、引き続きそれぞれのプロバイダー経由で実行され、その料金がかかります。",
      },
      {
        question: "Dreaminaの無料の代替は何ですか？",
        answer:
          "NodeToolとLTX Desktopは無料で、オープンソースです。LTX Desktopは自分のGPUでLTXモデルを使って動画を生成し、ベータ版です。NodeTool Studioは無料で、ローカルモデルか、自分のプロバイダーアカウントのホスト型モデルを動かせます。ホスト型モデルは、プロバイダー自身の料金で課金されます。",
      },
    ],
  },
  readMore: {
    heading: "関連ページ",
    links: [
      { label: "すべての代替ツール", href: "/alternatives" },
      { label: "絵コンテ", href: "/storyboards" },
      { label: "AI動画エディター", href: "/ai-video-editor" },
    ],
  },
  closing: {
    title: "グラフを残したまま、企画を見直す。",
    body: "トレーラーのスターターを確かめて、有料のショットは1本から始めてください。",
  },
};
