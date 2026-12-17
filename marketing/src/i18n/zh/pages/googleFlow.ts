import type { LocalizedPageContent } from "@/i18n/content";

/**
 * Translates /alternatives/google-flow (competitorEntries.ts, the comparison
 * template with the AI filmmaking visuals). Left out, as on the Japanese page:
 * the stage screenshots (the steps carry their text, the hero reel stays),
 * the trailer starter card, the list of other alternatives with its quick
 * picks and the related list. The page states no prices.
 */
export const googleFlow: LocalizedPageContent = {
  route: "/alternatives/google-flow",
  name: "对比 Google Flow",
  title: "Google Flow 替代方案：AI 影像制作工作流 | NodeTool",
  description:
    "把 Google Flow 的场景工具和创意智能体，与 NodeTool 的剧本、故事板和可编辑工作流对比。NodeTool 使用你自己的服务商账号。",
  hero: {
    kicker: "Google Flow 替代方案",
    h1: "从构思到可编辑的成片。",
    lead: "智能体搭建故事板并渲染镜头。工作流、故事板和时间线都归你所有，随时可以修改。",
    note: "开源 · Studio、自行托管或 Cloud 内测 · 使用你自己的服务商账号",
    secondary: { label: "与 Google Flow 逐项对比", href: "#compare" },
    media: {
      kind: "reel",
      base: "/hero-flow",
      alt: "NodeTool：一个构思变成节拍表、角色、由静帧和片段组成的故事板，再到完成的剪辑",
      caption: "一个构思变成节拍表、可复用的角色参考、由静帧和片段组成的故事板，以及多轨道剪辑。",
    },
  },
  sections: [
    {
      kind: "steps",
      id: "stages",
      title: "从构思到成片，都在一个项目里",
      intro: "每个步骤都有专属的编辑器，智能体和你在同一个编辑器里工作。",
      steps: [
        {
          title: "智能体与节点图",
          body: "描述你想拍的影片，智能体来编写工作流。每个步骤都留在节点编辑器里，看得见。",
          meta: "1. 搭建",
        },
        {
          title: "镜头与多次生成",
          body: "先用故事板上的静帧确定画面。只有你确认的镜头才会变成视频。",
          meta: "2. 生成",
        },
        {
          title: "可编辑的成片",
          body: "在时间线上排列、裁剪和叠放片段。你也可以让智能体收紧开头。",
          meta: "3. 完成",
        },
      ],
    },
    {
      kind: "table",
      id: "compare",
      title: "NodeTool 与 Google Flow",
      intro:
        "Google Flow 是用于制作相互衔接的电影场景的创意工作室。NodeTool 是面向图像、视频、音频和文本工作流的开源创作工作区，带有智能体，可以在桌面运行或自行托管，使用你自己的服务商账号。",
      head: ["功能", "Google Flow", "NodeTool"],
      rows: [
        ["影片策划", "创意智能体和场景搭建工具", "剧本、实体和可编辑的故事板"],
        ["镜头参考", "视模型而定，支持首尾帧和素材（ingredients）", "所选节点支持的参考输入"],
        ["工作流定制", "Google Flow 工具和对话式编辑", "可编辑的节点图和项目工具"],
        ["生成计费", "Google Flow 或 AI 积分", "你所连接的服务商账号"],
        ["工作区部署", "Google 托管的服务", "Studio、自行托管或 Cloud 内测"],
      ],
      note: "Google Flow 的模型、功能和积分，请以 labs.google/fx/tools/flow 和 Google Flow 帮助页面为准。",
    },
    {
      kind: "text",
      id: "when-flow",
      title: "什么时候 Google Flow 更合适",
      body: [
        "想把 Google 的生成能力和场景控制放在一起使用的影片创作者，适合 Google Flow。需要保存的节点图、直连服务商账号或自行托管的制作，适合 NodeTool。",
        "通过 NodeTool 使用某个模型，并不会带上 Google Flow 的界面。在确定一个序列之前，请逐个模型确认它对参考、音频和延长功能的支持。",
      ],
    },
  ],
  faq: {
    heading: "常见问题",
    items: [
      {
        question: "NodeTool 能作为 Google Flow 的影片制作替代吗？",
        answer:
          "可以，用于在可编辑的项目中策划和生成 AI 媒体。Google Flow 有自己的场景工具。NodeTool 增加了开源的工作区、工作流画布和直连服务商账号。",
      },
      {
        question: "Google Flow 有 AI 智能体吗？",
        answer:
          "有。Google Flow 包含用于对话式创作和编辑的智能体与工具。NodeTool 的智能体同样在可编辑的项目界面上工作。",
      },
      {
        question: "能在 NodeTool 里使用 Google Flow 的积分吗？",
        answer:
          "不能。NodeTool 的预告片起步模板通过你所连接的账号调用 Gemini 和 KIE。Google Flow 的积分属于 Google 的服务。",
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
    title: "让第一个镜头成为看得见的工作流。",
    body: "下载 Studio，先检查构思方向、关键帧和视频这几个步骤，再试拍一个镜头。",
  },
};
