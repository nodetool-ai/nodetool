import type { LocalizedPageContent } from "@/i18n/content";
import { CN_PROVIDERS, HF_NOTE } from "../shared";

/**
 * Translates /alternatives/jan (competitorEntries.ts, the comparison template
 * with the local language model runtime visuals). Left out: the three product
 * screenshots of the stages (the steps carry their text, and the hero reel
 * stays). The page has no list of other tools. The model download note is the
 * shared mainland HF_ENDPOINT line.
 */
export const jan: LocalizedPageContent = {
  route: "/alternatives/jan",
  name: "对比 Jan",
  title: "Jan 替代方案：本地模型加媒体生成工作流 | NodeTool",
  description:
    "在找 Jan 替代？Jan 是本地聊天应用，NodeTool 同样能运行本地模型，并增加智能体、文档检索，以及图像、视频和音频生成。",
  hero: {
    kicker: "Jan 替代方案",
    h1: "本地模型，不止于聊天。",
    lead: "通过 Ollama、MLX 或 llama.cpp 运行模型，再把它们用在智能体、文档检索，以及图像、视频和音乐工作流里。",
    note: "开源 · 本地和托管模型 · 使用你自己的服务商账号",
    secondary: { label: "与 Jan 逐项对比", href: "#compare" },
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
      title: "从本地模型到工作流",
      intro: "聊天只是入口之一。同样的模型也能在智能体和多步骤工作流中运行。",
      steps: [
        {
          title: "与任何已连接的模型聊天",
          body: "选择本地或托管模型开始聊天，生成的媒体会留在对话里。",
          meta: "1. 聊天",
        },
        {
          title: "本地模型集中管理",
          body: "浏览、下载和管理本地模型，并查看每个模型适用于哪些节点。",
          meta: "2. 模型",
        },
        {
          title: "模型进入工作流",
          body: "把模型接入一张图，与智能体、文档检索和生成节点配合使用。",
          meta: "3. 工作流",
        },
      ],
      note: HF_NOTE,
    },
    {
      kind: "table",
      id: "compare",
      title: "NodeTool 与 Jan",
      intro:
        "Jan 是开源的本地聊天应用。NodeTool 是面向图像、视频、音频和文本工作流的开源创作工作区，带有智能体，可以在桌面运行或自行托管，使用你自己的服务商账号。",
      head: ["功能", "Jan", "NodeTool"],
      rows: [
        ["本地语言模型聊天", "专为此打造，离线优先", "支持，并可扩展为工作流"],
        ["离线与隐私", "设计上离线优先", "支持本地模型"],
        ["原生媒体生成（图像、视频、音乐）", "否", "是"],
        ["智能体、文档检索、多步骤工作流", "否", "是"],
        ["云端服务商（使用你自己的密钥）", "可选", `支持主流服务商，包括 ${CN_PROVIDERS}`],
        ["开源", "是", "是"],
        ["可视化画布", "否", "是"],
      ],
    },
    {
      kind: "text",
      id: "when-jan",
      title: "什么时候 Jan 更合适",
      body: [
        "Jan 把一件事做得专注而开放：与本地模型进行私密、离线优先的聊天，界面像一个本地的 ChatGPT。如果这正是你想要的，Jan 是一个出色而专注的选择，并且完全开源。",
        "NodeTool 的范围更广。它同样通过 Ollama、MLX 和 llama.cpp 运行这些本地模型，但把它们放在可视化画布上，与原生的图像、视频和音乐生成、智能体和文档检索放在一起，所以本地模型可以驱动整个工作流，而不只是一个聊天窗口。它也是智能体优先的：描述工作流，智能体就会搭建、运行并修复出错的部分。两者都是开源的，区别在于范围。",
      ],
    },
  ],
  faq: {
    heading: "常见问题",
    items: [
      {
        question: "NodeTool 和 Jan 有什么区别？",
        answer:
          "Jan 是开源、离线优先的桌面应用，专注于与本地语言模型聊天。NodeTool 是开源（AGPL-3.0）的可视化画布，同样能运行本地模型，此外还能生成图像、视频和音乐，并围绕这些模型搭建智能体和文档检索工作流。",
      },
      {
        question: "NodeTool 和 Jan 都是开源的吗？",
        answer:
          "是。Jan 开源且离线优先。NodeTool 以 AGPL-3.0 开源，作为桌面应用运行在 macOS、Windows 和 Linux 上，支持本地模型，也可以使用你自己的密钥连接云端服务商。",
      },
      {
        question: "NodeTool 能像 Jan 一样完全离线运行吗？",
        answer:
          "NodeTool 可以通过 Ollama、MLX 和 llama.cpp 运行本地模型，完成离线的语言模型和媒体工作。云端服务商节点需要联网，但哪些模型在本地、哪些在云端，由你选择。",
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
    title: "让本地模型走出聊天窗口。",
    body: "下载 Studio，围绕你的本地和云端模型搭建工作流。",
  },
};
