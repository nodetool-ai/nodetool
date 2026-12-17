---
title: "2026 年 AI 角色一致性：Seedream、Kling 4"
description: "让同一张脸出现在每张图和每段视频里：参考图、固定描述语、用 Seedream 4.5 和 5.0 Edit 出静帧、用 Kling 4.0 或 Seedance 2.5 出视频。"
headline: "如何让 AI 角色在图像和视频中保持一致"
excerpt: "角色一致来自两样只需固定一次、到处复用的东西：一张参考图，以及逐字粘贴进每条提示词的描述语。本文讲怎么做出这两样，以及哪些 Seedream、Kling、Seedance 和 Veo 模型支持它们。"
source: 2026-12-06
---

要让 AI 角色保持一致，每次生成都向支持参考图的模型发送同一张参考图和同一句描述语。出静帧时，Seedream 4.5 Edit 以及 Seedream 5.0 Lite 和 Pro Edit 都最多接受 10 张参考图，每张 0.035 到 0.04 美元。出视频时，使用参考图生视频模型，例如 Kling 4.0、Seedance 2.5 或 Veo 3.1。

| 任务 | 模型 | 参考图 | 美元 |
| :--- | :--- | :--- | ---: |
| 静帧，最便宜 | Seedream 5.0 Flash Edit (kie) | 最多 10 张图像 | 每张 0.016 |
| 静帧，默认 | Seedream 5.0 Lite Edit (fal) | 最多 10 张图像 | 每张 0.035 |
| 静帧，用一张照片生成角色 | Ideogram Character (fal) | 1 张角色图像 | 每张 0.05 |
| 视频，最便宜 | Wan 3.0 Reference (AtlasCloud) | 最多 10 张图像 | 每秒 0.04 |
| 视频，命名角色 | Kling 4.0 Reference (AtlasCloud) | 10 张图像，7 个元素 | 每秒 0.11 |
| 视频，参考最多 | Seedance 2.5 Reference (AtlasCloud) | 最多 50 个参考 | 每秒 0.134 |

价格为服务商的标价，来自 NodeTool 内置的目录（GenSpend，截至 2026 年 11 月 30 日，价格来自 genspend.io，另加 fal 和 kie 自己的目录）。NodeTool 把这一对内容存为一个**实体**：一个有名字的图像资产，带有一句会逐字粘贴进每条相关提示词的描述语，以及一张会随请求发给每个支持参考图的模型的参考图。下面的步骤会做出一个好用的实体，并把它带过静帧、[故事板](/storyboards)和视频。

## 角色为什么会漂移

文生图模型从没见过你的角色，而“三十来岁、留红色短发的女人”能匹配上百万张脸。三个习惯会让情况更糟：每个镜头用不同的措辞描述角色，把服装写进身份描述，导致换一套衣服脸也跟着变，以及直接从文字跳到视频，每段片段都会选出一个新演员。解决办法是不再描述角色，而是引用角色。

## 第 1 步：制作参考图板

参考图板是一张图像，在纯色背景上展示角色的多个角度。它比单张肖像给模型提供更多的脸部和身体信息。

在 NodeTool 中打开 **Entities** 库，选择 **Add entity**。选 **Character**，填写名称和描述语，然后选择 **Generate with AI** 生成参考图。角色提供三种视图：**Full body**、**Portrait** 和 **Character sheet**。选 **Character sheet**，选一个图像模型，多生成几张，直到出现你想要的那张脸。

接受之前，检查每个分格里是不是同一张脸，光线和背景是否中性，整个人物是否都在画面内。之后的每个镜头都会继承这张图。

对于产品，对应的做法是用 **Prop** 实体，选 **Turnaround sheet** 视图。对于需要在六个镜头里保持同一条街的场景，使用 **Location** 实体和 **Location sheet**。

## 第 2 步：写描述语

描述语是 NodeTool 逐字粘贴进每条使用该实体的提示词的那一句话。每次生成都会在 `Consistency references:` 标题下看到它：

