---
title: "Consistent AI characters in 2026: Seedream, Kling 4"
description: "Keep one face across every image and clip: a reference sheet, a fixed descriptor, Seedream 4.5 and 5.0 Edit for stills, Kling 4.0 or Seedance 2.5 for video."
headline: "How to keep an AI character consistent across images and video"
excerpt: "A consistent character comes from two things you fix once and reuse everywhere: a reference image and a descriptor pasted verbatim into every prompt. Here is how to make both, and which Seedream, Kling, Seedance and Veo models take them."
tag: Guide
date: 2026-10-08
updated: 2026-12-06
author: "The NodeTool team"
accent: rose
ogImage: screen_storyboard.png
priority: 0.7
changeFrequency: monthly
---

To keep an AI character consistent, send the same reference image and the same one-sentence descriptor with every generation, to a model that accepts reference images. For stills, Seedream 4.5 Edit and Seedream 5.0 Lite and Pro Edit each take up to 10 reference images for $0.035 to $0.04 an image. For video, use a reference-to-video model such as Kling 4.0, Seedance 2.5 or Veo 3.1.

| Job | Model | References | USD |
| :--- | :--- | :--- | ---: |
| Stills, cheapest | Seedream 5.0 Flash Edit (kie) | Up to 10 images | 0.016 per image |
| Stills, default | Seedream 5.0 Lite Edit (fal) | Up to 10 images | 0.035 per image |
| Stills, character from one photo | Ideogram Character (fal) | 1 character image | 0.05 per image |
| Video, cheapest | Wan 3.0 Reference (AtlasCloud) | Up to 10 images | 0.04 per second |
| Video, named characters | Kling 4.0 Reference (AtlasCloud) | 10 images, 7 elements | 0.11 per second |
| Video, most references | Seedance 2.5 Reference (AtlasCloud) | Up to 50 references | 0.134 per second |

Prices are provider list prices from the catalogs NodeTool ships (GenSpend as of 30 November 2026, prices via genspend.io, plus fal's and kie's own catalogs). NodeTool stores the pair as an **entity**: a named image asset with a descriptor that is pasted verbatim into every prompt that uses it, and a reference image that goes along to every model that accepts one. The steps below build a good one and carry it through stills, a [storyboard](/storyboards) and video.

## Why characters drift

A text-to-image model has never seen your character, and "a woman in her thirties with short red hair" matches millions of faces. Three habits make it worse: describing the character in different words per shot, putting the outfit in the identity so a new costume changes the face too, and going straight from text to video, where each clip casts a new actor. The fix is to stop describing the character and start referencing them.

## Step 1: make a reference sheet

A reference sheet is one image with the character from several angles on a plain background. It gives a model more of the face and body than a single portrait does.

In NodeTool, open the **Entities** library and choose **Add entity**. Pick **Character**, give it a name and a descriptor, then choose **Generate with AI** for the reference. A character offers three views: **Full body**, **Portrait** and **Character sheet**. Pick **Character sheet**, choose an image model, and generate a few until one has the face you want.

Before you accept one, check that every panel shows the same face, that the lighting and background are neutral, and that the full figure is in frame. Every later shot inherits this image.

For a product, the equivalent is a **Prop** entity with a **Turnaround sheet** view. For a place that should be the same street across six cuts, use a **Location** entity with a **Location sheet**.

## Step 2: write the descriptor

The descriptor is the sentence NodeTool pastes verbatim into every prompt that uses the entity. Every generation sees it under a `Consistency references:` heading:

```
Consistency references:
- Mara: a woman in her thirties, pale freckled skin, green eyes, short copper-red hair cut just below the ears, slim build, small silver hoop in the left ear
```

Keep it to stable visual traits: face, skin, eyes, hair, build and permanent marks. Leave wardrobe, mood and action to the shot prompt, and never reword the sentence once you use it.

## Step 3: generate stills with references

Now each scene prompt only describes the scene: "Mara at a rain-streaked bus stop at night, holding a paper coffee cup, looking down the street." NodeTool adds the descriptor and sends the reference image.

Models that accept reference images for stills:

| Model | Provider | References | USD per image |
| :--- | :--- | :--- | ---: |
| Seedream 5.0 Flash Edit | kie | Up to 10 images | 0.016 |
| Seedream 5.0 Lite Edit | fal | Up to 10 images | 0.035 |
| Seedream 5.0 Pro Edit | AtlasCloud | Up to 10 images | 0.036 |
| Seedream 4.5 Edit | fal | Up to 10 images | 0.04 |
| FLUX Kontext Pro Multi | fal | Several images | 0.04 |
| Ideogram Character | fal | 1 character image, plus a mask | 0.05 |
| Nano Banana Pro Edit | fal | Several images | 0.15 |
| GPT Image 2 Edit | fal | Up to 16 images | provider rate |

The generic **Image To Image** node (`nodetool.image.ImageToImage`) runs any of these and passes its extra images as references. In a graph, the **Apply Entities** node (`nodetool.creative.ApplyEntities`) takes your prompt and entities and outputs the finished `prompt` and the `reference_images` to wire into the image node. In chat or in a Prompt node, type `@` and pick the entity, and its descriptor and reference come along.

### Which Seedream models keep a character consistent?

