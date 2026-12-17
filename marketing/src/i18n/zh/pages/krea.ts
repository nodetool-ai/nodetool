import type { LocalizedPageContent } from "@/i18n/content";
import { CN_PROVIDERS } from "../shared";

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
  name: "对比 Krea",
  title: "Krea 替代方案：开源、实时与在线工具 | NodeTool",
  description:
    "Krea 是主打实时生成的闭源托管工作室。NodeTool 是使用你自己密钥的开源画布，覆盖图像、视频、音频和文本的完整流程。",
  hero: {
    kicker: "Krea 替代方案",
    h1: "保留提示词、图层和工作流。",
    lead: "使用你所连接的服务商的模型来生成，只重绘一个图层而不动其他图层，并重新运行每张图背后的工作流。",
    note: "开源 · 本地和托管模型 · 使用你自己的服务商账号",
    secondary: { label: "与 Krea 逐项对比", href: "#compare" },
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
      title: "NodeTool 与 Krea",
      intro:
        "Krea 是以实时生成为核心的托管闭源工作室。NodeTool 是面向图像、视频、音频和文本工作流的开源创作工作区，带有智能体，可以在桌面运行或自行托管，使用你自己的服务商账号。",
      head: ["功能", "Krea", "NodeTool"],
      rows: [
        ["实时 / 即时生成", "内置，实时", "批量和工作流，非实时"],
        ["媒体类型", "图像、视频", "图像、视频、音频、文本"],
        ["编辑工具（蒙版、局部重绘、重新打光、图层）", "增强 / 放大", "在画布上完整编辑"],
        ["模型", "精选列表", `所有主流服务商，包括 ${CN_PROVIDERS}`],
        ["计费方式", "订阅加积分", "你自己的密钥，按服务商价格"],
        ["源代码", "闭源", "AGPL-3.0"],
        ["自行托管与本地模型", "否", "是"],
      ],
    },
    {
      kind: "text",
      id: "when-krea",
      title: "什么时候 Krea 更合适",
      body: [
        "Krea 的实时画布确实出色：输入文字或勾勒草图，图像立刻成形，然后可以直接增强和放大。全部托管，无需安装。如果任务是快速、可交互的单次渲染，Krea 很难被超越。",
        "NodeTool 优化的是另一端：组合横跨图像、视频、音乐和文本的多步骤流程，在同一块画布上用蒙版和图层编辑，用你自己的密钥按公开价格调用每个服务商，并运行本地模型。它以智能体为先，所以智能体可以根据一段描述搭建这些流程、运行它们，并修复出错的部分。它同样开源并且可以自行托管，整条流程都归你所有。",
      ],
    },
    {
      kind: "text",
      id: "others",
      title: "其他 Krea 替代方案",
      body: [
        "如果要在自己的电脑上做实时生成，最接近 Krea 的开源替代是 Krita AI Diffusion。同样开源的 NodeTool 可以用本地或托管模型运行多步骤的图像和视频工作流。Leonardo AI、Midjourney、Adobe Firefly、Flora、Figma Weave 和 Magnific Spaces 是按套餐或积分销售的托管服务。",
      ],
    },
    {
      kind: "table",
      id: "other-tools",
      title: "各工具的运行环境与许可证",
      head: ["工具", "简介", "运行环境与许可证"],
      rows: [
        [
          "Krita AI Diffusion",
          "绘画应用 Krita 的插件。Live Painting 会实时解读画布，并可配合可选的文字提示词做局部重绘和扩图。",
          "Windows、macOS、Linux，可连接本地 ComfyUI 或在云端运行 · 开源（GPL-3.0）",
        ],
        [
          "Magnific Spaces（原 Freepik Spaces）",
          "节点式画布，把图像和视频模型连接成工作流，支持实时协作。",
          "网页应用 · 免费套餐最多 3 个 Space，生成按积分计费",
        ],
      ],
      note: "核对日期：2026 年 12 月 6 日",
    },
    {
      kind: "table",
      id: "quick-picks",
      title: "按需求选择",
      head: ["需求", "工具"],
      rows: [
        ["实时绘画转图像", "Krita AI Diffusion（Live Painting）、Leonardo AI（Realtime Canvas）"],
        ["开源，在你自己的电脑上运行", "NodeTool、Krita AI Diffusion"],
        ["画布上的多步骤工作流", "NodeTool、Flora、Figma Weave、Magnific Spaces"],
        ["托管的图像和视频生成", "Leonardo AI、Midjourney、Adobe Firefly"],
      ],
    },
  ],
  faq: {
    heading: "常见问题",
    items: [
      {
        question: "NodeTool 和 Krea 有什么区别？",
        answer:
          "Krea 是托管的闭源工作室，围绕实时图像生成和增强构建，按订阅加积分销售。NodeTool 是开源（AGPL-3.0）的可视化画布，使用你自己的密钥，运行横跨图像、视频、音频和文本的多步骤流程，内置编辑工具，按公开价格连接所有主流服务商，并支持自行托管和本地模型。",
      },
      {
        question: "NodeTool 能像 Krea 一样做实时生成吗？",
        answer:
          "不能以同样的即时、交互方式实现。Krea 是专为实时渲染打造的。NodeTool 面向工作流的搭建和编辑：你把横跨不同媒体的多步骤流程连起来并运行，而不是看着单张图像实时成形。",
      },
      {
        question: "NodeTool 比 Krea 便宜吗？",
        answer:
          "NodeTool 使用你自己的密钥：你按公开价格直接向每个服务商付费，没有订阅，也没有积分加价，Studio 本身免费且开源。是否更便宜取决于你的用量，但模型成本之上没有平台利润。",
      },
      {
        question: "Krea 有哪些免费替代方案？",
        answer:
          "Krita AI Diffusion 是 Krita 的免费开源插件。它的 Live Painting 模式会实时解读画布，可以连接本地 ComfyUI 或在云端运行。NodeTool 同样免费开源，可以用本地模型，或用你自己的服务商密钥调用托管模型，运行图像和视频工作流。",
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
    title: "掌控整条流程。",
    body: "下载 Studio，在一块开放的画布上组合图像、视频、音频和文本。",
  },
};