```
Consistency references:
- Mara: a woman in her thirties, pale freckled skin, green eyes, short copper-red hair cut just below the ears, slim build, small silver hoop in the left ear
```

只写稳定的视觉特征：脸、皮肤、眼睛、头发、体型和永久性标记。服装、情绪和动作留给镜头提示词，而且一旦用上，就不要再改动这句话的措辞。

## 第 3 步：用参考图生成静帧

现在每条场景提示词只描述场景：“Mara 在雨水划过的夜间公交站，手里拿着纸咖啡杯，低头看向街道。”NodeTool 会加上描述语并发送参考图。

支持静帧参考图的模型：

| 模型 | 服务商 | 参考图 | 每张图美元 |
| :--- | :--- | :--- | ---: |
| Seedream 5.0 Flash Edit | kie | 最多 10 张图像 | 0.016 |
| Seedream 5.0 Lite Edit | fal | 最多 10 张图像 | 0.035 |
| Seedream 5.0 Pro Edit | AtlasCloud | 最多 10 张图像 | 0.036 |
| Seedream 4.5 Edit | fal | 最多 10 张图像 | 0.04 |
| FLUX Kontext Pro Multi | fal | 多张图像 | 0.04 |
| Ideogram Character | fal | 1 张角色图像，外加蒙版 | 0.05 |
| Nano Banana Pro Edit | fal | 多张图像 | 0.15 |
| GPT Image 2 Edit | fal | 最多 16 张图像 | 服务商费率 |

通用的 **Image To Image** 节点（`nodetool.image.ImageToImage`）可以运行其中任何一个，并把额外的图像作为参考图传入。在图中，**Apply Entities** 节点（`nodetool.creative.ApplyEntities`）接收你的提示词和实体，输出最终的 `prompt` 以及要接到图像节点上的 `reference_images`。在聊天或 Prompt 节点里，输入 `@` 并选择实体，它的描述语和参考图就会一起带上。

### 哪些 Seedream 模型能保持角色一致？

是编辑端点，而不是普通的文生图。Seedream 4、4.5 和 5.0（Flash、Lite 和 Pro）都有编辑或图生图节点，最多接受 10 张输入图像。把角色图板放在第一位，并在提示词里描述新场景。Seedream 5.0 Pro 面向区域精确编辑，只改一个元素而保留其余部分，例如在同一张脸上换一套新衣服。文生图端点不接受参考图，所以无法固定一张脸。各服务商的路线见 [Seedream 模型页](/models/seedream)。

## 第 4 步：把角色放进故事板

超过几张静帧时，使用[故事板](/storyboards)。在 **Board settings** 下，**Entities** 字段把一组演员固定到画板上。角色和道具会应用到提到它们的镜头，每个镜头的 **Edit** 视图可以选择包含或排除它们。每个关键帧都会得到演员的参考图，某个镜头里脸漂了，只需重新生成一次，不用重做整块画板。

[Storyboard to Trailer 配方](/recipes/storyboard-to-trailer)展示了用一个角色、两个场景和一个道具选角的步骤。

## 第 5 步：用参考图生视频做动画

用图生视频为第 3 步的关键帧做动画，模型只拿到第一帧，所以一个转身又转回来的角色可能带着另一张脸回来。参考图生视频模型会用参考图约束整段片段。NodeTool 故事板片段有一个 `reference` 渲染模式，会把每个已应用实体的参考图传给模型。

| 模型 | 服务商 | 参考图 | 每秒美元 |
| :--- | :--- | :--- | ---: |
| MiniMax H3 Reference | AtlasCloud | 最多 9 张图像 | 0.038 |
| Wan 3.0 Reference | AtlasCloud | 最多 10 张图像 | 0.04 |
| Kling 4.0 Reference | AtlasCloud | 10 张图像，7 个命名元素 | 0.11 |
| Gemini Omni Flash Reference | fal | 最多 10 张图像，带音频 | 0.13 |
| Seedance 2.5 Reference | AtlasCloud | 最多 50 个参考，带音频 | 0.134 |
| Kling O3 Pro Reference | fal | 图像和元素 | 0.14 |
| Veo 3.1 Reference | AtlasCloud | 多张图像，带音频 | 0.20 |