The edit endpoints, not plain text-to-image. Seedream 4, 4.5 and 5.0 (Flash, Lite and Pro) each have an edit or image-to-image node that takes up to 10 input images. Put the character sheet first and describe the new scene in the prompt. Seedream 5.0 Pro is built for region-precise edits that change one element and keep the rest, such as a new outfit on the same face. The text-to-image endpoints take no reference, so they cannot hold a face. See the [Seedream model page](/models/seedream) for every provider route.

## Step 4: put the character in a storyboard

For more than a few stills, use a [storyboard](/storyboards). Under **Board settings**, the **Entities** field pins a cast to the board. Characters and props apply to shots that name them, and each shot's **Edit** view lets you include or exclude them. Every keyframe gets the cast's references, and a face that drifts in one shot is one regeneration, not a new board.

The [Storyboard to Trailer recipe](/recipes/storyboard-to-trailer) shows the casting step with a character, two locations and a prop.

## Step 5: animate with reference-to-video

Animating a keyframe from Step 3 with image-to-video gives the model only the first frame, so a character who turns away and back can return with a different face. A reference-to-video model conditions the whole clip on the reference images. NodeTool's storyboard clips have a `reference` render mode that passes every applied entity's reference images to the model.

| Model | Provider | References | USD per second |
| :--- | :--- | :--- | ---: |
| MiniMax H3 Reference | AtlasCloud | Up to 9 images | 0.038 |
| Wan 3.0 Reference | AtlasCloud | Up to 10 images | 0.04 |
| Kling 4.0 Reference | AtlasCloud | 10 images, 7 named elements | 0.11 |
| Gemini Omni Flash Reference | fal | Up to 10 images, with audio | 0.13 |
| Seedance 2.5 Reference | AtlasCloud | Up to 50 references, with audio | 0.134 |
| Kling O3 Pro Reference | fal | Images and elements | 0.14 |
| Veo 3.1 Reference | AtlasCloud | Several images, with audio | 0.20 |

The generic **Reference To Video** node (`nodetool.video.ReferenceToVideo`) takes an ordered list of image and video references and lets you pick the model. Order matters: put the character first. Kling 4.0 also lets you name up to 7 elements and cite them in the prompt as @Element1, @Element2, so two characters in one shot stay apart. The [UGC Product Video recipe](/recipes/ugc-product-video) uses Seedance 2.5 with the creator as image 1 and the product as image 2, and the [native-audio testimonial template](/templates/generate-a-native-audio-ugc-testimonial) runs the same node with a voice.

## Step 6: handle changes of state

A character who gets soaked in the rain, changes into a suit or ages ten years is, for the model, a different reference. Make a second entity for each state: "Mara, wet" with its own sheet and a descriptor that adds "hair wet and flattened". Keep the base traits word for word, so the face stays the same and only the change is new.

Don't describe logos on clothing in words, which invites the model to invent one. Put the logo on the reference sheet, or make it a prop entity.

## What a consistent character costs

| Job | Plan | Total |
| :--- | :--- | ---: |
| Reference sheet | 4 tries on Nano Banana Pro on fal | $0.60 |
| 12 scene stills | 12 × Seedream 5.0 Lite Edit on fal, plus 4 retries | $0.56 |
| 6 clips of 5 s | Kling 4.0 reference-to-video on AtlasCloud, 30 s total | $3.30 |
| **Total** | | **$4.46** |

The reference sheet is the cheapest line and the one that decides whether the rest works. Spend your retries there.

## FAQ

### How do I make the same AI character appear in multiple images?

Give every generation the same reference image and the same descriptor. Generate a character sheet once, write one sentence of stable visual traits, and use an image model that accepts reference images, such as Seedream 5.0 Lite Edit, Seedream 4.5 Edit or Nano Banana Pro Edit. In NodeTool, saving the pair as a character entity applies both automatically.

### Which Seedream tools keep a character consistent across images?

The Seedream edit endpoints: Seedream 4 Edit, 4.5 Edit, and 5.0 Flash, Lite and Pro image-to-image. Each takes up to 10 reference images, so the character sheet goes in with every scene prompt. Seedream 5.0 Lite Edit is $0.035 per image on fal.

### What is a character reference sheet?

One image of the character from several angles, usually front, side and back, on a plain background. It gives the model more of the character's face and body than a single portrait. NodeTool's entity library generates one with the Character sheet view.

### Which AI video model keeps characters most consistent?

Use a reference-to-video model rather than plain text-to-video. Kling 4.0, Seedance 2.5, Wan 3.0, MiniMax H3 and Veo 3.1 all have reference modes that condition the whole clip on images you supply. Seedance 2.5 takes the most references (up to 50). Kling 4.0 is $0.11 per second and Wan 3.0 $0.04 per second on AtlasCloud.

### Can I use a real person as a character?

Only with that person's consent, and within the model provider's terms. Reference-driven models can produce convincing likenesses, so get permission in writing and label generated footage where it will be published.

## Read next

- [Storyboard to Trailer recipe](/recipes/storyboard-to-trailer) — Cast a character and places, then render the shots.
- [UGC Product Video recipe](/recipes/ugc-product-video) — Reference-to-video with a creator and a product.
- [Image to video](/tasks/image-to-video) — Every model that animates a still.
- [Best AI video models in 2026](/blog/best-ai-video-models) — Which video model fits each job.
