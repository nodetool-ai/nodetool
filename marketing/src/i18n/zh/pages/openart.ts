import type { LocalizedPageContent } from "@/i18n/content";

/**
 * Translates /alternatives/openart (competitorEntries.ts, the comparison
 * template with the video studio visuals). Left out: the stage screenshots
 * (the steps carry their text, the hero reel stays), the trailer starter card
 * and the list of related alternatives. The page states no prices.
 */
export const openart: LocalizedPageContent = {
  route: "/alternatives/openart",
  name: "对比 OpenArt",
  title: "OpenArt 替代方案：可编辑的 AI 图像与视频工作流 | NodeTool",
  description:
    "对比 OpenArt 的 Director 和角色工具与 NodeTool 的可编辑工作流、本地模型，以及使用你自己的服务商账号。",
  hero: {
    kicker: "OpenArt 替代方案",
    h1: "每个镜头都保持可编辑。",
    lead: "用你选择的视频模型生成，然后在同一个项目的多轨时间线上排列、裁剪，并逐个重新渲染镜头。",
    note: "开源 · 本地和托管模型 · 使用你自己的服务商账号",
    secondary: { label: "与 OpenArt 逐项对比", href: "#compare" },
    media: {
      kind: "reel",
      base: "/hero-flow",
      alt: "NodeTool：一句话变成节拍表、角色、由静帧和片段组成的故事板，以及一个完成的剪辑",
      caption: "一份简报变成节拍表、可复用的角色参考、由静帧和片段组成的故事板，以及多轨剪辑。",
    },
  },
  sections: [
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
      title: "NodeTool 与 OpenArt",
      intro:
        "OpenArt 是用于创作图像、视频和音频的托管工作室。NodeTool 是面向图像、视频、音频和文本工作流的开源创作工作区，带有智能体，可以在桌面运行或自行托管，使用你自己的服务商账号。",
      head: ["功能", "OpenArt", "NodeTool"],
      rows: [
        ["视频导演", "OpenArt Director", "智能体和可编辑的故事板"],
        ["媒体", "图像、视频、语音和音频工具", "图像、视频、音频和文本工作流"],
        ["智能体接入", "OpenArt MCP", "覆盖各个项目编辑器的 MCP 工具"],
        ["模型计费", "订阅额度和积分", "你所连接的服务商账号"],
        ["工作区部署", "OpenArt 托管的工作室", "Studio、自行托管或 Cloud 内测版"],
      ],
      note: "当前的功能和套餐条款，请到 openart.ai 及 OpenArt 的定价页确认。",
    },
    {
      kind: "text",
      id: "when-openart",
      title: "什么时候 OpenArt 更合适",
      body: [
        "如果你想在托管服务里使用它的角色库、编辑工具和 Director，OpenArt 更适合你。如果项目需要可检查的步骤、本地运行，或由创作者自己掌控的服务商账号，NodeTool 更适合。两者都提供智能体集成。区别在于项目和生成费用如何管理。",
      ],
    },
  ],
  faq: {
    heading: "常见问题",
    items: [
      {
        question: "OpenArt 只能生成静态图像吗？",
        answer:
          "不是。OpenArt 提供视频、语音、音频、角色工具和 Director。这个对比讨论的是项目控制和部署方式，并不是说它不支持视频。",
      },
      {
        question: "可以在 OpenArt 里使用智能体吗？",
        answer:
          "可以。OpenArt 在套餐中列出了 MCP 接入。NodeTool 同样通过 MCP 开放它的工作流和编辑界面。",
      },
      {
        question: "使用 NodeTool 需要服务商密钥吗？",
        answer:
          "图像入门模板使用 OpenAI 和 FAL 的密钥。其他工作流可以使用 Studio 支持的本地模型。OpenArt 则通过它的套餐提供托管模型的访问。",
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
    title: "让提示词留在图像旁边。",
    body: "试试这个入门模板：它把写下的提示词和生成的图像作为两个独立的输出展示出来。",
    secondary: { label: "打开入门模板", href: "/templates/write-the-prompt-then-make-the-image" },
  },
};