通用的 **Reference To Video** 节点（`nodetool.video.ReferenceToVideo`）接收一个有序的图像和视频参考列表，并让你选择模型。顺序很重要：把角色放在第一位。Kling 4.0 还允许你命名最多 7 个元素，并在提示词中以 @Element1、@Element2 引用，这样同一镜头里的两个角色不会混淆。[UGC Product Video 配方](/recipes/ugc-product-video)使用 Seedance 2.5，把创作者作为图像 1，产品作为图像 2，[原生音频 UGC 推荐视频模板](/templates/generate-a-native-audio-ugc-testimonial)则用同一个节点加上一段语音。

## 第 6 步：处理状态变化

角色被雨淋湿、换上西装或老了十岁，对模型来说就是另一张参考图。为每个状态做一个单独的实体：“Mara, wet”，有自己的图板，描述语里加上“hair wet and flattened”。基础特征逐字保留，这样脸保持不变，只有变化的部分是新的。

不要用文字描述衣服上的标志，那会诱使模型自己编一个。把标志放在参考图板上，或者把它做成道具实体。

## 一个一致角色要花多少钱

| 任务 | 方案 | 合计 |
| :--- | :--- | ---: |
| 参考图板 | 在 fal 上用 Nano Banana Pro 试 4 次 | $0.60 |
| 12 张场景静帧 | 在 fal 上 12 × Seedream 5.0 Lite Edit，另加 4 次重试 | $0.56 |
| 6 段 5 秒片段 | 在 AtlasCloud 上用 Kling 4.0 参考图生视频，共 30 秒 | $3.30 |
| **合计** | | **$4.46** |

参考图板是最便宜的一项，却决定后面的一切能否成功。把重试次数花在这里。

## FAQ

### 如何让同一个 AI 角色出现在多张图像中？

每次生成都给同一张参考图和同一句描述语。先生成一次角色图板，写一句稳定视觉特征的描述语，再使用支持参考图的图像模型，例如 Seedream 5.0 Lite Edit、Seedream 4.5 Edit 或 Nano Banana Pro Edit。在 NodeTool 中，把这一对保存为角色实体，两者就会自动应用。

### 哪些 Seedream 工具能让角色在多张图像间保持一致？

Seedream 的编辑端点：Seedream 4 Edit、4.5 Edit，以及 5.0 Flash、Lite 和 Pro 的图生图。每个都最多接受 10 张参考图，所以角色图板会随每条场景提示词一起送入。Seedream 5.0 Lite Edit 在 fal 上每张 0.035 美元。

### 什么是角色参考图板？

一张展示角色多个角度的图像，通常是正面、侧面和背面，背景为纯色。它比单张肖像给模型提供更多角色的脸部和身体信息。NodeTool 的实体库用 Character sheet 视图来生成它。

### 哪个 AI 视频模型的角色一致性最好？

使用参考图生视频模型，而不是单纯的文生视频。Kling 4.0、Seedance 2.5、Wan 3.0、MiniMax H3 和 Veo 3.1 都有参考模式，用你提供的图像约束整段片段。Seedance 2.5 接受的参考最多（最多 50 个）。在 AtlasCloud 上，Kling 4.0 每秒 0.11 美元，Wan 3.0 每秒 0.04 美元。

### 可以把真人用作角色吗？

只有在本人同意、且符合模型服务商条款的前提下才可以。基于参考图的模型能生成逼真的肖像，所以请取得书面许可，并在发布时标注生成的画面。

## Read next

- [Storyboard to Trailer 配方](/recipes/storyboard-to-trailer) — 选好角色和场景，然后渲染镜头。
- [UGC Product Video 配方](/recipes/ugc-product-video) — 用创作者和产品做参考图生视频。
- [图生视频](/tasks/image-to-video) — 所有能让静帧动起来的模型。
- [2026 年最好的 AI 视频模型](/blog/best-ai-video-models) — 哪个视频模型适合哪种任务。
