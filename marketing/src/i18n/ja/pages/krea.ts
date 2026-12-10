import type { LocalizedPageContent } from "@/i18n/content";

/**
 * Translates /alternatives/krea (competitorEntries.ts, the comparison
 * template with the creative canvas visuals). The other-tools list is
 * translated from `listAnswer`, `otherTools` (with its check date) and
 * `quickPicks`. Left out: the three product screenshots of the stages (the
 * steps carry their text, and the hero reel stays) and the cards of related
 * comparison pages. The page states no prices, so no price tokens appear.
 */
export const krea: LocalizedPageContent = {
  route: "/alternatives/krea",
  name: "Kreaとの比較",
  title: "Kreaの代替：オープンソース、リアルタイム、オンライン | NodeTool",
  description:
    "Kreaはリアルタイム生成に特化したクローズドなホスト型スタジオです。NodeToolは自分のキーで動くオープンソースのキャンバスで、画像、動画、音声、テキストを通した工程全体を扱います。",
  hero: {
    kicker: "Kreaの代替",
    h1: "プロンプトも、レイヤーも、ワークフローも残る。",
    lead: "接続したプロバイダーのモデルで生成し、ほかのレイヤーには触れずに一つのレイヤーだけ描き直し、画像の裏にあるワークフローを再実行できます。",
    note: "オープンソース · ローカルとホスト型のモデル · 自分のプロバイダーアカウント",
    secondary: { label: "Kreaと見比べる", href: "#compare" },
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
      title: "NodeToolとKrea",
      intro:
        "Kreaは、リアルタイム生成を中心に据えたホスト型でクローズドソースのスタジオです。NodeToolは、画像、動画、音声、テキストのワークフローのためのオープンソースの制作ワークスペースで、エージェントを備え、デスクトップまたはセルフホストで動かせ、自分のプロバイダーアカウントを使います。",
      head: ["機能", "Krea", "NodeTool"],
      rows: [
        ["リアルタイム・即時生成", "リアルタイムで内蔵", "バッチとワークフロー。リアルタイムではない"],
        ["メディアの種類", "画像、動画", "画像、動画、音声、テキスト"],
        ["編集ツール（マスク、インペイント、リライト、レイヤー）", "高画質化・アップスケール", "キャンバス上のフル編集"],
        ["モデル", "厳選された一覧", "主要なプロバイダーすべて"],
        ["料金モデル", "サブスクリプションとクレジット", "自分のキー、プロバイダーの価格"],
        ["ソース", "クローズド", "AGPL-3.0"],
        ["セルフホストとローカルモデル", "いいえ", "はい"],
      ],
    },
    {
      kind: "text",
      id: "when-krea",
      title: "Kreaが向いているとき",
      body: [
        "Kreaのリアルタイムキャンバスは本当に優れています。入力するかスケッチすると、画像がその場で形になり、そのまま高画質化やアップスケールができます。すべてホスト型で、インストールは不要です。速く対話的な1枚のレンダリングが目的なら、Kreaに勝るものは多くありません。",
        "NodeToolは、その反対側に力を入れています。画像、動画、音楽、テキストをまたぐ複数ステップのパイプラインを組み立て、同じキャンバスでマスクやレイヤーを使って編集し、すべてのプロバイダーを自分のキーで公開価格のまま呼び出し、ローカルモデルも動かします。エージェントファーストなので、説明からエージェントがパイプラインを作って実行し、失敗した部分を直します。オープンソースでセルフホストもでき、パイプライン全体が自分のものになります。",
      ],
    },
    {
      kind: "text",
      id: "others",
      title: "そのほかのKreaの代替",
      body: [
        "自分のコンピューターでのリアルタイム生成なら、オープンソースでKreaにいちばん近い代替はKrita AI Diffusionです。同じくオープンソースのNodeToolは、ローカルまたはホスト型のモデルで、複数ステップの画像・動画ワークフローを動かします。Leonardo AI、Midjourney、Adobe Firefly、Flora、Figma Weave、Magnific Spacesは、プランまたはクレジットで販売されるホスト型のサービスです。",
      ],
    },
    {
      kind: "table",
      id: "other-tools",
      title: "ツールごとの動作環境とライセンス",
      head: ["ツール", "概要", "動作環境とライセンス"],
      rows: [
        [
          "Krita AI Diffusion",
          "ペイントアプリKrita向けのプラグイン。Live Paintingがキャンバスをリアルタイムに解釈し、任意のテキストプロンプトでインペイントとアウトペイントもできます。",
          "Windows、macOS、Linux。ローカルのComfyUI上またはクラウドで動作 · オープンソース（GPL-3.0）",
        ],
        [
          "Magnific Spaces（旧Freepik Spaces）",
          "画像・動画モデルをワークフローでつなぐノードベースのキャンバス。リアルタイムの共同作業ができます。",
          "Webアプリ · 3つまでのSpaceを使える無料プラン。生成はクレジットで課金",
        ],
      ],
      note: "確認日：2026年12月6日",
    },
    {
      kind: "table",
      id: "quick-picks",
      title: "目的別の選び方",
      head: ["目的", "ツール"],
      rows: [
        ["リアルタイムで描いて画像にする", "Krita AI Diffusion（Live Painting）、Leonardo AI（Realtime Canvas）"],
        ["オープンソースで、自分のコンピューターで", "NodeTool、Krita AI Diffusion"],
        ["キャンバス上の複数ステップのワークフロー", "NodeTool、Flora、Figma Weave、Magnific Spaces"],
        ["ホスト型の画像・動画生成", "Leonardo AI、Midjourney、Adobe Firefly"],
      ],
    },
  ],
  faq: {
    heading: "よくある質問",
    items: [
      {
        question: "NodeToolとKreaの違いは何ですか？",
        answer:
          "Kreaは、リアルタイムの画像生成と高画質化を中心に作られたホスト型でクローズドソースのスタジオで、サブスクリプションとクレジットで販売されています。NodeToolはオープンソース（AGPL-3.0）のビジュアルキャンバスで、自分のキーを使い、画像、動画、音声、テキストにまたがる複数ステップのパイプラインを動かします。編集ツールを内蔵し、主要なプロバイダーすべてに公開価格で接続でき、セルフホストとローカルモデルにも対応します。",
      },
      {
        question: "NodeToolはKreaのようなリアルタイム生成ができますか？",
        answer:
          "同じような即時で対話的な形ではできません。Kreaはリアルタイムのレンダリングのために作られています。NodeToolはワークフローを組んで編集するためのもので、異なるメディアにまたがる複数ステップのパイプラインをつなげて実行します。1枚の画像がライブで形になるのを見るためのものではありません。",
      },
      {
        question: "NodeToolはKreaより安いですか？",
        answer:
          "NodeToolは自分のキーで動きます。各プロバイダーに公開価格を直接支払い、サブスクリプションもクレジットの上乗せもありません。Studio自体は無料でオープンソースです。安くなるかどうかは使い方しだいですが、モデルの費用にプラットフォームの利益は載りません。",
      },
      {
        question: "Kreaの無料の代替は何ですか？",
        answer:
          "Krita AI Diffusionは、Krita向けの無料のオープンソースのプラグインです。Live Paintingモードがキャンバスをリアルタイムに解釈し、ローカルのComfyUI上またはクラウドで動きます。NodeToolも無料のオープンソースで、ローカルモデル、または自分のプロバイダーキーでホスト型モデルを使って、画像・動画のワークフローを動かします。",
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
    title: "パイプライン全体を、自分のものに。",
    body: "Studioをダウンロードして、画像、動画、音声、テキストを一つのオープンなキャンバスで組み立ててください。",
  },
};
