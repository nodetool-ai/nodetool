import type { LocalizedPageContent } from "@/i18n/content";

/**
 * Translates /alternatives/jan (competitorEntries.ts, the comparison template
 * with the local language model runtime visuals). Left out: the three product
 * screenshots of the stages (the steps carry their text, and the hero reel
 * stays). The page has no list of other tools.
 */
export const jan: LocalizedPageContent = {
  route: "/alternatives/jan",
  name: "Janとの比較",
  title: "Janの代替：ローカルモデルとメディア生成 | NodeTool",
  description:
    "Janはローカル向けのチャットアプリです。NodeToolもローカルモデルを動かし、エージェント、ドキュメント検索、画像・動画・音声の生成を加えます。",
  hero: {
    kicker: "Janの代替",
    h1: "ローカルモデルを、チャットの先へ。",
    lead: "Ollama、MLX、llama.cppでモデルを動かし、そのままエージェント、ドキュメント検索、画像・動画・音楽のワークフローで使えます。",
    note: "オープンソース · ローカルとホスト型のモデル · 自分のプロバイダーアカウント",
    secondary: { label: "Janと見比べる", href: "#compare" },
    media: {
      kind: "reel",
      base: "/hero-nodes",
      alt: "NodeToolのワークフローをつなぎます。型が合わないエッジは拒否され、五つのショットがFor Each、Text To Image、Image To Video、Collect、Concatenate Videoを通って一つのカットになり、その後に画像モデルが差し替えられます",
      caption: "ノードは手でつなぐことも、エージェントにグラフを作らせることもできます。型の合わない接続は実行前に検出され、モデルはその場で差し替えられます。",
    },
  },
  sections: [
    {
      kind: "steps",
      id: "stages",
      title: "ローカルモデルからワークフローへ",
      intro: "チャットは入り口の一つです。同じモデルを、エージェントや複数ステップのワークフローの中でも動かせます。",
      steps: [
        {
          title: "接続したどのモデルともチャット",
          body: "ローカルモデルかホスト型モデルを選んでチャットします。生成したメディアは会話に残ります。",
          meta: "1. チャット",
        },
        {
          title: "ローカルモデルを一か所で管理",
          body: "ローカルモデルの閲覧、ダウンロード、管理ができ、各モデルが使えるノードも確認できます。",
          meta: "2. モデル",
        },
        {
          title: "ワークフローの中でモデルを使う",
          body: "モデルをグラフにつなぎ、エージェント、ドキュメント検索、生成ノードと組み合わせます。",
          meta: "3. ワークフロー",
        },
      ],
    },
    {
      kind: "table",
      id: "compare",
      title: "NodeToolとJan",
      intro:
        "Janは、オープンソースのローカル向けチャットアプリです。NodeToolは、画像、動画、音声、テキストのワークフローのためのオープンソースの制作ワークスペースで、エージェントを備え、デスクトップまたはセルフホストで動かせ、自分のプロバイダーアカウントを使います。",
      head: ["機能", "Jan", "NodeTool"],
      rows: [
        ["ローカル言語モデルのチャット", "専用設計でオフライン優先", "対応。さらにワークフローにも使える"],
        ["オフラインとプライバシー", "設計の段階からオフライン優先", "ローカルモデルに対応"],
        ["ネイティブのメディア生成（画像、動画、音楽）", "いいえ", "はい"],
        ["エージェント、ドキュメント検索、複数ステップのワークフロー", "いいえ", "はい"],
        ["クラウドプロバイダー（自分のキー）", "任意", "主要なプロバイダーすべて"],
        ["オープンソース", "はい", "はい"],
        ["ビジュアルキャンバス", "いいえ", "はい"],
      ],
    },
    {
      kind: "text",
      id: "when-jan",
      title: "Janが向いているとき",
      body: [
        "Janは一つのことを、的を絞って、オープンに実現しています。ローカルモデルとのプライベートでオフライン優先のチャットで、画面はローカルで動くChatGPTのようです。それが望みなら、Janは完全にオープンソースの、すてきで的を絞った選択肢です。",
        "NodeToolはより広い範囲を目指します。同じローカルモデルをOllama、MLX、llama.cppで動かしつつ、ビジュアルキャンバスの上で、ネイティブの画像・動画・音楽の生成、エージェント、ドキュメント検索と並べます。そのため、ローカルモデルがチャット画面だけでなく、ワークフロー全体を動かせます。エージェントファーストでもあり、ワークフローを説明すると、エージェントが作り、実行し、失敗した部分を直します。どちらもオープンソースで、違いは範囲です。",
      ],
    },
  ],
  faq: {
    heading: "よくある質問",
    items: [
      {
        question: "NodeToolとJanの違いは何ですか？",
        answer:
          "Janは、ローカル言語モデルとのチャットに特化した、オープンソースでオフライン優先のデスクトップアプリです。NodeToolはオープンソース（AGPL-3.0）のビジュアルキャンバスで、ローカルモデルも動かせます。さらに、画像、動画、音楽を生成し、モデルを軸にしたエージェントやドキュメント検索のワークフローを組み立てられます。",
      },
      {
        question: "NodeToolとJanは、どちらもオープンソースですか？",
        answer:
          "はい。Janはオープンソースでオフライン優先です。NodeToolはAGPL-3.0のオープンソースで、macOS、Windows、Linuxのデスクトップアプリとして動き、ローカルモデルに対応し、自分のキーでクラウドプロバイダーも使えます。",
      },
      {
        question: "NodeToolはJanのように完全にオフラインで動かせますか？",
        answer:
          "NodeToolは、Ollama、MLX、llama.cpp経由でローカルモデルを動かし、オフラインで言語モデルとメディアの作業ができます。クラウドプロバイダーのノードにはネットワーク接続が必要ですが、どのモデルをローカルにしてどれをクラウドにするかは選べます。",
      },
    ],
  },
  readMore: {
    heading: "関連ページ",
    links: [
      { label: "すべての代替ツール", href: "/alternatives" },
      { label: "料金", href: "/pricing" },
      { label: "対応モデル", href: "/models" },
    ],
  },
  closing: {
    title: "ローカルモデルを、チャット画面の先へ。",
    body: "Studioをダウンロードして、ローカルとクラウドのモデルを軸にワークフローを組み立ててください。",
  },
};
