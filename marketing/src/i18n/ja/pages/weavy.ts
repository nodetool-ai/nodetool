import type { LocalizedPageContent } from "@/i18n/content";

/**
 * Translates /alternatives/weavy (competitorEntries.ts, the comparison
 * template with the creative canvas visuals). Left out: the three product
 * screenshots of the stages (the steps carry their text, and the hero reel
 * stays) and the cards of related comparison pages. The page states no
 * prices, so no price tokens appear.
 */
export const weavy: LocalizedPageContent = {
  route: "/alternatives/weavy",
  name: "Weavyとの比較",
  title: "Weavyの代替（現Figma Weave）：オープンソースのキャンバス | NodeTool",
  description:
    "WeavyはFigma Weaveになりました。NodeToolはオープンソースでセルフホストでき、自分のAPIキーで動くキャンバスです。ワークフローも自分のものになります。",
  hero: {
    kicker: "Weavyの代替",
    h1: "プロンプトも、レイヤーも、ワークフローも残る。",
    lead: "接続したプロバイダーのモデルで生成し、ほかのレイヤーには触れずに一つのレイヤーだけ描き直し、画像の裏にあるワークフローを再実行できます。",
    note: "オープンソース · ローカルとホスト型のモデル · 自分のプロバイダーアカウント",
    secondary: { label: "Weavyと見比べる", href: "#compare" },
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
      title: "プロンプトから完成したアセットまで",
      intro: "画像はプロジェクトの終わりではありません。その裏にあるワークフローとレイヤーも、編集できる状態で残ります。",
      steps: [
        {
          title: "画像の裏にあるワークフロー",
          body: "プロンプト、参照画像、モデルはつながったノードなので、結果をたどって再実行できます。",
          meta: "1. 組み立てる",
        },
        {
          title: "レイヤーごとに仕上げる",
          body: "一つのレイヤーに説明を与えると、そのレイヤーだけが描き直されます。自分で描いたものはそのまま残ります。",
          meta: "2. 仕上げる",
        },
        {
          title: "絵コンテと動画へ",
          body: "同じプロジェクトに絵コンテがあり、承認した静止画をそこで動画クリップにできます。",
          meta: "3. つなげる",
        },
      ],
    },
    {
      kind: "table",
      id: "compare",
      title: "NodeToolとWeavy",
      intro:
        "Weavyは、現在Figma Weaveと呼ばれるホスト型のAIキャンバスです。NodeToolは、画像、動画、音声、テキストのワークフローのためのオープンソースの制作ワークスペースで、エージェントを備え、デスクトップまたはセルフホストで動かせ、自分のプロバイダーアカウントを使います。",
      head: ["機能", "Weavy", "NodeTool"],
      rows: [
        ["料金モデル", "クレジット", "自分のキー、プロバイダーの価格"],
        ["モデル", "厳選された一覧", "すべてのプロバイダー"],
        ["ソース", "クローズド", "AGPL-3.0"],
        ["セルフホスト", "いいえ", "はい"],
        ["データの所有", "いいえ", "はい"],
        ["デスクトップアプリ", "いいえ", "はい"],
      ],
    },
    {
      kind: "text",
      id: "when-weavy",
      title: "Weavy（Figma Weave）が向いているとき",
      body: [
        "すでにFigmaでデザインしているチームで、インストール不要のホスト型キャンバスがほしいなら、Figma Weaveが合います。クレジットで課金される厳選モデル一覧が、予算の立て方に合うときに選んでください。",
        "NodeToolは、画像、動画、音楽、テキストが一つのキャンバスを共有し、どのプロバイダーも自分のキーで公開価格のまま呼び出せます。AGPL-3.0のオープンソースなので、セルフホストでき、ワークフローもファイルも手元に残せます。",
      ],
    },
  ],
  faq: {
    heading: "よくある質問",
    items: [
      {
        question: "NodeToolとWeavyの違いは何ですか？",
        answer:
          "Weavyのようなクローズドなホスト型キャンバスでは、クレジットの仕組みと厳選されたモデル一覧に縛られます。NodeToolはオープンソースで、自分のキーで動きます。すべてのプロバイダーを自分のキーで、プロバイダーの価格のまま使え、ワークフローもファイルも自分のものです。NodeTool Cloudは、自分でセルフホストできるのと同じオープンソースのコードを、マネージドで提供するものにすぎません。",
      },
      {
        question: "Weavyはどうなりましたか？",
        answer:
          "Figmaは2025年10月にWeavyを買収し、Figma Weaveに名前を変えました。weave.figma.comで独立した製品として動き、独自のAIクレジットと課金があってFigma本体とは別です。今後、Figmaのプラットフォームに徐々に統合されていきます。クローズドソースで、ホスト型のみのままです。",
      },
      {
        question: "NodeToolはクレジットを使いますか？",
        answer:
          "いいえ。NodeToolは自分のキーで動きます。自分のAPIキーを用意して、各プロバイダーの公開価格を直接支払います。クレジットも上乗せも、厳選されたモデル一覧もありません。",
      },
      {
        question: "NodeToolをセルフホストできますか？",
        answer:
          "はい。NodeToolはAGPL-3.0のオープンソースです。macOS、Windows、Linuxのデスクトップアプリとして動かすことも、NodeTool Cloudを支えているのと同じコードをセルフホストすることもできます。",
      },
      {
        question: "NodeToolでは、ワークフローとファイルは誰のものですか？",
        answer:
          "あなたのものです。デスクトップアプリでは、ワークフローとファイルは自分のマシンに残ります。NodeToolは、独自のプラットフォームの中に作品を閉じ込めません。コードはオープンソースで、セルフホストできます。",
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
    title: "自分のキャンバスを持つ。",
    body: "Studioをダウンロードして、すべてのプロバイダーをプロバイダーの価格で使いながら作ってください。",
  },
};
