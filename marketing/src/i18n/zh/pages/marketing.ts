import type { LocalizedPageContent } from "@/i18n/content";

/** Translates /marketing (app/marketing/page.tsx, data/marketingPage.ts). */
export const marketing: LocalizedPageContent = {
  route: "/marketing",
  name: "广告营销",
  title: "AI 广告制作 | 开源 AI 广告软件 · NodeTool",
  description:
    "NodeTool 是开源的 AI 广告软件。给智能体一张产品图和一份简报，它会为广告画故事板，用你的服务商密钥渲染静帧和片段，并剪成一条你可以编辑的时间线。",
  hero: {
    kicker: "广告与营销",
    h1: "用 AI 做广告。",
    lead: "NodeTool 是开源的 AI 广告软件。给智能体一张产品图和一份简报，它会为广告画故事板，用你的服务商密钥渲染静帧和片段，并剪成一条你可以编辑的时间线。",
    note: "{adCount} 个可以打开和编辑的示例广告 · 在你的密钥上运行 Flux、Veo、可灵和 Seedance",
    secondary: { label: "浏览广告模板库", href: "/ad-library" },
  },
  sections: [
    {
      kind: "catalog",
      id: "ads",
      title: "选一个视频广告模板。全部 {adCount} 个都从可编辑的 NodeTool 时间线渲染。",
      intro: "每个模板都有节拍、时长和文案字数限制。打开一个逐拍查看，再在 NodeTool 里用你的图片、标志和文案做出来。品牌、文案和数字都是虚构的。",
      source: "adLibrary",
    },
    {
      kind: "cards",
      id: "more",
      title: "给广告团队的更多内容",
      cards: [
        { title: "示例故事板", body: "完成的广告片，以及构成它们的每一个镜头。", link: { label: "打开", href: "/storyboards" } },
        { title: "分步教程", body: "营销套件、UGC 视频、产品广告片和产品目录图，一步一步来。", link: { label: "打开", href: "/recipes" } },
      ],
    },
  ],
  faq: {
    heading: "AI 广告创意：常见问题",
    items: [
      {
        question: "AI 能把产品照片变成视频广告吗？",
        answer:
          "能。在 NodeTool 中，你用产品照片把产品保存为实体，写一份简报，智能体会为广告画故事板。每个镜头先用你选的图像模型渲染静帧，再用视频模型渲染片段，“创建时间线”把它们组装成可以修剪和导出的剪辑。发布前请把生成的产品和真实产品对比。",
      },
      {
        question: "怎样为一支广告做 9:16、4:5 和 1:1 版本？",
        answer:
          "时间线菜单中的“改编尺寸”会用同样的素材为每种目标尺寸（9:16、1:1、4:5）生成新的序列，原剪辑保持不变。你可以选择居中裁切，或跟随被追踪主体重新构图，并设置安全边距。",
      },
      {
        question: "能把一支广告复用到产品目录中的其他产品吗？",
        answer:
          "能。Per-SKU Ad Factory 模板用 Recast Storyboard 节点把一个已通过的故事板复制到另一件产品上。提示词没有变化的画面都会保留，只有出现产品的镜头会重新渲染。",
      },
      {
        question: "在 NodeTool 中做 AI 广告创意要花多少钱？",
        answer: "NodeTool 免费开源。渲染使用你自己的服务商密钥，按服务商价格付费，确认前渲染对话框会显示预估价格。",
      },
      {
        question: "NodeTool 不能为广告主做什么？",
        answer:
          "它没有 AI 虚拟主播素材库，不预测广告效果，也不发布到广告平台。它制作创意：静帧、片段和一条可编辑的时间线，由你导出并自行上传。",
      },
    ],
  },
  closing: {
    title: "用模板做你的下一条广告。",
    body: "下载免费开源的工作室，支持 macOS、Windows 和 Linux，然后把任意广告模板作为小应用打开。",
  },
};
