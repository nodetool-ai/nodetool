import type { LocalizedPageContent } from "@/i18n/content";

/**
 * Translates /alternatives/openart (competitorEntries.ts, the comparison
 * template with the video studio visuals). Left out: the stage screenshots
 * (the steps carry their text, the hero reel stays), the trailer starter card
 * and the list of related alternatives. The page states no prices.
 */
export const openart: LocalizedPageContent = {
  route: "/alternatives/openart",
  name: "OpenArtとの比較",
  title: "OpenArtの代替：AI画像と動画の編集できるワークフロー | NodeTool",
  description:
    "OpenArtのDirectorやキャラクターツールを、NodeToolの編集できるワークフロー、ローカルモデル、自分のプロバイダーアカウントと比較します。",
  hero: {
    kicker: "OpenArtの代替",
    h1: "すべてのショットを、編集できるまま。",
    lead: "選んだ動画モデルで生成し、同じプロジェクトのマルチトラックのタイムラインで、ショットを並べ、トリムし、一つずつ再レンダリングできます。",
    note: "オープンソース · ローカルとホスト型のモデル · 自分のプロバイダーアカウント",
    secondary: { label: "OpenArtと見比べる", href: "#compare" },
    media: {
      kind: "reel",
      base: "/hero-flow",
      alt: "NodeTool：一つの企画がビートシート、登場人物、静止画とクリップの絵コンテ、完成した編集になるまで",
      caption: "一つの企画が、ビートシート、再利用できるキャストの参照、静止画とクリップの絵コンテ、マルチトラックの編集になります。",
    },
  },
  sections: [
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
      title: "NodeToolとOpenArt",
      intro:
        "OpenArtは、画像、動画、音声を作るホスト型のスタジオです。NodeToolは、画像、動画、音声、テキストのワークフローのためのオープンソースの制作ワークスペースで、エージェントを備え、デスクトップまたはセルフホストで動かせ、自分のプロバイダーアカウントを使います。",
      head: ["機能", "OpenArt", "NodeTool"],
      rows: [
        ["動画の演出", "OpenArt Director", "エージェントと編集できる絵コンテ"],
        ["メディア", "画像、動画、音声、オーディオのツール", "画像、動画、音声、テキストのワークフロー"],
        ["エージェントからの利用", "OpenArt MCP", "プロジェクトの各エディターにわたるMCPツール"],
        ["モデルの課金", "サブスクリプションの利用枠とクレジット", "接続した自分のプロバイダーアカウント"],
        ["ワークスペースの運用", "OpenArtがホストするスタジオ", "Studio、セルフホスト、またはCloudアルファ"],
      ],
      note: "現在の機能とプランの条件は、openart.aiとOpenArtの料金ページで確認してください。",
    },
    {
      kind: "text",
      id: "when-openart",
      title: "OpenArtが向いているとき",
      body: [
        "キャラクターライブラリ、編集ツール、Directorをマネージドなサービスで使いたいクリエイターには、OpenArtが合います。確認できるステップ、ローカルでの実行、クリエイター自身が管理するプロバイダーアカウントが必要なプロジェクトには、NodeToolが合います。どちらもエージェント連携を備えています。違いは、プロジェクトと生成の費用をどう管理するかです。",
      ],
    },
  ],
  faq: {
    heading: "よくある質問",
    items: [
      {
        question: "OpenArtは静止画の生成だけですか？",
        answer:
          "いいえ。OpenArtには、動画、音声、オーディオ、キャラクターのツールとDirectorがあります。この比較が扱うのは、プロジェクトの管理と運用のしかたで、動画に対応していないという話ではありません。",
      },
      {
        question: "OpenArtでエージェントを使えますか？",
        answer:
          "はい。OpenArtはプランにMCPでのアクセスを挙げています。NodeToolも、ワークフローと編集の画面をMCPで公開しています。",
      },
      {
        question: "NodeToolにはプロバイダーのキーが必要ですか？",
        answer:
          "画像のスターターはOpenAIとFALのキーを使います。ほかのワークフローは、Studioが対応するローカルモデルも使えます。OpenArtは代わりに、ホスト型のモデルへのアクセスをプランの中で提供します。",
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
    title: "プロンプトを、画像のそばに置く。",
    body: "書いたプロンプトと生成した画像を別々の出力として見せるスターターを試してください。",
    secondary: { label: "スターターを開く", href: "/templates/write-the-prompt-then-make-the-image" },
  },
};
