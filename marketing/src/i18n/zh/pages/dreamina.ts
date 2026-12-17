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
  name: "对比 Dreamina",
  title: "Dreamina 替代方案：开源、本地和在线的 8 个选择 | NodeTool",
  description:
    "按需求列出 Dreamina 替代方案。在线：Kling AI、Hailuo AI、Pika、Luma Dream Machine、PixVerse、OpenArt。开源和本地：NodeTool、LTX Desktop。",
  hero: {
    kicker: "Dreamina 替代方案",
    h1: "每个镜头都保持可编辑。",
    lead: "用你选择的视频模型生成，然后在同一个项目的多轨时间线上排列、裁剪，并逐个重新渲染镜头。",
    note: "开源 · 本地和托管模型 · 使用你自己的服务商账号",
    secondary: { label: "与 Dreamina 逐项对比", href: "#compare" },
    media: {
      kind: "reel",
      base: "/hero-flow",
      alt: "NodeTool：一句话变成节拍表、角色、由静帧和片段组成的故事板，以及一个完成的剪辑",
      caption: "一份简报变成节拍表、可复用的角色参考、由静帧和片段组成的故事板，以及多轨剪辑。",
    },
  },
  sections: [
    {
      kind: "table",
      id: "by-need",
      title: "按需求看 Dreamina 替代方案",
      intro:
        "要托管的视频生成，和 Dreamina 最接近的替代方案是 Kling AI、Hailuo AI、Pika、Luma Dream Machine、PixVerse 和 OpenArt。要在自己电脑上运行的开源软件，则是 NodeTool 和 LTX Desktop。下面每一项都说明了该工具在哪里运行，以及采用什么许可证或计费方式。",
      head: ["需求", "工具"],
      rows: [
        ["托管的视频生成", "Kling AI、Hailuo AI、Pika、Luma Dream Machine、PixVerse"],
        ["在一个托管应用里处理图像、视频和音频", "OpenArt、Pika"],
        ["通过 API 生成", "PixVerse、Pika"],
        ["开源，在自己的电脑上运行", "NodeTool、LTX Desktop"],
      ],
    },
    {
      kind: "steps",
      id: "stages",
      title: "从生成到可修改的剪辑",
      intro: "每个阶段都有自己的编辑器，智能体和你在同样的编辑器里工作。",
      steps: [
        {
          title: "智能体与节点图",
          body: "描述你想拍的影片，智能体来编写工作流，每一步都留在节点编辑器里，看得见。",
          meta: "1. 搭建",
        },
        {
          title: "镜头与多次拍摄",
          body: "先在故事板上用静帧定下画面风格，只有你确认的镜头才会变成视频。",
          meta: "2. 生成",
        },
        {
          title: "可编辑的剪辑",
          body: "在时间线上排列、裁剪和叠加片段，也可以让智能体收紧开头。",
          meta: "3. 完成",
        },
      ],
    },
    {
      kind: "table",
      id: "compare",
      title: "NodeTool 与 Dreamina",
      intro:
        "Dreamina 是面向图像、视频和虚拟形象的托管创作平台。NodeTool 是面向图像、视频、音频和文本工作流的开源创作工作区，带有智能体，可以在桌面运行或自行托管，使用你自己的服务商账号。",
      head: ["功能", "Dreamina", "NodeTool"],
      rows: [
        ["起点", "创意模板和按任务划分的工作室", "智能体、已保存的节点图和随附的工作流"],
        ["视频导演", "以图像、草图和参考为主的工具", "故事板，加上各模型专属的服务商设置"],
        ["虚拟形象", "专门的虚拟形象创建工具", "取决于所选服务商节点的能力"],
        ["工作区控制", "Dreamina 托管的体验", "开源工作区和直接的服务商账号"],
      ],
      note: "Dreamina 的功能，请到 dreamina.capcut.com 确认。",
    },
    {
      kind: "text",
      id: "when-dreamina",
      title: "什么时候 Dreamina 更合适",
      body: [
        "如果你想使用它的模板，以及专门的营销或虚拟形象工具，Dreamina 更适合你。如果是重复性的工作，需要修改简报、切换某个生成步骤并检查结果，NodeTool 更适合。模板带来的便利和工作流的控制力，满足的是不同的制作需求。",
      ],
    },
    {
      kind: "cards",
      id: "other-tools",
      title: "其他替代方案",
      intro: "一个托管工具和一个开源工具。",
      cards: [
        {
          title: "Hailuo AI",
          body: "MiniMax 的网页应用，可以用文字或照片生成视频和图像。",
          meta: "浏览器，托管 · 月度套餐",
          link: { label: "项目主页", href: "https://hailuoai.video/" },
        },
        {
          title: "LTX Desktop",
          body: "Lightricks 的桌面应用，使用你自己的 GPU 通过 LTX 模型生成视频。目前是测试版。",
          meta: "配 24 GB NVIDIA GPU 的 Windows 和 Linux，Apple Silicon Mac · 开源（Apache-2.0）",
          link: { label: "项目主页", href: "https://github.com/Lightricks/LTX-Desktop" },
        },
      ],
      note: "平台和许可证于 2026 年 12 月 6 日在各项目主页上核对。",
    },
  ],
  faq: {
    heading: "常见问题",
    items: [
      {
        question: "Dreamina 只是图像生成器吗？",
        answer:
          "不是。除了图像生成和编辑，Dreamina 还列出了视频、虚拟形象和营销工作室。",
      },
      {
        question: "入门模板使用 Seedance 吗？",
        answer:
          "随附的预告片入门模板使用 Gemini 和 KIE，包括 Veo 视频。其他模型需要兼容的服务商节点和账号。",
      },
      {
        question: "NodeTool 可以在本地运行工作区吗？",
        answer:
          "可以。Studio 在你的桌面上运行。托管模型的调用仍然通过各自的服务商进行，并产生它们的费用。",
      },
      {
        question: "Dreamina 有哪些免费的替代方案？",
        answer:
          "NodeTool 和 LTX Desktop 免费且开源。LTX Desktop 用你自己的 GPU 通过 LTX 模型生成视频，目前是测试版。NodeTool Studio 免费，可以运行本地模型，也可以用你自己的服务商账号运行托管模型，后者按服务商自己的价格计费。",
      },
    ],
  },
  readMore: {
    heading: "延伸阅读",
    links: [
      { label: "全部替代方案", href: "/alternatives" },
      { label: "故事板", href: "/storyboards" },
      { label: "AI 视频编辑器", href: "/ai-video-editor" },
    ],
  },
  closing: {
    title: "修改简报，不丢掉节点图。",
    body: "看看预告片入门模板，从一个付费镜头开始。",
  },
};
