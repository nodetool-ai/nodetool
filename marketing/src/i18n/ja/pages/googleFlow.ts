import type { LocalizedPageContent } from "@/i18n/content";

/**
 * Translates /alternatives/google-flow (competitorEntries.ts, the comparison
 * template with the AI filmmaking visuals). Left out: the stage screenshots
 * (the steps carry their text, the hero reel stays), the trailer starter
 * card and the list of related alternatives. The page states no prices.
 */
export const googleFlow: LocalizedPageContent = {
  route: "/alternatives/google-flow",
  name: "Google Flowとの比較",
  title: "Google Flowの代替：AI映像制作のワークフロー | NodeTool",
  description:
    "Google Flowのシーンツールとクリエイティブエージェントを、NodeToolの台本、絵コンテ、編集できるワークフローと比較します。NodeToolは自分のプロバイダーアカウントで動きます。",
  hero: {
    kicker: "Google Flowの代替",
    h1: "企画から、編集できるカットまで。",
    lead: "エージェントが絵コンテを作り、ショットをレンダリングします。ワークフロー、絵コンテ、タイムラインはあなたの手元に残り、どれでも変更できます。",
    note: "オープンソース · Studio、セルフホスト、Cloudアルファ · 自分のプロバイダーアカウント",
    secondary: { label: "Google Flowと見比べる", href: "#compare" },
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
      title: "企画から完成した作品まで、一つのプロジェクトで",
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
      title: "NodeToolとGoogle Flow",
      intro:
        "Google Flowは、つながった映画のシーンを作るためのクリエイティブスタジオです。NodeToolは、画像、動画、音声、テキストのワークフローのためのオープンソースの制作ワークスペースで、エージェントを備え、デスクトップまたはセルフホストで動かせ、自分のプロバイダーアカウントを使います。",
      head: ["機能", "Google Flow", "NodeTool"],
      rows: [
        ["映像の計画", "クリエイティブエージェントとシーン作成ツール", "台本、エンティティ、編集できる絵コンテ"],
        ["ショットの参照", "モデルによってフレームと素材（ingredients）", "選んだノードが対応する参照入力"],
        ["ワークフローのカスタマイズ", "Google Flowのツールと会話での編集", "編集できるノードグラフとプロジェクトのツール"],
        ["生成の課金", "Google FlowまたはAIのクレジット", "接続した自分のプロバイダーアカウント"],
        ["ワークスペースの運用", "Googleがホストするサービス", "Studio、セルフホスト、またはCloudアルファ"],
      ],
      note: "Google Flowのモデル、機能、クレジットは、labs.google/fx/tools/flowとGoogle Flowのヘルプで確認してください。",
    },
    {
      kind: "text",
      id: "when-flow",
      title: "Google Flowが向いているとき",
      body: [
        "Googleの生成機能とシーンのコントロールを一か所で使いたい映像制作者には、Google Flowが合います。保存できるグラフ、プロバイダーへの直接のアカウント、セルフホストが必要な制作には、NodeToolが合います。",
        "NodeTool経由でモデルを使っても、Google Flowの画面が付いてくるわけではありません。シーケンスを作り込む前に、モデルごとに参照の対応、音声、延長のコントロールを確認してください。",
      ],
    },
  ],
  faq: {
    heading: "よくある質問",
    items: [
      {
        question: "NodeToolは映像制作でGoogle Flowの代替になりますか？",
        answer:
          "はい。編集できるプロジェクトの中でAIメディアを計画して生成する用途なら代替になります。Google Flowには独自のシーンツールがあります。NodeToolは、オープンソースのワークスペース、ワークフローのキャンバス、プロバイダーへの直接のアカウントを加えます。",
      },
      {
        question: "Google FlowにはAIエージェントがありますか？",
        answer:
          "はい。Google Flowには、会話で作成と編集をするためのエージェントとツールがあります。NodeToolのエージェントも、編集できるプロジェクトの画面の上で作業します。",
      },
      {
        question: "Google FlowのクレジットをNodeToolで使えますか？",
        answer:
          "いいえ。NodeToolのトレーラーのスターターは、接続したあなたのアカウントでGeminiとKIEを呼び出します。Google FlowのクレジットはGoogleのサービスのものです。",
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
    title: "最初のショットを、見えるワークフローにする。",
    body: "Studioをダウンロードして、方向づけ、キーフレーム、動画の各ステップを確かめてから、1ショットだけ試してください。",
  },
};
