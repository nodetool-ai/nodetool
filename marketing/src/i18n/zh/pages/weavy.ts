import type { LocalizedPageContent } from "@/i18n/content";
import { CN_PROVIDERS } from "../shared";

/**
 * Translates /alternatives/weavy (competitorEntries.ts, the comparison
 * template with the creative canvas visuals). Left out: the three product
 * screenshots of the stages (the steps carry their text, and the hero reel
 * stays) and the cards of related comparison pages. The page states no
 * prices, so no price tokens appear.
 */
export const weavy: LocalizedPageContent = {
  route: "/alternatives/weavy",
  name: "对比 Weavy",
  title: "Weavy 替代方案（现为 Figma Weave）：开源画布 | NodeTool",
  description:
    "Weavy 已更名为 Figma Weave。NodeTool 是开源、可自行托管的画布，使用你自己的 API 密钥，工作流归你所有。",
  hero: {
    kicker: "Weavy 替代方案",
    h1: "保留提示词、图层和工作流。",
    lead: "使用你所连接的服务商的模型来生成，只重绘一个图层而不动其他图层，并重新运行每张图背后的工作流。",
    note: "开源 · 本地和托管模型 · 使用你自己的服务商账号",
    secondary: { label: "与 Weavy 逐项对比", href: "#compare" },
    media: {
      kind: "reel",
      base: "/hero-nodes",
      alt: "连接一个 NodeTool 工作流，一条类型不匹配的连线被拒绝，五个镜头经过 For Each、Text To Image、Image To Video、Collect 和 Concatenate Video 合成一个剪辑，然后更换图像模型",
      caption: "手动连线，或让智能体搭建这张图。不匹配的连接会在运行前被拦下，任何模型都可以原地替换。",
    },
  },
  sections: [
    {
      kind: "steps",
      id: "stages",
      title: "从提示词到成品素材",
      intro: "图像不是项目的终点。它背后的工作流和图层仍然可以编辑。",
      steps: [
        {
          title: "图像背后的工作流",
          body: "提示词、参考图和模型都是相连的节点，所以结果可以追溯并重新运行。",
          meta: "1. 搭建",
        },
        {
          title: "一层一层地调整",
          body: "给一个图层一段描述，只重绘这一层。你自己画的内容保持原样。",
          meta: "2. 打磨",
        },
        {
          title: "延伸到故事板和视频",
          body: "同一个项目里有故事板，确认过的静帧可以在那里变成视频片段。",
          meta: "3. 继续",
        },
      ],
    },
    {
      kind: "table",
      id: "compare",
      title: "NodeTool 与 Weavy",
      intro:
        "Weavy 是托管的 AI 画布，现已更名为 Figma Weave。NodeTool 是面向图像、视频、音频和文本工作流的开源创作工作区，带有智能体，可以在桌面运行或自行托管，使用你自己的服务商账号。",
      head: ["功能", "Weavy", "NodeTool"],
      rows: [
        ["计费方式", "积分", "你自己的密钥，按服务商价格"],
        ["模型", "精选列表", `所有服务商，包括 ${CN_PROVIDERS}`],
        ["源代码", "闭源", "AGPL-3.0"],
        ["自行托管", "否", "是"],
        ["数据所有权", "否", "是"],
        ["桌面应用", "否", "是"],
      ],
    },
    {
      kind: "text",
      id: "when-weavy",
      title: "什么时候 Weavy（Figma Weave）更合适",
      body: [
        "如果团队已经在 Figma 里做设计，想要一块无需安装的托管画布，Figma Weave 很合适。当按积分计费、经过精选的模型列表符合你的预算方式时，可以选它。",
        "NodeTool 让图像、视频、音乐和文本共用一块画布，每个服务商都按公开价格用你自己的密钥调用。它以 AGPL-3.0 开源，你可以自行托管，并把工作流和文件留在自己手里。",
      ],
    },
  ],
  faq: {
    heading: "常见问题",
    items: [
      {
        question: "NodeTool 和 Weavy 有什么区别？",
        answer:
          "Weavy 这类闭源的托管画布会把你锁定在积分体系和精选的模型列表里。NodeTool 是开源的，使用你自己的密钥：所有服务商、你自己的密钥、服务商的价格，工作流和文件都归你所有。NodeTool Cloud 只是同一份开源代码的托管服务，你也可以自行托管这份代码。",
      },
      {
        question: "Weavy 后来怎么了？",
        answer:
          "Figma 在 2025 年 10 月收购了 Weavy，并将其更名为 Figma Weave。该产品作为独立工具运行在 weave.figma.com，拥有自己的 AI 积分和计费，与 Figma 本体分开，并将逐步并入 Figma 平台。它仍然是闭源且仅提供托管服务。",
      },
      {
        question: "NodeTool 使用积分吗？",
        answer:
          "不使用。NodeTool 使用你自己的密钥：你自带 API 密钥，直接按公开价格向每个服务商付费。没有积分，没有加价，也没有精选的模型列表。",
      },
      {
        question: "我可以自行托管 NodeTool 吗？",
        answer:
          "可以。NodeTool 以 AGPL-3.0 开源。你可以在 macOS、Windows 或 Linux 上把它作为桌面应用运行，也可以自行托管驱动 NodeTool Cloud 的同一份代码。",
      },
      {
        question: "在 NodeTool 中，我的工作流和文件归谁所有？",
        answer:
          "归你所有。在桌面应用中，你的工作流和文件保留在你自己的机器上。NodeTool 不会把你的作品锁在专有平台后面：代码开源，可以自行托管。",
      },
    ],
  },
  readMore: {
    heading: "延伸阅读",
    links: [
      { label: "全部替代方案", href: "/alternatives" },
      { label: "价格", href: "/pricing" },
      { label: "支持的模型", href: "/models" },
    ],
  },
  closing: {
    title: "掌控你的画布。",
    body: "下载 Studio，使用所有服务商，按服务商的价格创作。",
  },
};
