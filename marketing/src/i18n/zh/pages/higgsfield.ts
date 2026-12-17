import type { LocalizedPageContent } from "@/i18n/content";

/**
 * Translates /alternatives/higgsfield (competitorEntries.ts, the comparison
 * template with the AI filmmaking visuals and the preset map). Left out, as
 * on the Japanese page, because they carry prices: the credit-cost table, the
 * plan prices in the table and the "Is NodeTool cheaper" answer. Also left
 * out: the stage screenshots, the Camera Move starter card, the links of the
 * preset map (template pages are English) and the related list.
 */
export const higgsfield: LocalizedPageContent = {
  route: "/alternatives/higgsfield",
  name: "对比 Higgsfield",
  title: "Higgsfield 替代方案：可编辑的 AI 视频工作流 | NodeTool",
  description:
    "在 AI 视频制作上对比 Higgsfield 和 NodeTool：Cinema Studio 加托管积分，还是使用你自己的服务商账号、可编辑的工作流。",
  hero: {
    kicker: "Higgsfield 替代方案",
    h1: "用你自己的密钥运行，开源的 Higgsfield 替代方案。",
    lead: "每一种运镜、角色工作流、口型同步和广告模板，都配有多轨道时间线和本地模型。按服务商的价格付费，余额不会过期。",
    note: "开源 · 桌面端、自行托管、Cloud 内测 · 使用你自己的服务商账号",
    secondary: { label: "与 Higgsfield 逐项对比", href: "#compare" },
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
      title: "NodeTool 与 Higgsfield",
      intro:
        "Higgsfield 是用于 AI 视频、角色和广告的托管式预设工作室。NodeTool 是面向图像、视频、音频和文本工作流的开源创作工作区，带有智能体，可以在桌面运行或自行托管，使用你自己的服务商账号。",
      head: ["功能", "Higgsfield", "NodeTool"],
      rows: [
        ["许可与源代码", "专有 SaaS", "在 GitHub 上以 AGPL-3.0 开源"],
        ["运行位置", "仅限浏览器（Higgsfield 云端）", "macOS、Windows、Linux 桌面端，Docker 自行托管，或 Cloud 内测"],
        ["计费与结转", "按月订阅。未用完的积分每月作废", "应用免费。按调用向服务商支付公布价格，没有有效期"],
        ["视频模型", "Veo 3.1、Kling 3.0、Seedance 2.0、Wan 2.6", "同样的模型，另有 Sora 2、Runway Gen-4、Luma Ray、Hailuo、Pika、LTX-2 和 Higgsfield API"],
        ["本地和离线模型", "否", "Ollama、llama.cpp、MLX、Flux、SD.cpp、whisper.cpp、Wan 2.2、ComfyUI"],
        ["运镜预设", "Cinema Studio（70 多个预设）", "Camera Move 模板，以及共享 30 种运镜的故事板词汇"],
        ["角色一致性", "Soul ID（3 至 5 张参考照片）", "Train a Character、Character in Any Scene 和故事板实体"],
        ["口型同步与配音", "Lipsync Studio", "Talking Avatar、Lip-sync a Clip 和 5 种语言的配音模板"],
        ["商品链接生成广告", "Marketing Studio 和 UGC Builder", "Product URL to UGC Ad、CGI Commercial 和 50 Ad Variants Overnight"],
        ["时间线编辑器", "单个片段的裁剪", "视频、音频、文字和音效的多轨道时间线，带关键帧曲线"],
        ["批量与自动化", "服务条款禁止自动化使用。MCP 和 CLI 会消耗积分", "ForEach 批处理节点、CLI 运行器、REST/WebSocket API，以及一条命令即可接入的 MCP"],
      ],
      note: "Higgsfield 的价格请见 higgsfield.ai/pricing。NodeTool 的费用见价格页面。",
    },
    {
      kind: "table",
      id: "presets",
      title: "Higgsfield 预设与 NodeTool 模板",
      intro: "对应 Higgsfield 常用预设的 NodeTool 模板。每个模板都以可编辑的图打开。",
      head: ["Higgsfield 预设", "NodeTool 模板"],
      rows: [
        ["Cinema Studio 运镜", "Camera Move"],
        ["Cinema Studio 多角度测试", "Camera Move Contact Sheet"],
        ["Cinema Studio 镜头与胶片设置", "Lens and Look"],
        ["VFX 与动态效果", "Effects Gallery"],
        ["Soul ID 角色创建", "Train a Character"],
        ["Soul ID 角色镜头", "Character in Any Scene"],
        ["角色的多镜头序列", "Consistent Cast Storyboard"],
        ["Marketing Studio 链接生成 UGC", "Product URL to UGC Ad"],
        ["Marketing Studio CGI 产品图", "Product URL to CGI Commercial"],
        ["营销活动广告批量生成", "50 Ad Variants Overnight"],
        ["Lipsync Studio 说话的肖像", "Talking Avatar from a Photo and a Script"],
        ["Lipsync Studio 多语言配音", "Dub a Video into 5 Languages"],
      ],
    },
    {
      kind: "text",
      id: "when-higgsfield",
      title: "什么时候 Higgsfield 更合适",
      body: [
        "Higgsfield 为快速制作单个片段而生：选一个 Cinema Studio 预设，花掉订阅积分，下载 MP4。它在 Pro 方案里还对 Nano Banana Pro 和 Kling 3.0 提供补贴。",
        "NodeTool 为想自己掌握整条流水线的创作者和制作团队而生。每一种运镜、角色设定表、口型同步和商品链接生成广告的模板，都以可编辑的图打开，可以批量套用到 50 个 SKU、在多轨道时间线上剪辑，或在本地以零成本运行。你也不必在他们的模型和你的工作流之间二选一：NodeTool 自带 Higgsfield 服务商包，涵盖 80 个 Higgsfield API 端点（包括 Soul 2 和 Cinema Studio），可以在 NodeTool 的图里调用 Higgsfield，与 fal、Replicate、OpenAI 和本地模型并用。",
      ],
      links: [{ label: "查看价格", href: "/pricing" }],
    },
  ],
  faq: {
    heading: "常见问题",
    items: [
      {
        question: "还能在 NodeTool 里使用 Higgsfield 的 Soul 和 Cinema Studio 模型吗？",
        answer:
          "可以。NodeTool 包含官方的 Higgsfield 服务商包（@nodetool-ai/higgsfield-nodes），封装了 80 个 Higgsfield API 端点，包括 Soul 2、Cinema Studio、动作迁移和 Marketing Studio Image。在 Studio 里连接你的 Higgsfield API 密钥，就可以把这些节点直接接入更大的故事板、批处理循环或时间线。",
      },
      {
        question: "Higgsfield 和 NodeTool 的自动化有什么不同？",
        answer:
          "Higgsfield 提供 REST API、MCP 和 CLI，都按每次生成消耗积分计费（网站上的“Unlimited”促销不适用于 API、MCP 和 CLI 调用），而且服务条款禁止在网页应用上使用自动化机器人或抓取。NodeTool 采用 AGPL-3.0 许可，为自动化而设计：用 ForEach 节点运行批处理，用 nodetool CLI 在无界面模式下执行工作流，或用 nodetool-mcp install 接入 Claude Code 和 Codex。",
      },
      {
        question: "NodeTool 和 Higgsfield 有关联吗？",
        answer:
          "没有。Higgsfield、Cinema Studio 和 Soul 是 Higgsfield AI Inc. 的商标。NodeTool 是独立的开源项目，与 Higgsfield AI Inc. 没有关联，也未获得其认可。",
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
    title: "打开 Camera Move 模板，检查每一个节点。",
    body: "下载适用于 macOS、Windows 或 Linux 的 Studio，连接你的服务商密钥或本地模型，运行第一个镜头。",
  },
};
