import type { LocalizedPageContent } from "@/i18n/content";

/**
 * Translates /alternatives/higgsfield (competitorEntries.ts, the comparison
 * template with the AI filmmaking visuals and the preset map). Left out, as
 * on the Figma Weave page, because they carry prices: the credit-cost table,
 * the plan prices in the table and the "Is NodeTool cheaper" answer. Also
 * left out: the stage screenshots, the Camera Move starter card, the links
 * of the preset map (template pages are English) and the related list.
 */
export const higgsfield: LocalizedPageContent = {
  route: "/alternatives/higgsfield",
  name: "Higgsfieldとの比較",
  title: "Higgsfieldの代替：編集できるAI動画ワークフロー | NodeTool",
  description:
    "AI動画制作でHiggsfieldとNodeToolを比較します。Cinema Studioとホスト型のクレジットか、自分のプロバイダーアカウントで動く、編集できるワークフローか。",
  hero: {
    kicker: "Higgsfieldの代替",
    h1: "自分のキーで動かす、オープンソースのHiggsfield代替。",
    lead: "カメラワーク、キャラクターのワークフロー、リップシンク、広告テンプレートのすべてを、マルチトラックのタイムラインとローカルモデルとともに。プロバイダーの価格で支払い、残高が期限切れになることはありません。",
    note: "オープンソース · デスクトップ、セルフホスト、Cloudアルファ · 自分のプロバイダーアカウント",
    secondary: { label: "Higgsfieldと見比べる", href: "#compare" },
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
      title: "NodeToolとHiggsfield",
      intro:
        "Higgsfieldは、AI動画、キャラクター、広告のためのホスト型プリセットスタジオです。NodeToolは、画像、動画、音声、テキストのワークフローのためのオープンソースの制作ワークスペースで、エージェントを備え、デスクトップまたはセルフホストで動かせ、自分のプロバイダーアカウントを使います。",
      head: ["機能", "Higgsfield", "NodeTool"],
      rows: [
        ["ライセンスとソース", "プロプライエタリなSaaS", "GitHubで公開、AGPL-3.0のオープンソース"],
        ["動く場所", "ブラウザのみ（Higgsfieldのクラウド）", "macOS、Windows、Linuxのデスクトップ、Dockerでのセルフホスト、またはCloudアルファ"],
        ["料金と繰り越し", "月額プラン。未使用のクレジットは毎月失効", "アプリは無料。プロバイダーに呼び出しごとに公開価格で支払い、期限なし"],
        ["動画モデル", "Veo 3.1、Kling 3.0、Seedance 2.0、Wan 2.6", "同じモデルに加えて、Sora 2、Runway Gen-4、Luma Ray、Hailuo、Pika、LTX-2、Higgsfield API"],
        ["ローカル・オフラインのモデル", "いいえ", "Ollama、llama.cpp、MLX、Flux、SD.cpp、whisper.cpp、Wan 2.2、ComfyUI"],
        ["カメラワークのプリセット", "Cinema Studio（70以上のプリセット）", "Camera Moveテンプレートと、30種類のカメラワークを共有する絵コンテの語彙"],
        ["キャラクターの一貫性", "Soul ID（参照写真3〜5枚）", "Train a Character、Character in Any Scene、絵コンテのエンティティ"],
        ["リップシンクと吹き替え", "Lipsync Studio", "Talking Avatar、Lip-sync a Clip、5言語の吹き替えテンプレート"],
        ["商品URLから広告へ", "Marketing StudioとUGC Builder", "Product URL to UGC Ad、CGI Commercial、50 Ad Variants Overnight"],
        ["タイムラインエディター", "単一クリップのトリム", "動画、音声、テキスト、効果音のマルチトラックのタイムライン、キーフレームのカーブ付き"],
        ["バッチと自動化", "利用規約で自動利用を禁止。MCPとCLIはクレジットを消費", "ForEachのバッチノード、CLIランナー、REST/WebSocket API、コマンド一つで入るMCP"],
      ],
      note: "Higgsfieldの料金はhiggsfield.ai/pricingで確認してください。NodeToolの費用は料金のページにあります。",
    },
    {
      kind: "table",
      id: "presets",
      title: "HiggsfieldのプリセットとNodeToolのテンプレート",
      intro: "Higgsfieldでよく使うプリセットに対応する、NodeToolのテンプレートです。どのテンプレートも、編集できるグラフとして開きます。",
      head: ["Higgsfieldのプリセット", "NodeToolのテンプレート"],
      rows: [
        ["Cinema Studioのカメラワーク", "Camera Move"],
        ["Cinema Studioのマルチアングルテスト", "Camera Move Contact Sheet"],
        ["Cinema Studioのレンズとフィルムの設定", "Lens and Look"],
        ["VFXとモーションエフェクト", "Effects Gallery"],
        ["Soul IDのキャラクター作成", "Train a Character"],
        ["Soul IDのキャラクターショット", "Character in Any Scene"],
        ["キャラクターの複数ショットのシーケンス", "Consistent Cast Storyboard"],
        ["Marketing StudioのURLからUGC", "Product URL to UGC Ad"],
        ["Marketing StudioのCGIパックショット", "Product URL to CGI Commercial"],
        ["キャンペーン広告のバッチ", "50 Ad Variants Overnight"],
        ["Lipsync Studioのしゃべるポートレート", "Talking Avatar from a Photo and a Script"],
        ["Lipsync Studioの多言語吹き替え", "Dub a Video into 5 Languages"],
      ],
    },
    {
      kind: "text",
      id: "when-higgsfield",
      title: "Higgsfieldが向いているとき",
      body: [
        "Higgsfieldは、一つのクリップを速く作るためのツールです。Cinema Studioのプリセットを選び、サブスクリプションのクレジットを使って、MP4をダウンロードします。ProプランではNano Banana ProとKling 3.0を割安に提供しています。",
        "NodeToolは、パイプラインを自分で持ちたいクリエイターと制作チームのためのツールです。カメラワーク、キャラクターシート、リップシンク、URLから広告へのテンプレートは、どれも編集できるグラフとして開き、50のSKUにまとめて実行したり、マルチトラックのタイムラインで編集したり、ローカルで費用ゼロで動かしたりできます。HiggsfieldのモデルとNodeToolのワークフローのどちらかを選ぶ必要もありません。NodeToolには、Higgsfieldの80のAPIエンドポイント（Soul 2とCinema Studioを含む）を扱うプロバイダーパックがあり、fal、Replicate、OpenAI、ローカルモデルと並べて、NodeToolのグラフの中でHiggsfieldを呼び出せます。",
      ],
      links: [{ label: "料金を見る", href: "/pricing" }],
    },
  ],
  faq: {
    heading: "よくある質問",
    items: [
      {
        question: "HiggsfieldのSoulやCinema StudioのモデルをNodeToolの中で使えますか？",
        answer:
          "はい。NodeToolには、Higgsfieldの80のAPIエンドポイントを扱う公式のプロバイダーパック（@nodetool-ai/higgsfield-nodes）があり、Soul 2、Cinema Studio、モーショントランスファー、Marketing Studio Imageを含みます。StudioでHiggsfieldのAPIキーをつなぎ、それらのノードを絵コンテ、バッチのループ、タイムラインに直接組み込めます。",
      },
      {
        question: "HiggsfieldとNodeToolでは、自動化はどう違いますか？",
        answer:
          "HiggsfieldにはREST API、MCP、CLIがあり、いずれも生成ごとのクレジットで課金されます（Webサイトの「Unlimited」キャンペーンはAPI、MCP、CLIには適用されません）。また、利用規約はWebアプリでの自動ボットやスクレイピングを禁止しています。NodeToolはAGPL-3.0のライセンスで、自動化を前提に作られています。ForEachノードでバッチを実行し、nodetool CLIでワークフローを画面なしで実行し、nodetool-mcp installでClaude CodeやCodexをつなげます。",
      },
      {
        question: "NodeToolはHiggsfieldと提携していますか？",
        answer:
          "いいえ。Higgsfield、Cinema Studio、SoulはHiggsfield AI Inc.の商標です。NodeToolは独立したオープンソースのプロジェクトで、Higgsfield AI Inc.とは提携しておらず、承認も受けていません。",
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
    title: "Camera Moveテンプレートを開いて、すべてのノードを確かめる。",
    body: "macOS、Windows、Linux向けのStudioをダウンロードし、プロバイダーのキーかローカルモデルをつないで、最初のショットを実行してください。",
  },
};
