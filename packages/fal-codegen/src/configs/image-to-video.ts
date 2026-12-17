import type { ModuleConfig } from "../types.js";

export const config: ModuleConfig = {
  configs: {
    "alibaba/happy-wan/image-to-video": {
      className: "HappyWanImageToVideo",
      docstring:
        "Happy Wan generates video from a first frame, a last frame, or both, guided by a text prompt, with optional audio and configurable duration and resolution.",
      tags: ["image-to-video", "alibaba", "video", "happy-wan"]
    },

    "alibaba/happy-wan/prime/image-to-video": {
      className: "HappyWanPrimeImageToVideo",
      docstring:
        "HappyWan Prime generates video from a first frame, a last frame, or both, guided by a text prompt, with optional audio and configurable duration and resolution.",
      tags: ["image-to-video", "alibaba", "video", "happy-wan"]
    },

    "alibaba/happy-wan/prime/reference-to-video": {
      className: "HappyWanPrimeReferenceToVideo",
      docstring:
        "HappyWan Prime generates video from reference images, videos, and audio guided by a text prompt, with optional output audio and configurable duration and resolution.",
      tags: [
        "image-to-video",
        "alibaba",
        "video",
        "reference-to-video",
        "happy-wan"
      ]
    },

    "alibaba/happy-wan/reference-to-video": {
      className: "HappyWanReferenceToVideo",
      docstring:
        "Happy Wan generates video from reference images, videos, and audio guided by a text prompt, with optional output audio and configurable duration and resolution.",
      tags: [
        "image-to-video",
        "alibaba",
        "video",
        "reference-to-video",
        "happy-wan"
      ]
    },

    "alibaba/happy-wan/us/prime/image-to-video": {
      className: "HappyWanUsPrimeImageToVideo",
      docstring:
        "HappyWan Prime US generates video from a first frame, a last frame, or both, guided by a text prompt, with optional audio and configurable duration and resolution.",
      tags: ["image-to-video", "alibaba", "video", "happy-wan"]
    },

    "alibaba/happy-wan/us/prime/reference-to-video": {
      className: "HappyWanUsPrimeReferenceToVideo",
      docstring:
        "HappyWan Prime US generates video from reference images, videos, and audio guided by a text prompt, with optional output audio and configurable duration and resolution.",
      tags: [
        "image-to-video",
        "alibaba",
        "video",
        "reference-to-video",
        "happy-wan"
      ]
    },

    "blackforestlabs/flux-3.1/image-to-video": {
      className: "Flux31ImageToVideo",
      docstring: "FLUX 3.1 Video is Black Forest Labs' newest video model.",
      tags: [
        "image-to-video",
        "blackforestlabs",
        "flux-31-video",
        "black-forest-labs",
        "4k"
      ]
    },

    "blackforestlabs/flux-3.1/reference-to-video": {
      className: "Flux31ReferenceToVideo",
      docstring: "FLUX 3.1 Video is Black Forest Labs' newest video model.",
      tags: [
        "image-to-video",
        "blackforestlabs",
        "flux-31-video",
        "black-forest-labs",
        "reference-to-video",
        "4k"
      ]
    },

    "bytedance/seedance-2.5/flash/image-to-video": {
      className: "Seedance25FlashImageToVideo",
      docstring:
        "Dreamina Seedance 2.5 Flash is the fast tier of Seedance 2.5.",
      tags: ["image-to-video", "bytedance", "stylized", "transform", "lipsync"]
    },

    "bytedance/seedance-2.5/flash/reference-to-video": {
      className: "Seedance25FlashReferenceToVideo",
      docstring:
        "Dreamina Seedance 2.5 Flash is the fast tier of Seedance 2.5.",
      tags: ["image-to-video", "bytedance", "stylized", "transform", "lipsync"]
    },

    "google/gemini-omni-flash/v1.2/image-to-video": {
      className: "GeminiOmniFlashV12ImageToVideo",
      docstring: "Gemini Omni Flash 1.2 is Google's multimodal video model.",
      tags: ["image-to-video", "google", "stylized", "transform", "lipsync"]
    },

    "google/gemini-omni-flash/v1.2/reference-to-video": {
      className: "GeminiOmniFlashV12ReferenceToVideo",
      docstring: "Gemini Omni Flash 1.2 is Google's multimodal video model.",
      tags: ["image-to-video", "google", "stylized", "transform", "lipsync"]
    },

    "heygen/avatar-6/image-to-video": {
      className: "HeygenAvatar6ImageToVideo",
      docstring:
        "HeyGen Avatar 6 animates a photo of a person into a talking video lip-synced to a supplied speech track, with the audio setting the video length.",
      tags: ["image-to-video", "heygen", "avatar", "talking-avatar", "lip-sync"]
    },

    "heygen/avatar-6/turbo/image-to-video": {
      className: "HeygenAvatar6TurboImageToVideo",
      docstring:
        "HeyGen Avatar 6 Turbo, the lower-cost tier, animates a photo of a person into a talking video lip-synced to a supplied speech track, with the audio setting the video length.",
      tags: [
        "image-to-video",
        "heygen",
        "avatar",
        "talking-avatar",
        "lip-sync",
        "turbo"
      ]
    },

    "kling/v4/flash/image-to-video": {
      className: "KlingV4FlashImageToVideo",
      docstring:
        "Kling 4.0 Flash animates a starting image into a 720p video, with optional text prompts and durations from 3 to 20 seconds.",
      tags: ["image-to-video", "kling", "v4", "flash", "audio"]
    },

    "meta/muse-video-2/image-to-video": {
      className: "MuseVideo2ImageToVideo",
      docstring:
        "Meta Muse Video 2 animates a start image into a 4 to 30 second 720p video with synchronized sound.",
      tags: ["image-to-video", "meta", "muse", "video", "audio"],
      useCases: [
        "Animate a still into a shot with sound",
        "Turn a generated keyframe into a clip",
        "Bring a product photo to life",
        "Start a scene from a storyboard frame",
        "Make a vertical clip from a portrait"
      ]
    },

    "meta/muse-video-2/reference-to-video": {
      className: "MuseVideo2ReferenceToVideo",
      docstring:
        "Meta Muse Video 2 generates video from up to 20 reference images and 5 voice or music clips, named @Image1 and @Audio1 in the prompt.",
      tags: ["reference-to-video", "meta", "muse", "video", "audio"],
      useCases: [
        "Keep a character consistent across shots",
        "Place a product in a generated scene",
        "Match a voice from a reference recording",
        "Build a scene from location and cast references",
        "Score a clip with a reference music track"
      ]
    },

    "minimax/h3-max-turbo/reference-to-video": {
      className: "MinimaxH3MaxTurboReferenceToVideo",
      docstring:
        "Generate video with synchronized audio from a prompt and image, video, or audio references with H3 Max Turbo, at 480p, 768p, or 1080p for up to 15 seconds.",
      tags: [
        "image-to-video",
        "minimax",
        "reference-to-video",
        "video-generation",
        "audio"
      ]
    },

    "pixverse/v6/max/image-to-video": {
      className: "PixverseV6MaxImageToVideo",
      docstring:
        "Generate videos from images with PixVerse V6 Max, with optional audio and multi-clip generation.",
      tags: ["image-to-video", "pixverse"]
    },

    "sand-ai/magi-2/image-to-video": {
      className: "Magi2ImageToVideo",
      docstring:
        "Animates a starting image into 1080p video with an optional ending frame, motion prompt, and synchronized audio.",
      tags: ["image-to-video", "sand-ai", "magi-2"]
    },

    "sand-ai/magi-2/reference-to-video": {
      className: "Magi2ReferenceToVideo",
      docstring:
        "Generates 1080p video guided by up to 10 reference images, 5 videos, and 5 audio clips, with optional synchronized audio and durations of 4–30 seconds.",
      tags: ["image-to-video", "sand-ai", "magi-2"]
    },

    "tbc/mischief-1/image-to-video": {
      className: "Mischief1ImageToVideo",
      docstring:
        "TBC mischief 1 is the world's first neuron-derived video model.",
      tags: ["image-to-video", "tbc", "video-generation", "mischief-1"]
    },

    "fal-ai/bytedance/seedance/v1/pro/image-to-video": {
      className: "SeedanceV1ProImageToVideo",
      docstring:
        "Seedance 1.0 Pro animates a start image into a 1080p video guided by a text prompt.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "seedance",
        "bytedance"
      ]
    },

    "fal-ai/decart/lucy-5b/image-to-video": {
      className: "Lucy5bImageToVideo",
      docstring:
        "Lucy 5B animates a start image into a short video guided by a text prompt.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "decart",
        "lucy"
      ]
    },

    "fal-ai/hunyuan-video-img2vid-lora": {
      className: "HunyuanVideoImg2VidLora",
      docstring:
        "Hunyuan Video animates a start image into a video with an image-to-video LoRA.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "hunyuan",
        "lora"
      ]
    },

    "fal-ai/minimax/hailuo-02/standard/image-to-video": {
      className: "MinimaxHailuo02StandardImageToVideo",
      docstring:
        "MiniMax Hailuo-02 Standard animates a start image into a 768p video guided by a text prompt.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "minimax",
        "hailuo"
      ]
    },

    "fal-ai/minimax/video-01/image-to-video": {
      className: "MinimaxVideo01ImageToVideo",
      docstring:
        "MiniMax Video-01 animates a start image into a video guided by a text prompt.",
      tags: ["video", "generation", "image-to-video", "img2vid", "minimax"]
    },

    "fal-ai/pixverse/v4.5/image-to-video": {
      className: "PixverseV45ImageToVideo",
      docstring:
        "PixVerse v4.5 animates a start image into a video guided by a text prompt.",
      tags: ["video", "generation", "image-to-video", "img2vid", "pixverse"]
    },

    "fal-ai/wan-i2v": {
      className: "WanI2V",
      docstring:
        "Wan 2.1 animates a start image into a video guided by a text prompt.",
      tags: ["video", "generation", "image-to-video", "img2vid", "wan"]
    },

    "fal-ai/wan-pro/image-to-video": {
      className: "WanProImageToVideo",
      docstring:
        "Wan Pro animates a start image into a 1080p video guided by a text prompt.",
      tags: ["video", "generation", "image-to-video", "img2vid", "wan"]
    },

    "kling/v4/image-to-video": {
      className: "KlingV4ImageToVideo",
      docstring:
        "Kling 4 animates a start image into a video guided by a text prompt.",
      tags: ["video", "generation", "image-to-video", "img2vid", "kling"]
    },

    "kling/v4/reference-to-video": {
      className: "KlingV4ReferenceToVideo",
      docstring:
        "Kling 4 generates video that keeps the subjects of reference images consistent.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "reference-to-video",
        "kling"
      ]
    },

    "blackforestlabs/flux-3-max/image-to-video": {
      className: "Flux3MaxImageToVideo",
      docstring:
        "FLUX 3 Max animates a start image into a video with the highest-quality FLUX 3 model.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "flux",
        "flux-3"
      ]
    },

    "blackforestlabs/flux-3-max/keyframes-to-video": {
      className: "Flux3MaxKeyframesToVideo",
      docstring:
        "FLUX 3 Max generates a video that passes through a sequence of keyframe images.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "keyframes",
        "flux",
        "flux-3"
      ]
    },

    "heygen/heygen-video/image-to-video": {
      className: "HeygenVideoImageToVideo",
      docstring: "HeyGen Video animates a start image into a video.",
      tags: ["video", "generation", "image-to-video", "img2vid", "heygen"]
    },

    "heygen/heygen-video/reference-to-video": {
      className: "HeygenVideoReferenceToVideo",
      docstring:
        "HeyGen Video generates video that keeps the subjects of reference images consistent.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "reference-to-video",
        "heygen"
      ]
    },

    "xai/grok-imagine-video/v1.5/lite/image-to-video": {
      className: "GrokImagineVideoV15LiteImageToVideo",
      docstring:
        "Grok Imagine Video 1.5 Lite animates an image into a video at lower cost.",
      tags: ["video", "generation", "image-to-video", "img2vid", "grok", "xai"]
    },

    "fal-ai/vidu/q4/image-to-video": {
      className: "ViduQ4ImageToVideo",
      docstring: "Vidu Q4 animates a start image into a video.",
      tags: ["video", "generation", "image-to-video", "img2vid", "vidu"]
    },

    "fal-ai/vidu/q4/reference-to-video": {
      className: "ViduQ4ReferenceToVideo",
      docstring:
        "Vidu Q4 generates video that keeps the subjects of reference images consistent.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "reference-to-video",
        "vidu"
      ]
    },

    "fal-ai/kandinsky6-pro/image-to-video": {
      className: "Kandinsky6ProImageToVideo",
      docstring: "Kandinsky 6 Pro animates a start image into a video.",
      tags: ["video", "generation", "image-to-video", "img2vid", "kandinsky"]
    },

    "fal-ai/kandinsky6-lite/image-to-video": {
      className: "Kandinsky6LiteImageToVideo",
      docstring:
        "Kandinsky 6 Lite animates a start image into a video at lower cost.",
      tags: ["video", "generation", "image-to-video", "img2vid", "kandinsky"]
    },

    "bytedance/omnihuman/v2": {
      className: "OmnihumanV2",
      docstring:
        "OmniHuman 2 animates a portrait into a talking or singing video driven by audio.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "avatar",
        "lipsync",
        "bytedance",
        "omnihuman"
      ]
    },

    "pixelcut/looping-video": {
      className: "PixelcutLoopingVideo",
      docstring:
        "Pixelcut Looping Video turns one product photo into a seamless 5 to 15 second loop with a locked camera, subtle ambient motion, or a 360 degree spin.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "pixelcut",
        "loop"
      ],
      useCases: [
        "Animate product photos for listings",
        "Create seamless looping social clips",
        "Show a product with a 360 degree spin",
        "Add ambient motion to a still",
        "Produce autoplay banners"
      ]
    },

    "blackforestlabs/flux-3/image-to-video": {
      className: "Flux3ImageToVideo",
      docstring:
        "FLUX 3 animates a still image into a video with cinematic motion.",
      tags: ["video", "generation", "image-to-video", "img2vid", "flux-3"],
      useCases: [
        "Animate a generated still",
        "Turn photos into moving shots",
        "Create b-roll from artwork",
        "Add camera motion to a frame",
        "Produce short clips from key art"
      ]
    },

    "blackforestlabs/flux-3/image-to-video/draft": {
      className: "Flux3ImageToVideoDraft",
      docstring:
        "FLUX 3 Draft animates a still image into a low-cost preview video, meant to be enhanced afterwards.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "flux-3",
        "draft"
      ],
      useCases: [
        "Preview an animation before a full render",
        "Iterate cheaply on motion ideas",
        "Check framing and pacing",
        "Generate rough cuts for review",
        "Feed drafts into the enhance pass"
      ]
    },

    "blackforestlabs/flux-3/keyframes-to-video": {
      className: "Flux3KeyframesToVideo",
      docstring:
        "FLUX 3 generates a video that passes through a set of keyframe images.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "flux-3",
        "keyframes"
      ],
      useCases: [
        "Direct a shot with explicit keyframes",
        "Interpolate between storyboard frames",
        "Control the arc of a generated clip",
        "Animate a sequence of stills",
        "Match a planned camera path"
      ]
    },

    "blackforestlabs/flux-3/keyframes-to-video/draft": {
      className: "Flux3KeyframesToVideoDraft",
      docstring:
        "FLUX 3 Draft generates a low-cost preview video through a set of keyframe images.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "flux-3",
        "keyframes",
        "draft"
      ],
      useCases: [
        "Preview a keyframed shot cheaply",
        "Check timing between storyboard frames",
        "Iterate on a camera path",
        "Review pacing before a full render",
        "Feed drafts into the enhance pass"
      ]
    },

    "blackforestlabs/flux-3/first-last-frame-to-video": {
      className: "Flux3FirstLastFrameToVideo",
      docstring:
        "FLUX 3 generates a video that starts at one image and ends at another.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "flux-3",
        "transition"
      ],
      useCases: [
        "Morph between two images",
        "Create transitions for an edit",
        "Animate before-and-after shots",
        "Bridge two storyboard frames",
        "Produce looping clips"
      ]
    },

    "blackforestlabs/flux-3/first-last-frame-to-video/draft": {
      className: "Flux3FirstLastFrameToVideoDraft",
      docstring:
        "FLUX 3 Draft generates a low-cost preview video between a first and last frame.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "flux-3",
        "transition",
        "draft"
      ],
      useCases: [
        "Preview a transition before a full render",
        "Check the arc between two frames",
        "Iterate cheaply on morphs",
        "Review pacing of a bridge shot",
        "Feed drafts into the enhance pass"
      ]
    },

    "minimax/h3/image-to-video": {
      className: "MinimaxH3ImageToVideo",
      docstring:
        "MiniMax H3 animates a still image into a video with smooth, natural motion.",
      tags: ["video", "generation", "image-to-video", "img2vid", "minimax"],
      useCases: [
        "Animate photos and artwork",
        "Add motion to product stills",
        "Create clips from generated images",
        "Produce social media videos",
        "Extend a still into a shot"
      ]
    },

    "minimax/h3-max/image-to-video": {
      className: "MinimaxH3MaxImageToVideo",
      docstring:
        "MiniMax H3 Max animates a still into video at higher fidelity than H3, optionally toward an end frame.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "minimax",
        "h3"
      ],
      useCases: [
        "Deliver a final animated still",
        "Animate key art at full fidelity",
        "Interpolate between a first and last frame",
        "Add motion to product photography",
        "Finish a shot approved from an H3 draft"
      ]
    },

    "minimax/h3-max-turbo/image-to-video": {
      className: "MinimaxH3MaxTurboImageToVideo",
      docstring:
        "H3 Max Turbo is a post-trained MiniMax H3 variant that animates a still into video with stronger prompt adherence at higher throughput.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "minimax",
        "h3",
        "turbo"
      ],
      useCases: [
        "Animate key art faster than H3 Max",
        "Add motion to product photography",
        "Turn generated stills into clips",
        "Iterate on motion prompts quickly",
        "Produce batches of social videos"
      ]
    },

    "minimax/h3-max/multi-angle/image-to-video": {
      className: "MinimaxH3MaxMultiAngleImageToVideo",
      docstring:
        "H3 Max Multi Angle animates a still with a keyframed camera trajectory, controlling orbit, elevation, and distance in 3D space.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "minimax",
        "h3",
        "camera"
      ],
      useCases: [
        "Orbit a product on a fixed frame",
        "Script a camera move over key art",
        "Show a subject from several angles",
        "Add parallax to a still",
        "Match a camera move across shots"
      ]
    },

    "minimax/h3-max/reference-to-video": {
      className: "MinimaxH3MaxReferenceToVideo",
      docstring:
        "H3 Max generates video from image, video, and audio references together, holding subject and style from the references.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "minimax",
        "h3",
        "reference"
      ],
      useCases: [
        "Keep a cast consistent across shots",
        "Carry a look from reference footage",
        "Drive motion from a reference clip",
        "Sync a shot to a reference track",
        "Generate a shot from mixed references"
      ]
    },

    "minimax/h3/reference-to-video": {
      className: "MinimaxH3ReferenceToVideo",
      docstring:
        "MiniMax H3 generates videos that keep the subjects from reference images consistent.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "minimax",
        "reference"
      ],
      useCases: [
        "Keep a character consistent across shots",
        "Generate videos from subject references",
        "Place a product into a generated scene",
        "Produce series with a recurring cast",
        "Control style with reference frames"
      ]
    },

    "xai/grok-imagine-video/v1.5/reference-to-video": {
      className: "GrokImagineVideoV15ReferenceToVideo",
      docstring:
        "Grok Imagine Video 1.5 generates videos guided by reference images.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "grok",
        "xai",
        "reference"
      ],
      useCases: [
        "Generate videos from subject references",
        "Keep characters consistent across clips",
        "Guide style with reference frames",
        "Animate a product in a new scene",
        "Produce reference-matched footage"
      ]
    },

    "fal-ai/kling-video/v2.5-turbo/pro/image-to-video": {
      className: "KlingVideoV25TurboProImageToVideo",
      docstring:
        "Kling 2.5 Turbo Pro animates a still image into a high-quality video with fast turnaround.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "kling",
        "turbo"
      ],
      useCases: [
        "Animate stills at pro quality",
        "Create cinematic shots from key art",
        "Produce videos on a tight deadline",
        "Generate marketing footage from photos",
        "Iterate on animations quickly"
      ]
    },

    "fal-ai/minimax/hailuo-2.3/pro/image-to-video": {
      className: "MinimaxHailuo23ProImageToVideo",
      docstring:
        "MiniMax Hailuo 2.3 Pro animates a still image into a high-fidelity video.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "minimax",
        "hailuo",
        "pro"
      ],
      useCases: [
        "Animate stills at high fidelity",
        "Create expressive character motion",
        "Produce cinematic clips from photos",
        "Generate polished promo footage",
        "Extend key art into a shot"
      ]
    },

    "fal-ai/wan-25-preview/image-to-video": {
      className: "Wan25PreviewImageToVideo",
      docstring:
        "Wan 2.5 Preview animates a still image into a video with synchronized audio support.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "wan",
        "preview"
      ],
      useCases: [
        "Animate photos with matching audio",
        "Create clips from generated images",
        "Produce short social videos",
        "Add motion to illustrations",
        "Prototype shots before a full render"
      ]
    },

    "fal-ai/veo3.1/fast/reference-to-video": {
      className: "Veo31FastReferenceToVideo",
      docstring:
        "Veo 3.1 Fast generates videos guided by reference images, optimized for speed.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "veo",
        "fast",
        "reference"
      ],
      useCases: [
        "Generate videos from subject references quickly",
        "Keep a character consistent across shots",
        "Iterate on reference-guided clips",
        "Produce drafts before a full-quality render",
        "Match style to supplied frames"
      ]
    },

    "fal-ai/pixverse/v5.6/image-to-video": {
      className: "PixverseV56ImageToVideo",
      docstring: "Generate high-quality videos from images with Pixverse v5.6.",
      tags: [
        "video",
        "generation",
        "pixverse",
        "v5.6",
        "image-to-video",
        "img2vid"
      ],
      useCases: [
        "Animate photos into professional video clips",
        "Create dynamic product showcase videos",
        "Generate stylized video content from artwork",
        "Produce high-resolution social media animations",
        "Transform static images with various visual styles"
      ],
      fieldOverrides: {
        image_url: { description: "The image to transform into a video" },
        prompt: {
          description: "Text prompt describing the desired video motion"
        },
        resolution: {
          description: "The resolution quality of the output video"
        },
        duration: {
          description: "The duration of the generated video in seconds"
        },
        negative_prompt: {
          description: "What to avoid in the generated video"
        },
        style: { description: "Optional visual style for the video" },
        seed: { description: "Optional seed for reproducible generation" },
        generate_audio_switch: {
          description: "Whether to generate audio for the video"
        },
        thinking_type: { description: "Thinking mode for video generation" }
      },
      enumOverrides: {
        Resolution: "PixverseV56Resolution",
        Duration: "PixverseV56Duration",
        Style: "PixverseV56Style",
        ThinkingType: "PixverseV56ThinkingType"
      },
      enumValueOverrides: {
        Duration: {
          VALUE_5: "FIVE_SECONDS",
          VALUE_8: "EIGHT_SECONDS",
          VALUE_10: "TEN_SECONDS"
        },
        Resolution: {
          "360P": "RES_360P",
          "540P": "RES_540P",
          "720P": "RES_720P",
          "1080P": "RES_1080P"
        },
        Style: {
          "3D_ANIMATION": "ANIMATION_3D"
        }
      }
    },

    "fal-ai/luma-dream-machine/image-to-video": {
      className: "LumaDreamMachine",
      docstring:
        "Generate video clips from your images using Luma Dream Machine v1.5. Supports various aspect ratios and optional end-frame blending.",
      tags: [
        "video",
        "generation",
        "animation",
        "blending",
        "aspect-ratio",
        "img2vid",
        "image-to-video"
      ],
      useCases: [
        "Create seamless video loops",
        "Generate video transitions",
        "Transform images into animations",
        "Create motion graphics",
        "Produce video content"
      ]
    },

    "fal-ai/amt-interpolation/frame-interpolation": {
      className: "AMTFrameInterpolation",
      docstring:
        "AMT Frame Interpolation creates smooth transitions between image frames.",
      tags: [
        "video",
        "interpolation",
        "frame-generation",
        "amt",
        "image-to-video"
      ],
      useCases: [
        "Create smooth transitions between images",
        "Generate intermediate frames",
        "Animate image sequences",
        "Create video from image pairs",
        "Produce smooth motion effects"
      ]
    },

    "fal-ai/ai-avatar": {
      className: "AIAvatar",
      docstring:
        "MultiTalk generates talking avatar videos from images and audio files.",
      tags: ["video", "avatar", "talking-head", "multitalk", "image-to-video"],
      useCases: [
        "Create talking avatar videos",
        "Animate portrait photos with audio",
        "Generate spokesperson videos",
        "Produce avatar presentations",
        "Create personalized video messages"
      ],
      enumOverrides: { Resolution: "AIAvatarResolution" }
    },

    "fal-ai/ai-avatar/single-text": {
      className: "AIAvatarSingleText",
      docstring:
        "MultiTalk generates talking avatar videos from an image and text input.",
      tags: [
        "video",
        "avatar",
        "talking-head",
        "text-to-speech",
        "image-to-video"
      ],
      useCases: [
        "Create avatar videos from text",
        "Generate talking heads with TTS",
        "Produce text-driven avatars",
        "Create virtual presenters",
        "Generate automated spokesperson videos"
      ],
      enumOverrides: { Resolution: "AIAvatarSingleTextResolution" }
    },

    "fal-ai/ai-avatar/multi-text": {
      className: "AIAvatarMultiText",
      docstring:
        "MultiTalk generates multi-speaker avatar videos from images and text.",
      tags: [
        "video",
        "avatar",
        "multi-speaker",
        "talking-head",
        "image-to-video"
      ],
      useCases: [
        "Create multi-speaker conversations",
        "Generate dialogue between avatars",
        "Produce interactive presentations",
        "Create conversational content",
        "Generate multi-character scenes"
      ],
      enumOverrides: { Resolution: "AIAvatarMultiTextResolution" }
    },

    "fal-ai/ai-avatar/multi": {
      className: "AIAvatarMulti",
      docstring:
        "MultiTalk generates multi-speaker avatar videos with audio synchronization.",
      tags: [
        "video",
        "avatar",
        "multi-speaker",
        "talking-head",
        "image-to-video"
      ],
      useCases: [
        "Create multi-speaker videos with audio",
        "Generate synchronized dialogue",
        "Produce conversation videos",
        "Create interactive characters",
        "Generate multi-avatar content"
      ],
      enumOverrides: { Resolution: "AIAvatarMultiResolution" }
    },

    "fal-ai/bytedance/seedance/v1.5/pro/image-to-video": {
      className: "SeeDanceV15ProImageToVideo",
      docstring:
        "SeeDance v1.5 Pro generates high-quality dance videos from images.",
      tags: [
        "video",
        "dance",
        "animation",
        "seedance",
        "bytedance",
        "image-to-video"
      ],
      useCases: [
        "Animate photos into dance videos",
        "Create dance choreography from images",
        "Generate dance performances",
        "Produce music video content",
        "Create dance training materials"
      ],
      enumOverrides: {
        Resolution: "SeeDanceV15ProResolution",
        AspectRatio: "SeeDanceV15ProAspectRatio",
        Duration: "SeeDanceV15ProDuration"
      }
    },

    "fal-ai/bytedance/seedance/v1/pro/fast/image-to-video": {
      className: "SeeDanceV1ProFastImageToVideo",
      docstring:
        "SeeDance v1 Pro Fast generates dance videos quickly from images.",
      tags: [
        "video",
        "dance",
        "fast",
        "seedance",
        "bytedance",
        "image-to-video"
      ],
      useCases: [
        "Rapidly generate dance videos",
        "Quick dance animation",
        "Fast dance prototypes",
        "Create dance previews",
        "Efficient dance video generation"
      ],
      enumOverrides: {
        Resolution: "SeeDanceV1ProFastResolution",
        AspectRatio: "SeeDanceV1ProFastAspectRatio",
        Duration: "SeeDanceV1ProFastDuration"
      }
    },

    "fal-ai/bytedance/seedance/v1/lite/reference-to-video": {
      className: "SeeDanceV1LiteReferenceToVideo",
      docstring:
        "SeeDance v1 Lite generates lightweight dance videos using reference images.",
      tags: [
        "video",
        "dance",
        "lite",
        "reference",
        "seedance",
        "image-to-video"
      ],
      useCases: [
        "Generate efficient dance videos",
        "Create reference-based animations",
        "Produce lightweight dance content",
        "Generate quick dance outputs",
        "Create optimized dance videos"
      ],
      enumOverrides: {
        Resolution: "SeeDanceV1LiteResolution",
        AspectRatio: "SeeDanceV1LiteAspectRatio",
        Duration: "SeeDanceV1LiteDuration"
      }
    },

    "fal-ai/bytedance/video-stylize": {
      className: "ByteDanceVideoStylize",
      docstring:
        "ByteDance Video Stylize applies artistic styles to image-based video generation.",
      tags: [
        "video",
        "style-transfer",
        "artistic",
        "bytedance",
        "image-to-video"
      ],
      useCases: [
        "Apply artistic styles to videos",
        "Create stylized video content",
        "Generate artistic animations",
        "Produce style-transferred videos",
        "Create visually unique content"
      ],
      enumOverrides: { Resolution: "ByteDanceVideoStylizeResolution" }
    },

    "fal-ai/bytedance/omnihuman/v1.5": {
      className: "OmniHumanV15",
      docstring: "OmniHuman v1.5 generates realistic human videos from images.",
      tags: ["video", "human", "realistic", "bytedance", "image-to-video"],
      useCases: [
        "Generate realistic human videos",
        "Create human motion animations",
        "Produce lifelike character videos",
        "Generate human performances",
        "Create realistic human content"
      ],
      enumOverrides: {
        Resolution: "OmniHumanV15Resolution",
        AspectRatio: "OmniHumanV15AspectRatio"
      }
    },

    "fal-ai/cogvideox-5b/image-to-video": {
      className: "CogVideoX5BImageToVideo",
      docstring:
        "CogVideoX-5B generates high-quality videos from images with advanced motion.",
      tags: ["video", "generation", "cogvideo", "image-to-video", "img2vid"],
      useCases: [
        "Generate videos from images",
        "Create dynamic image animations",
        "Produce high-quality video content",
        "Animate static images",
        "Generate motion from photos"
      ]
    },

    "fal-ai/stable-video": {
      className: "StableVideoImageToVideo",
      docstring:
        "Stable Video generates consistent video animations from images.",
      tags: ["video", "generation", "stable", "consistent", "image-to-video"],
      useCases: [
        "Generate stable video animations",
        "Create consistent motion",
        "Produce reliable video outputs",
        "Animate images consistently",
        "Generate predictable videos"
      ]
    },

    "fal-ai/ltx-video/image-to-video": {
      className: "LTXImageToVideo",
      docstring:
        "LTX Video generates temporally consistent videos from images.",
      tags: ["video", "generation", "ltx", "temporal", "image-to-video"],
      useCases: [
        "Generate temporally consistent videos",
        "Create smooth image animations",
        "Produce coherent video sequences",
        "Animate with temporal awareness",
        "Generate fluid motion videos"
      ]
    },

    "fal-ai/kling-video/v1/standard/image-to-video": {
      className: "KlingVideoV1StandardImageToVideo",
      docstring:
        "Kling Video v1 Standard generates videos from images with balanced quality.",
      tags: ["video", "generation", "kling", "standard", "image-to-video"],
      useCases: [
        "Generate standard quality videos",
        "Create balanced video animations",
        "Produce efficient video content",
        "Generate videos for web use",
        "Create moderate quality outputs"
      ],
      enumOverrides: { Duration: "KlingVideoV1StandardDuration" }
    },

    "fal-ai/pixverse/v5.6/transition": {
      className: "PixverseV56Transition",
      docstring:
        "Pixverse v5.6 Transition creates smooth video transitions between two images with professional effects.",
      tags: ["video", "transition", "pixverse", "v5.6", "effects"],
      useCases: [
        "Create smooth transitions between images",
        "Generate professional video effects",
        "Produce seamless image morphing",
        "Create transition animations",
        "Generate video connecting two scenes"
      ],
      enumOverrides: {
        Resolution: "PixverseV56TransitionResolution",
        Duration: "PixverseV56TransitionDuration"
      }
    },

    "fal-ai/vidu/q2/reference-to-video/pro": {
      className: "ViduQ2ReferenceToVideoPro",
      docstring:
        "Vidu Q2 Reference-to-Video Pro generates professional quality videos using reference images for style and content.",
      tags: ["video", "generation", "vidu", "q2", "pro", "reference"],
      useCases: [
        "Generate pro videos from references",
        "Create style-consistent animations",
        "Produce reference-guided videos",
        "Generate videos matching examples",
        "Create professional reference-based content"
      ],
      enumOverrides: { Resolution: "ViduQ2ReferenceToVideoProResolution" }
    },

    "wan/v2.6/image-to-video/flash": {
      className: "WanV26ImageToVideoFlash",
      docstring:
        "Wan v2.6 Flash generates videos from images with ultra-fast processing for rapid iteration.",
      tags: ["video", "generation", "wan", "v2.6", "flash", "fast"],
      useCases: [
        "Generate videos at maximum speed",
        "Create rapid video prototypes",
        "Produce instant video previews",
        "Generate quick video iterations",
        "Create fast video animations"
      ],
      enumOverrides: {
        Resolution: "WanV26FlashResolution",
        Duration: "WanV26FlashDuration"
      }
    },

    "wan/v2.6/image-to-video": {
      className: "WanV26ImageToVideo",
      docstring:
        "Wan v2.6 generates high-quality videos from images with balanced quality and performance.",
      tags: ["video", "generation", "wan", "v2.6", "image-to-video"],
      useCases: [
        "Generate quality videos from images",
        "Create balanced video animations",
        "Produce reliable video content",
        "Generate consistent videos",
        "Create professional animations"
      ],
      enumOverrides: {
        Resolution: "WanV26Resolution",
        Duration: "WanV26Duration"
      }
    },

    "fal-ai/ltx-2-19b/image-to-video": {
      className: "Ltx219BImageToVideo",
      docstring:
        "LTX-2 19B generates high-quality videos from images using the powerful 19-billion parameter model.",
      tags: ["video", "generation", "ltx-2", "19b", "large-model"],
      useCases: [
        "Generate high-quality videos with large model",
        "Create detailed video animations",
        "Produce superior video content",
        "Generate videos with powerful AI",
        "Create premium video animations"
      ]
    },

    "fal-ai/ltx-2-19b/image-to-video/lora": {
      className: "Ltx219BImageToVideoLora",
      docstring:
        "LTX-2 19B with LoRA enables custom-trained 19B models for specialized video generation.",
      tags: ["video", "generation", "ltx-2", "19b", "lora", "custom"],
      useCases: [
        "Generate videos with custom 19B model",
        "Create specialized video content",
        "Produce domain-specific animations",
        "Generate with fine-tuned large model",
        "Create customized video animations"
      ]
    },

    "fal-ai/ltx-2-19b/distilled/image-to-video": {
      className: "Ltx219BDistilledImageToVideo",
      docstring:
        "LTX-2 19B Distilled generates videos efficiently using knowledge distillation from the 19B model.",
      tags: ["video", "generation", "ltx-2", "19b", "distilled", "efficient"],
      useCases: [
        "Generate videos efficiently with distilled model",
        "Create fast quality video animations",
        "Produce optimized video content",
        "Generate videos with good performance",
        "Create balanced quality-speed videos"
      ]
    },

    "fal-ai/ltx-2-19b/distilled/image-to-video/lora": {
      className: "Ltx219BDistilledImageToVideoLora",
      docstring:
        "LTX-2 19B Distilled with LoRA combines efficient generation with custom-trained models.",
      tags: ["video", "generation", "ltx-2", "19b", "distilled", "lora"],
      useCases: [
        "Generate videos with custom distilled model",
        "Create efficient specialized content",
        "Produce fast domain-specific videos",
        "Generate with optimized custom model",
        "Create quick customized animations"
      ]
    },

    "fal-ai/wan-move": {
      className: "WanMove",
      docstring:
        "Wan Move generates videos with natural motion and movement from static images.",
      tags: ["video", "generation", "wan", "motion", "animation"],
      useCases: [
        "Add natural motion to images",
        "Create animated movements",
        "Produce dynamic video content",
        "Generate moving scenes from stills",
        "Create motion animations"
      ]
    },

    "fal-ai/kandinsky5-pro/image-to-video": {
      className: "Kandinsky5ProImageToVideo",
      docstring:
        "Kandinsky5 Pro generates professional quality videos from images with artistic style and control.",
      tags: ["video", "generation", "kandinsky", "pro", "artistic"],
      useCases: [
        "Generate artistic videos from images",
        "Create stylized video animations",
        "Produce creative video content",
        "Generate videos with artistic flair",
        "Create professional artistic videos"
      ],
      enumOverrides: {
        Resolution: "Kandinsky5ProResolution",
        Duration: "Kandinsky5ProDuration"
      }
    },

    "fal-ai/live-avatar": {
      className: "LiveAvatar",
      docstring:
        "Live Avatar creates animated talking avatars from portrait images with realistic lip-sync and expressions.",
      tags: ["video", "avatar", "talking-head", "animation", "portrait"],
      useCases: [
        "Create talking avatar videos",
        "Animate portrait images",
        "Generate lip-synced avatars",
        "Produce speaking character videos",
        "Create animated presenters"
      ]
    },

    "fal-ai/hunyuan-video-v1.5/image-to-video": {
      className: "HunyuanVideoV15ImageToVideo",
      docstring:
        "Hunyuan Video v1.5 generates high-quality videos from images with advanced AI capabilities.",
      tags: ["video", "generation", "hunyuan", "v1.5", "advanced"],
      useCases: [
        "Generate advanced quality videos",
        "Create sophisticated animations",
        "Produce high-fidelity video content",
        "Generate videos with AI excellence",
        "Create cutting-edge video animations"
      ],
      enumOverrides: { Resolution: "HunyuanVideoV15Resolution" }
    },

    "fal-ai/kling-video/o1/standard/image-to-video": {
      className: "KlingVideoO1StandardImageToVideo",
      docstring:
        "Kling Video O1 Standard generates videos with optimized standard quality from images.",
      tags: ["video", "generation", "kling", "o1", "standard"],
      useCases: [
        "Generate standard O1 quality videos",
        "Create optimized video animations",
        "Produce efficient video content",
        "Generate balanced quality videos",
        "Create standard tier animations"
      ],
      enumOverrides: { Duration: "KlingVideoO1StandardDuration" }
    },

    "fal-ai/kling-video/o1/standard/reference-to-video": {
      className: "KlingVideoO1StandardReferenceToVideo",
      docstring:
        "Kling Video O1 Standard generates videos using reference images for style consistency.",
      tags: ["video", "generation", "kling", "o1", "standard", "reference"],
      useCases: [
        "Generate videos from reference images",
        "Create style-consistent animations",
        "Produce reference-guided content",
        "Generate videos matching examples",
        "Create standardized reference videos"
      ],
      enumOverrides: {
        Duration: "KlingVideoO1StandardReferenceToVideoDuration"
      }
    },

    "fal-ai/kling-video/o3/standard/image-to-video": {
      className: "KlingVideoO3StandardImageToVideo",
      docstring:
        "Kling Video O3 Standard generates videos from images with balanced quality and speed.",
      tags: [
        "video",
        "generation",
        "kling",
        "o3",
        "standard",
        "image-to-video",
        "img2vid"
      ],
      useCases: [
        "Animate static images into videos",
        "Create balanced quality image animations",
        "Produce efficient video content from photos",
        "Generate consistent video clips from images",
        "Create standard-tier visual storytelling"
      ]
    },

    "fal-ai/kling-video/o3/pro/image-to-video": {
      className: "KlingVideoO3ProImageToVideo",
      docstring:
        "Kling Video O3 Pro generates professional quality videos from images with enhanced fidelity.",
      tags: [
        "video",
        "generation",
        "kling",
        "o3",
        "pro",
        "image-to-video",
        "img2vid"
      ],
      useCases: [
        "Create professional image-driven video content",
        "Generate premium animations from photos",
        "Produce cinematic video clips from images",
        "Create high-fidelity marketing videos from photos",
        "Generate polished video sequences from images"
      ]
    },

    "fal-ai/kling-video/o3/standard/reference-to-video": {
      className: "KlingVideoO3StandardReferenceToVideo",
      docstring:
        "Kling Video O3 Standard generates videos using reference images for style consistency.",
      tags: ["video", "generation", "kling", "o3", "standard", "reference"],
      useCases: [
        "Generate videos from reference images",
        "Create style-consistent animations",
        "Produce reference-guided content",
        "Generate videos matching examples",
        "Create standardized reference videos"
      ]
    },

    "fal-ai/kling-video/o3/pro/reference-to-video": {
      className: "KlingVideoO3ProReferenceToVideo",
      docstring:
        "Kling Video O3 Pro generates high-fidelity videos using reference images for style and structure.",
      tags: ["video", "generation", "kling", "o3", "pro", "reference"],
      useCases: [
        "Generate high-fidelity videos from reference images",
        "Create premium style-consistent animations",
        "Produce reference-guided professional content",
        "Generate videos matching premium examples",
        "Create polished reference-based video clips"
      ]
    },

    "fal-ai/kling-video/v2.6/pro/image-to-video": {
      className: "KlingVideoV26ProImageToVideo",
      docstring:
        "Kling Video v2.6 Pro generates professional quality videos with latest model improvements.",
      tags: ["video", "generation", "kling", "v2.6", "pro"],
      useCases: [
        "Generate professional v2.6 videos",
        "Create latest quality animations",
        "Produce premium video content",
        "Generate advanced videos",
        "Create pro-tier animations"
      ],
      enumOverrides: { Duration: "KlingVideoV26ProDuration" }
    },

    "fal-ai/kling-video/ai-avatar/v2/standard": {
      className: "KlingVideoAiAvatarV2Standard",
      docstring:
        "Kling Video AI Avatar v2 Standard creates animated talking avatars with standard quality.",
      tags: ["video", "avatar", "kling", "v2", "standard", "talking-head"],
      useCases: [
        "Create standard quality talking avatars",
        "Animate portraits with speech",
        "Generate avatar presentations",
        "Produce speaking character videos",
        "Create AI-driven avatars"
      ]
    },

    "fal-ai/kling-video/ai-avatar/v2/pro": {
      className: "KlingVideoAiAvatarV2Pro",
      docstring:
        "Kling Video AI Avatar v2 Pro creates professional quality animated talking avatars with enhanced realism.",
      tags: ["video", "avatar", "kling", "v2", "pro", "talking-head"],
      useCases: [
        "Create professional talking avatars",
        "Animate portraits with high quality",
        "Generate realistic avatar videos",
        "Produce premium speaking characters",
        "Create pro-grade AI avatars"
      ]
    },

    "fal-ai/creatify/aurora": {
      className: "CreatifyAurora",
      docstring:
        "Creatify Aurora generates creative and visually stunning videos from images with unique effects.",
      tags: [
        "video",
        "generation",
        "creatify",
        "aurora",
        "creative",
        "effects"
      ],
      useCases: [
        "Generate creative visual effects videos",
        "Create stunning video animations",
        "Produce artistic video content",
        "Generate unique video effects",
        "Create visually impressive videos"
      ],
      enumOverrides: { Resolution: "CreatifyAuroraResolution" }
    },

    "fal-ai/pixverse/v5.5/effects": {
      className: "PixverseV55Effects",
      docstring: "Pixverse",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v5.5/transition": {
      className: "PixverseV55Transition",
      docstring: "Pixverse",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v5.5/image-to-video": {
      className: "PixverseV55ImageToVideo",
      docstring: "Pixverse",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/kling-video/o1/image-to-video": {
      className: "KlingVideoO1ImageToVideo",
      docstring: "Kling O1 First Frame Last Frame to Video [Pro]",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/kling-video/o1/reference-to-video": {
      className: "KlingVideoO1ReferenceToVideo",
      docstring: "Kling O1 Reference Image to Video [Pro]",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/ltx-2/image-to-video/fast": {
      className: "Ltx2ImageToVideoFast",
      docstring: "LTX Video 2.0 Fast",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/ltx-2/image-to-video": {
      className: "Ltx2ImageToVideo",
      docstring: "LTX Video 2.0 Pro",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "bytedance/lynx": {
      className: "BytedanceLynx",
      docstring: "Lynx",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/swap": {
      className: "PixverseSwap",
      docstring: "Pixverse",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pika/v2.2/pikaframes": {
      className: "PikaV22Pikaframes",
      docstring: "Pika",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/longcat-video/image-to-video/720p": {
      className: "LongcatVideoImageToVideo720P",
      docstring: "LongCat Video",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/longcat-video/image-to-video/480p": {
      className: "LongcatVideoImageToVideo480P",
      docstring: "LongCat Video",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/longcat-video/distilled/image-to-video/720p": {
      className: "LongcatVideoDistilledImageToVideo720P",
      docstring: "LongCat Video Distilled",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/longcat-video/distilled/image-to-video/480p": {
      className: "LongcatVideoDistilledImageToVideo480P",
      docstring: "LongCat Video Distilled",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/minimax/hailuo-2.3-fast/standard/image-to-video": {
      className: "MinimaxHailuo23FastStandardImageToVideo",
      docstring: "MiniMax Hailuo 2.3 Fast [Standard] (Image to Video)",
      tags: [
        "video",
        "animation",
        "image-to-video",
        "img2vid",
        "fast",
        "professional"
      ],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/minimax/hailuo-2.3/standard/image-to-video": {
      className: "MinimaxHailuo23StandardImageToVideo",
      docstring: "MiniMax Hailuo 2.3 [Standard] (Image to Video)",
      tags: ["video", "animation", "image-to-video", "img2vid", "professional"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/minimax/hailuo-2.3-fast/pro/image-to-video": {
      className: "MinimaxHailuo23FastProImageToVideo",
      docstring: "MiniMax Hailuo 2.3 Fast [Pro] (Image to Video)",
      tags: [
        "video",
        "animation",
        "image-to-video",
        "img2vid",
        "fast",
        "professional"
      ],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/vidu/q2/image-to-video/turbo": {
      className: "ViduQ2ImageToVideoTurbo",
      docstring: "Vidu",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/vidu/q2/image-to-video/pro": {
      className: "ViduQ2ImageToVideoPro",
      docstring: "Vidu",
      tags: ["video", "animation", "image-to-video", "img2vid", "professional"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/kling-video/v2.5-turbo/standard/image-to-video": {
      className: "KlingVideoV25TurboStandardImageToVideo",
      docstring: "Kling Video",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/veo3.1/fast/first-last-frame-to-video": {
      className: "Veo31FastFirstLastFrameToVideo",
      docstring: "Veo 3.1 Fast",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/veo3.1/first-last-frame-to-video": {
      className: "Veo31FirstLastFrameToVideo",
      docstring: "Veo 3.1",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/veo3.1/reference-to-video": {
      className: "Veo31ReferenceToVideo",
      docstring: "Veo 3.1",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/veo3.1/fast/image-to-video": {
      className: "Veo31FastImageToVideo",
      docstring: "Veo 3.1 Fast",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/veo3.1/image-to-video": {
      className: "Veo31ImageToVideo",
      docstring: "Veo 3.1",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/sora-2/image-to-video/pro": {
      className: "Sora2ImageToVideoPro",
      docstring: "Sora 2",
      tags: ["video", "animation", "image-to-video", "img2vid", "professional"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/sora-2/image-to-video": {
      className: "Sora2ImageToVideo",
      docstring: "Sora 2",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/ovi/image-to-video": {
      className: "OviImageToVideo",
      docstring: "Ovi",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "veed/fabric-1.0/fast": {
      className: "VeedFabric10Fast",
      docstring: "Fabric 1.0 Fast",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "veed/fabric-1.0": {
      className: "VeedFabric10",
      docstring: "Fabric 1.0",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/kling-video/v1/standard/ai-avatar": {
      className: "KlingVideoV1StandardAiAvatar",
      docstring: "Kling AI Avatar",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/kling-video/v1/pro/ai-avatar": {
      className: "KlingVideoV1ProAiAvatar",
      docstring: "Kling AI Avatar Pro",
      tags: ["video", "animation", "image-to-video", "img2vid", "professional"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "decart/lucy-14b/image-to-video": {
      className: "DecartLucy14BImageToVideo",
      docstring: "Decart Lucy 14b",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/wan-ati": {
      className: "WanAti",
      docstring: "Wan Ati",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v5/transition": {
      className: "PixverseV5Transition",
      docstring: "Create seamless transition between images using PixVerse v5",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v5/effects": {
      className: "PixverseV5Effects",
      docstring:
        "Generate high quality video clips with different effects using PixVerse v5",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v5/image-to-video": {
      className: "PixverseV5ImageToVideo",
      docstring:
        "Generate high quality video clips from text and image prompts using PixVerse v5",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "moonvalley/marey/i2v": {
      className: "MoonvalleyMareyI2v",
      docstring:
        "Generate a video starting from an image as the first frame with Marey, a generative video model trained exclusively on fully licensed data.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/wan/v2.2-a14b/image-to-video/lora": {
      className: "WanV22A14bImageToVideoLora",
      docstring:
        "Wan-2.2 image-to-video is a video model that generates high-quality videos with high visual quality and motion diversity from text prompts and images. This endpoint supports LoRAs made for Wan 2.2",
      tags: ["video", "animation", "image-to-video", "img2vid", "lora"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/minimax/hailuo-02-fast/image-to-video": {
      className: "MinimaxHailuo02FastImageToVideo",
      docstring:
        "Create blazing fast and economical videos with MiniMax Hailuo-02 Image To Video API at 512p resolution",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/veo3/image-to-video": {
      className: "Veo3ImageToVideo",
      docstring:
        "Veo 3 is the latest state-of-the art video generation model from Google DeepMind",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/wan/v2.2-a14b/image-to-video/turbo": {
      className: "WanV22A14bImageToVideoTurbo",
      docstring:
        "Wan-2.2 Turbo image-to-video is a video model that generates high-quality videos with high visual quality and motion diversity from text prompts. ",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/wan/v2.2-5b/image-to-video": {
      className: "WanV225bImageToVideo",
      docstring:
        "Wan 2.2's 5B model produces up to 5 seconds of video 720p at 24FPS with fluid motion and powerful prompt understanding",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/wan/v2.2-a14b/image-to-video": {
      className: "WanV22A14bImageToVideo",
      docstring: "fal-ai/wan/v2.2-A14B/image-to-video",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/bytedance/omnihuman": {
      className: "BytedanceOmnihuman",
      docstring:
        "OmniHuman generates video using an image of a human figure paired with an audio file. It produces vivid, high-quality videos where the character's emotions and movements maintain a strong correlation with the audio.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/ltxv-13b-098-distilled/image-to-video": {
      className: "Ltxv13b098DistilledImageToVideo",
      docstring:
        "Generate long videos from prompts and images using LTX Video-0.9.8 13B Distilled and custom LoRA",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/veo3/fast/image-to-video": {
      className: "Veo3FastImageToVideo",
      docstring:
        "Now with a 50% price drop. Generate videos from your image prompts using Veo 3 fast.",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/vidu/q1/reference-to-video": {
      className: "ViduQ1ReferenceToVideo",
      docstring:
        "Generate video clips from your multiple image references using Vidu Q1",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/minimax/hailuo-02/pro/image-to-video": {
      className: "MinimaxHailuo02ProImageToVideo",
      docstring:
        "MiniMax Hailuo-02 Image To Video API (Pro, 1080p): Advanced image-to-video generation model with 1080p resolution",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/bytedance/seedance/v1/lite/image-to-video": {
      className: "BytedanceSeedanceV1LiteImageToVideo",
      docstring: "Seedance 1.0 Lite",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/hunyuan-avatar": {
      className: "HunyuanAvatar",
      docstring:
        "HunyuanAvatar is a High-Fidelity Audio-Driven Human Animation model for Multiple Characters .",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/kling-video/v2.1/pro/image-to-video": {
      className: "KlingVideoV21ProImageToVideo",
      docstring:
        "Kling 2.1 Pro is an advanced endpoint for the Kling 2.1 model, offering professional-grade videos with enhanced visual fidelity, precise camera movements, and dynamic motion control, perfect for cinematic storytelling.  ",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/kling-video/v1.6/standard/elements": {
      className: "KlingVideoV16StandardElements",
      docstring:
        "Generate video clips from your multiple image references using Kling 1.6 (standard)",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/kling-video/v1.6/pro/elements": {
      className: "KlingVideoV16ProElements",
      docstring:
        "Generate video clips from your multiple image references using Kling 1.6 (pro)",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/ltx-video-13b-distilled/image-to-video": {
      className: "LtxVideo13bDistilledImageToVideo",
      docstring:
        "Generate videos from prompts and images using LTX Video-0.9.7 13B Distilled and custom LoRA",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/ltx-video-13b-dev/image-to-video": {
      className: "LtxVideo13bDevImageToVideo",
      docstring:
        "Generate videos from prompts and images using LTX Video-0.9.7 13B and custom LoRA",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v4.5/transition": {
      className: "PixverseV45Transition",
      docstring:
        "Create seamless transition between images using PixVerse v4.5",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v4.5/image-to-video/fast": {
      className: "PixverseV45ImageToVideoFast",
      docstring:
        "Generate fast high quality video clips from text and image prompts using PixVerse v4.5",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v4.5/effects": {
      className: "PixverseV45Effects",
      docstring:
        "Generate high quality video clips with different effects using PixVerse v4.5",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/hunyuan-custom": {
      className: "HunyuanCustom",
      docstring:
        "HunyuanCustom revolutionizes video generation with unmatched identity consistency across multiple input types. Its innovative fusion modules and alignment networks outperform competitors, maintaining subject integrity while responding flexibly to text, image, audio, and video conditions.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/framepack/f1": {
      className: "FramepackF1",
      docstring:
        "Framepack is an efficient Image-to-video model that autoregressively generates videos.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/vidu/q1/start-end-to-video": {
      className: "ViduQ1StartEndToVideo",
      docstring:
        "Vidu Q1 Start-End to Video generates smooth transition 1080p videos between specified start and end images.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/vidu/q1/image-to-video": {
      className: "ViduQ1ImageToVideo",
      docstring:
        "Vidu Q1 Image to Video generates high-quality 1080p videos with exceptional visual quality and motion diversity from a single image",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/magi/image-to-video": {
      className: "MagiImageToVideo",
      docstring:
        "MAGI-1 generates videos from images with exceptional understanding of physical interactions and prompting",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v4/effects": {
      className: "PixverseV4Effects",
      docstring:
        "Generate high quality video clips with different effects using PixVerse v4",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/magi-distilled/image-to-video": {
      className: "MagiDistilledImageToVideo",
      docstring:
        "MAGI-1 distilled generates videos faster from images with exceptional understanding of physical interactions and prompting",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/framepack/flf2v": {
      className: "FramepackFlf2v",
      docstring:
        "Framepack is an efficient Image-to-video model that autoregressively generates videos.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/wan-flf2v": {
      className: "WanFlf2v",
      docstring:
        "Wan-2.1 flf2v generates dynamic videos by intelligently bridging a given first frame to a desired end frame through smooth, coherent motion sequences.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/framepack": {
      className: "Framepack",
      docstring:
        "Framepack is an efficient Image-to-video model that autoregressively generates videos.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v4/image-to-video/fast": {
      className: "PixverseV4ImageToVideoFast",
      docstring:
        "Generate fast high quality video clips from text and image prompts using PixVerse v4",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v4/image-to-video": {
      className: "PixverseV4ImageToVideo",
      docstring:
        "Generate high quality video clips from text and image prompts using PixVerse v4",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v3.5/effects": {
      className: "PixverseV35Effects",
      docstring:
        "Generate high quality video clips with different effects using PixVerse v3.5",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v3.5/transition": {
      className: "PixverseV35Transition",
      docstring:
        "Create seamless transition between images using PixVerse v3.5",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/luma-dream-machine/ray-2-flash/image-to-video": {
      className: "LumaDreamMachineRay2FlashImageToVideo",
      docstring:
        "Ray2 Flash is a fast video generative model capable of creating realistic visuals with natural, coherent motion.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pika/v1.5/pikaffects": {
      className: "PikaV15Pikaffects",
      docstring:
        "Pika Effects are AI-powered video effects designed to modify objects, characters, and environments in a fun, engaging, and visually compelling manner.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pika/v2.1/image-to-video": {
      className: "PikaV21ImageToVideo",
      docstring:
        "Turn photos into mind-blowing, dynamic videos. Your images can can come to life with sharp details, impressive character control and cinematic camera moves.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pika/v2.2/image-to-video": {
      className: "PikaV22ImageToVideo",
      docstring:
        "Turn photos into mind-blowing, dynamic videos in up to 1080p. Experience better image clarity and crisper, sharper visuals.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pika/v2.2/pikascenes": {
      className: "PikaV22Pikascenes",
      docstring:
        "Pika Scenes v2.2 creates videos from a images with high quality output.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pika/v2/turbo/image-to-video": {
      className: "PikaV2TurboImageToVideo",
      docstring:
        "Turbo is the model to use when you feel the need for speed. Turn your image to stunning video up to 3x faster – all with high quality outputs. ",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/vidu/image-to-video": {
      className: "ViduImageToVideo",
      docstring:
        "Vidu Image to Video generates high-quality videos with exceptional visual quality and motion diversity from a single image",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/vidu/reference-to-video": {
      className: "ViduReferenceToVideo",
      docstring:
        "Vidu Reference to Video creates videos by using a reference images and combining them with a prompt.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/vidu/start-end-to-video": {
      className: "ViduStartEndToVideo",
      docstring:
        "Vidu Start-End to Video generates smooth transition videos between specified start and end images.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/vidu/template-to-video": {
      className: "ViduTemplateToVideo",
      docstring:
        "Vidu Template to Video lets you create different effects by applying motion templates to your images.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/wan-i2v-lora": {
      className: "WanI2vLora",
      docstring:
        "Add custom LoRAs to Wan-2.1 is a image-to-video model that generates high-quality videos with high visual quality and motion diversity from images",
      tags: ["video", "animation", "image-to-video", "img2vid", "lora"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/hunyuan-video-image-to-video": {
      className: "HunyuanVideoImageToVideo",
      docstring: "Image to Video for the high-quality Hunyuan Video I2V model.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/minimax/video-01-director/image-to-video": {
      className: "MinimaxVideo01DirectorImageToVideo",
      docstring:
        "Generate video clips more accurately with respect to initial image, natural language descriptions, and using camera movement instructions for shot control.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/skyreels-i2v": {
      className: "SkyreelsI2v",
      docstring:
        "SkyReels V1 is the first and most advanced open-source human-centric video foundation model. By fine-tuning HunyuanVideo on O(10M) high-quality film and television clips",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/luma-dream-machine/ray-2/image-to-video": {
      className: "LumaDreamMachineRay2ImageToVideo",
      docstring:
        "Ray2 is a large-scale video generative model capable of creating realistic visuals with natural, coherent motion.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v3.5/image-to-video/fast": {
      className: "PixverseV35ImageToVideoFast",
      docstring:
        "Generate high quality video clips from text and image prompts quickly using PixVerse v3.5 Fast",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/pixverse/v3.5/image-to-video": {
      className: "PixverseV35ImageToVideo",
      docstring:
        "Generate high quality video clips from text and image prompts using PixVerse v3.5",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/minimax/video-01-subject-reference": {
      className: "MinimaxVideo01SubjectReference",
      docstring:
        "Generate video clips maintaining consistent, realistic facial features and identity across dynamic video content",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/kling-video/v1.6/standard/image-to-video": {
      className: "KlingVideoV16StandardImageToVideo",
      docstring: "Generate video clips from your images using Kling 1.6 (std)",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/sadtalker/reference": {
      className: "SadtalkerReference",
      docstring:
        "Learning Realistic 3D Motion Coefficients for Stylized Audio-Driven Single Image Talking Face Animation",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/minimax/video-01-live/image-to-video": {
      className: "MinimaxVideo01LiveImageToVideo",
      docstring:
        "Generate video clips from your images using MiniMax Video model",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/kling-video/v1.5/pro/image-to-video": {
      className: "KlingVideoV15ProImageToVideo",
      docstring: "Generate video clips from your images using Kling 1.5 (pro)",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/live-portrait": {
      className: "LivePortrait",
      docstring: "Transfer expression from a video to a portrait.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/musetalk": {
      className: "Musetalk",
      docstring:
        "MuseTalk is a real-time high quality audio-driven lip-syncing model. Use MuseTalk to animate a face with your own audio.",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/sadtalker": {
      className: "Sadtalker",
      docstring:
        "Learning Realistic 3D Motion Coefficients for Stylized Audio-Driven Single Image Talking Face Animation",
      tags: ["video", "animation", "image-to-video", "img2vid"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/fast-svd-lcm": {
      className: "FastSvdLcm",
      docstring:
        "Generate short video clips from your images using SVD v1.1 at Lightning Speed",
      tags: ["video", "animation", "image-to-video", "img2vid", "fast"],
      useCases: [
        "Animate static images",
        "Create engaging social media content",
        "Product demonstrations",
        "Marketing and promotional videos",
        "Visual storytelling"
      ]
    },

    "fal-ai/kling-video/v3/standard/image-to-video": {
      className: "KlingVideoV3StandardImageToVideo",
      docstring:
        "Kling Video V3 Standard generates videos from images with balanced quality and speed using the latest V3 model.",
      tags: [
        "video",
        "generation",
        "kling",
        "v3",
        "standard",
        "image-to-video"
      ],
      useCases: [
        "Animate static images into short video clips",
        "Create engaging social media content from photos",
        "Generate product demonstration videos",
        "Produce marketing and promotional videos",
        "Transform images into cinematic animations"
      ]
    },

    "fal-ai/kling-video/v3/pro/image-to-video": {
      className: "KlingVideoV3ProImageToVideo",
      docstring:
        "Kling Video V3 Pro generates professional quality videos from images with enhanced visual fidelity using the latest V3 model.",
      tags: ["video", "generation", "kling", "v3", "pro", "image-to-video"],
      useCases: [
        "Create professional-grade video animations from images",
        "Generate cinematic video content with precise motion",
        "Produce high-fidelity product showcase videos",
        "Animate images with enhanced visual quality",
        "Create premium video content for advertising"
      ]
    },
    "bytedance/seedance-2.0/image-to-video": {
      className: "BytedanceSeedance20ImageToVideo",
      docstring: "Animate images with ByteDance Seedance 2.0.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "seedance",
        "bytedance"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "bytedance/seedance-2.0/reference-to-video": {
      className: "BytedanceSeedance20ReferenceToVideo",
      docstring: "Reference-image-to-video with ByteDance Seedance 2.0.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "seedance",
        "bytedance",
        "reference"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "bytedance/seedance-2.0/fast/image-to-video": {
      className: "BytedanceSeedance20FastImageToVideo",
      docstring: "Fast image-to-video with ByteDance Seedance 2.0.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "seedance",
        "bytedance",
        "fast"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "bytedance/seedance-2.0/fast/reference-to-video": {
      className: "BytedanceSeedance20FastReferenceToVideo",
      docstring: "Fast reference-image-to-video with ByteDance Seedance 2.0.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "seedance",
        "bytedance",
        "fast",
        "reference"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "alibaba/happy-horse/image-to-video": {
      className: "AlibabaHappyHorseImageToVideo",
      docstring: "Animate images with Alibaba Happy Horse.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "happy-horse",
        "alibaba"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "alibaba/happy-horse/reference-to-video": {
      className: "AlibabaHappyHorseReferenceToVideo",
      docstring: "Reference-image-to-video with Alibaba Happy Horse.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "happy-horse",
        "alibaba",
        "reference"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/kling-video/o3/4k/image-to-video": {
      className: "KlingVideoO34kImageToVideo",
      docstring: "Kling Video O3 4K image-to-video.",
      tags: ["generation", "image-to-video", "img2vid", "kling", "4k"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/kling-video/o3/4k/reference-to-video": {
      className: "KlingVideoO34kReferenceToVideo",
      docstring: "Kling Video O3 4K reference-to-video.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "kling",
        "4k",
        "reference"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/kling-video/v3/4k/image-to-video": {
      className: "KlingVideoV34kImageToVideo",
      docstring: "Kling Video v3 4K image-to-video.",
      tags: ["generation", "image-to-video", "img2vid", "kling", "4k"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/lyra-2/zoom": {
      className: "Lyra2Zoom",
      docstring: "Lyra 2 Zoom: animate images with cinematic zoom.",
      tags: ["generation", "image-to-video", "img2vid", "lyra", "zoom"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/sora-2/characters": {
      className: "Sora2Characters",
      docstring:
        "Sora 2 Characters: image-to-video with consistent characters.",
      tags: ["generation", "image-to-video", "img2vid", "sora", "characters"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/pixverse/c1/reference-to-video": {
      className: "PixverseC1ReferenceToVideo",
      docstring: "Pixverse C1 reference-to-video.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "pixverse",
        "reference"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/pixverse/c1/transition": {
      className: "PixverseC1Transition",
      docstring: "Pixverse C1 transition video generation.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "pixverse",
        "transition"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/pixverse/v6/image-to-video": {
      className: "PixverseV6ImageToVideo",
      docstring: "Pixverse v6 image-to-video.",
      tags: ["generation", "image-to-video", "img2vid", "pixverse"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "alibaba/happy-horse/v1.1/image-to-video": {
      className: "HappyHorseV11ImageToVideo",
      docstring:
        "Happy Horse 1.1 is Alibaba's #1-ranked video model. This image-to-video endpoint animates a still image into 1080p video with synchronized native audio and multilingual lip-sync",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "alibaba",
        "happy",
        "horse"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "alibaba/happy-horse/v1.1/reference-to-video": {
      className: "HappyHorseV11ReferenceToVideo",
      docstring:
        "Happy Horse 1.1 is Alibaba's #1-ranked video model. This reference-to-video endpoint turns up to 9 reference images into 1080p video with synchronized native audio and multilingual lip-sync for consistent characters.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "alibaba",
        "happy",
        "horse",
        "reference"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "bytedance/seedance-2.0/mini/image-to-video": {
      className: "Seedance20MiniImageToVideo",
      docstring:
        "Seedance 2.0 Mini is a faster version of Seedance 2.0 that brings great performance and high generation speed at a lower cost.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "bytedance",
        "seedance",
        "mini"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "bytedance/seedance-2.0/mini/reference-to-video": {
      className: "Seedance20MiniReferenceToVideo",
      docstring:
        "Seedance 2.0 Mini is a faster version of Seedance 2.0 that brings great performance and high generation speed at a lower cost.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "bytedance",
        "seedance",
        "mini",
        "reference"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/bernini-r/reference-to-video": {
      className: "BerniniRReferenceToVideo",
      docstring:
        "Turn up to five reference images into one continuous, consistent video with Bernini-R, with smooth, stable camera motion and no scene cuts.",
      tags: ["generation", "image-to-video", "img2vid", "bernini", "reference"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/cosmos-predict-2.5/image-to-video": {
      className: "CosmosPredict25ImageToVideo",
      docstring:
        "Generate video from text and images using NVIDIA's 2B Cosmos Post-Trained Model",
      tags: ["generation", "image-to-video", "img2vid", "cosmos", "predict"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/davinci-magihuman": {
      className: "DavinciMagihuman",
      docstring:
        "Expressive facial performance, natural speech-expression coordination, realistic body motion, and accurate audio-video synchronization with DaVinci-MagiHuman model",
      tags: ["generation", "image-to-video", "img2vid", "davinci", "magihuman"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ffmpeg-api/images-to-video": {
      className: "FfmpegApiImagesToVideo",
      docstring:
        "A fal.ai endpoint that stitches an ordered list of images into an MP4 video by holding each image for a specified number of frames at a configurable frame rate",
      tags: ["generation", "image-to-video", "img2vid", "ffmpeg", "images"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/flashhead": {
      className: "Flashhead",
      docstring:
        "SoulX-FlashHead is a unified 1.3B-parameter framework designed for high-fidelity, infinite-length, and real-time streaming portrait video generation.",
      tags: ["generation", "image-to-video", "img2vid", "flashhead"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/heygen/avatar4/image-to-video": {
      className: "HeygenAvatar4ImageToVideo",
      docstring: "Heygen Photo Avatar 4 Model",
      tags: ["generation", "image-to-video", "img2vid", "heygen", "avatar4"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/kling-video/v3/turbo/pro/image-to-video": {
      className: "KlingVideoV3TurboProImageToVideo",
      docstring:
        "Generate high quality 1080p videos from images using Kling's Turbo 3.0 model, with improved lipsync and multishot generation capabilities.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "kling",
        "turbo",
        "pro"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/kling-video/v3/turbo/standard/image-to-video": {
      className: "KlingVideoV3TurboStandardImageToVideo",
      docstring:
        "Kling 3.0 Turbo Standard animates a first and last frame reference image into 720P video with native audio, delivering quick, affordable image-driven motion for fast turnaround",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "kling",
        "turbo",
        "standard"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ltx-2.3-22b/distilled/image-to-video": {
      className: "Ltx2322bDistilledImageToVideo",
      docstring:
        "Generate video with audio from images using LTX-2.3 Distilled",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "ltx",
        "22b",
        "distilled"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ltx-2.3-22b/distilled/image-to-video/lora": {
      className: "Ltx2322bDistilledImageToVideoLora",
      docstring:
        "Generate video with audio from images using LTX-2.3 Distilled and custom LoRA",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "ltx",
        "22b",
        "distilled",
        "lora"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ltx-2.3-22b/image-to-video": {
      className: "Ltx2322bImageToVideo",
      docstring: "Generate video with audio from images using LTX-2.3",
      tags: ["generation", "image-to-video", "img2vid", "ltx", "22b"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ltx-2.3-22b/image-to-video/lora": {
      className: "Ltx2322bImageToVideoLora",
      docstring:
        "Generate video with audio from images using LTX-2.3 and custom LoRA",
      tags: ["generation", "image-to-video", "img2vid", "ltx", "22b", "lora"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ltx-2.3-quality/image-to-video": {
      className: "Ltx23QualityImageToVideo",
      docstring:
        "Generate high-quality video with audio from images using LTX-2.3",
      tags: ["generation", "image-to-video", "img2vid", "ltx", "quality"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ltx-2.3-quality/image-to-video/lora": {
      className: "Ltx23QualityImageToVideoLora",
      docstring:
        "Generate high-quality video with audio from images using LTX-2.3 and custom LoRA",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "ltx",
        "quality",
        "lora"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ltx-2.3-quality/ingredient": {
      className: "Ltx23QualityIngredient",
      docstring:
        "Generate high-quality video with audio from reference, character sheet, storyboard using LTX-2.3",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "ltx",
        "quality",
        "ingredient"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ltx-2.3/image-to-video": {
      className: "Ltx23ImageToVideo",
      docstring:
        "LTX-2.3 is a high-quality, fast AI video model available in Pro and Fast variants for text-to-video, image-to-video, and audio-to-video.",
      tags: ["generation", "image-to-video", "img2vid", "ltx"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ltx-2.3/image-to-video/fast": {
      className: "Ltx23ImageToVideoFast",
      docstring:
        "LTX-2.3 is a high-quality, fast AI video model available in Pro and Fast variants for text-to-video, image-to-video, and audio-to-video.",
      tags: ["generation", "image-to-video", "img2vid", "ltx", "fast"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/pixverse/c1/image-to-video": {
      className: "PixverseC1ImageToVideo",
      docstring:
        "Animate images into cinematic videos with PixVerse C1, supporting 1080p resolution and native audio generation.",
      tags: ["generation", "image-to-video", "img2vid", "pixverse", "c1"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/pixverse/v6/transition": {
      className: "PixverseV6Transition",
      docstring: "Pixverse's latest v6 Model.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "pixverse",
        "v6",
        "transition"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/sync-lipsync/v3/image-to-video": {
      className: "SyncLipsyncV3ImageToVideo",
      docstring:
        "sync-3 image to video turns a single still into a talking character, and works with any illustration or animated frame paired with a voice track",
      tags: ["generation", "image-to-video", "img2vid", "sync", "lipsync"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/veo3.1/lite/first-last-frame-to-video": {
      className: "Veo31LiteFirstLastFrameToVideo",
      docstring:
        "Veo 3.1 Lite balances practical utility with professional capabilities, supporting Text-to-Video and Image-to-Video",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "veo3",
        "first",
        "last",
        "frame"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/veo3.1/lite/image-to-video": {
      className: "Veo31LiteImageToVideo",
      docstring:
        "Veo 3.1 Lite balances practical utility with professional capabilities, supporting Text-to-Video and Image-to-Video",
      tags: ["generation", "image-to-video", "img2vid", "veo3"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/vidu/q3/image-to-video": {
      className: "ViduQ3ImageToVideo",
      docstring: "Vidu's latest Q3 pro models.",
      tags: ["generation", "image-to-video", "img2vid", "vidu", "q3"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/vidu/q3/image-to-video/turbo": {
      className: "ViduQ3ImageToVideoTurbo",
      docstring: "Vidu's Q3 Turbo Model",
      tags: ["generation", "image-to-video", "img2vid", "vidu", "q3", "turbo"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/vidu/q3/reference-to-video/mix": {
      className: "ViduQ3ReferenceToVideoMix",
      docstring: "Vidu's latest Q3 Reference to Video Mix model",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "vidu",
        "q3",
        "reference",
        "mix"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/wan/v2.7/image-to-video": {
      className: "WanV27ImageToVideo",
      docstring:
        "Wan 2.7 is the latest generation AI video model, delivering enhanced motion smoothness, superior scene fidelity, and greater visual coherence.",
      tags: ["generation", "image-to-video", "img2vid", "wan"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/wan/v2.7/reference-to-video": {
      className: "WanV27ReferenceToVideo",
      docstring:
        "Wan 2.7 is the latest generation AI video model, delivering enhanced motion smoothness, superior scene fidelity, and greater visual coherence.",
      tags: ["generation", "image-to-video", "img2vid", "wan", "reference"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "google/gemini-omni-flash/image-to-video": {
      className: "GeminiOmniFlashImageToVideo",
      docstring:
        "Animates a still image into video with audio. Extends a single frame into coherent motion, grounded in Gemini's physical understanding of how scenes and subjects behave.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "google",
        "gemini",
        "omni",
        "flash"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "google/gemini-omni-flash/reference-to-video": {
      className: "GeminiOmniFlashReferenceToVideo",
      docstring:
        "Generates video with audio from combined multimodal references. Accepts text, images, audio, and video together as input to guide subject, motion, style, and sound in the output.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "google",
        "gemini",
        "omni",
        "flash",
        "reference"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "google/gemini-omni-flash/v1.1/image-to-video": {
      className: "GeminiOmniFlashV11ImageToVideo",
      docstring:
        "Gemini Omni Flash 1.1 animates a still into video with synchronized audio, optionally toward an end frame.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "google",
        "gemini",
        "omni",
        "flash"
      ],
      useCases: [
        "Animate key art with sound",
        "Interpolate between a first and last frame",
        "Add motion to product photography",
        "Turn a generated still into a clip",
        "Produce social cuts from one frame"
      ]
    },
    "google/gemini-omni-flash/v1.1/reference-to-video": {
      className: "GeminiOmniFlashV11ReferenceToVideo",
      docstring:
        "Gemini Omni Flash 1.1 generates video from images, videos, and text together, keeping a character's face, clothing, and voice across the result.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "google",
        "gemini",
        "omni",
        "flash",
        "reference"
      ],
      useCases: [
        "Hold a character across a sequence",
        "Combine stills and footage in one prompt",
        "Carry a voice through a generated shot",
        "Recast a reference clip with new subjects",
        "Generate a shot from mixed references"
      ]
    },
    "luma/agent/ray/v3.2/image-to-video": {
      className: "LumaAgentRayV32ImageToVideo",
      docstring:
        "Luma Ray 3.2 animates a source image into cinematic motion guided by a text prompt, preserving the starting frame's look while controlling resolution, duration, and seamless looping.",
      tags: ["generation", "image-to-video", "img2vid", "luma", "agent", "ray"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "nvidia/cosmos-3-super/image-to-video": {
      className: "Cosmos3SuperImageToVideo",
      docstring:
        "Cosmos3 is a collection of Omnimodal world models capable of generating dynamic, high-quality video, image, audio, and action commands from combinations of text, image, video, and action trajectory inputs.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "nvidia",
        "cosmos",
        "super"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "xai/grok-imagine-video/image-to-video": {
      className: "GrokImagineVideoImageToVideo",
      docstring:
        "Generate videos from images with audio using xAI's Grok Imagine Video model.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "xai",
        "grok",
        "imagine"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "xai/grok-imagine-video/reference-to-video": {
      className: "GrokImagineVideoReferenceToVideo",
      docstring:
        "Generate videos using multiple reference images with xAI's Grok Imagine video model",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "xai",
        "grok",
        "imagine",
        "reference"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "xai/grok-imagine-video/v1.5/image-to-video": {
      className: "GrokImagineVideoV15ImageToVideo",
      docstring:
        "Generate videos from images with audio using xAI's Grok Imagine 1.5 Video model.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "xai",
        "grok",
        "imagine"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },

    "alibaba/wan-3.0/image-to-video": {
      className: "Wan30ImageToVideo",
      docstring:
        "Wan 3.0 animates a still image into video while keeping the source composition and identity.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "video",
        "wan",
        "wan-3"
      ],
      useCases: [
        "Animate a product photo",
        "Bring a character illustration to life",
        "Add camera movement to a still",
        "Turn concept art into motion",
        "Extend a photo into a short clip"
      ]
    },

    "alibaba/wan-3.0/reference-to-video": {
      className: "Wan30ReferenceToVideo",
      docstring:
        "Wan 3.0 generates video that follows reference images for character, style, and scene consistency.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "video",
        "reference",
        "wan",
        "wan-3"
      ],
      useCases: [
        "Keep one character consistent across shots",
        "Lock a visual style from references",
        "Reuse a set across scenes",
        "Generate variations of a referenced subject",
        "Match brand art direction in video"
      ]
    },

    "alibaba/wan-3.0-prime/image-to-video": {
      className: "Wan30PrimeImageToVideo",
      docstring:
        "Wan 3.0 Prime animates a still image into video with rapid turnaround and natural motion.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "video",
        "wan",
        "wan-3",
        "fast"
      ],
      useCases: [
        "Animate stills quickly for review",
        "Add motion to product photography",
        "Preview an animation direction",
        "Generate looping clips from art",
        "Batch-animate a photo set"
      ]
    },

    "bytedance/seedance-2.5/image-to-video": {
      className: "BytedanceSeedance25ImageToVideo",
      docstring:
        "Seedance 2.5 animates one still into a native 30-second clip at up to 720p without multi-clip stitching.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "video",
        "seedance",
        "bytedance",
        "long-form"
      ],
      useCases: [
        "Extend a single frame into a long take",
        "Animate key art into a full shot",
        "Produce drift-free long animation",
        "Turn a photo into a 30-second clip",
        "Generate continuous motion from a still"
      ]
    },

    "bytedance/seedance-2.5/reference-to-video": {
      className: "BytedanceSeedance25ReferenceToVideo",
      docstring:
        "Seedance 2.5 generates video from up to 50 image, video, audio, and style references, locking character and palette across a 30-second take.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "video",
        "reference",
        "seedance",
        "bytedance",
        "long-form"
      ],
      useCases: [
        "Lock a character across a long take",
        "Hold a set and palette consistent",
        "Drive video from many reference inputs",
        "Match an existing production look",
        "Generate continuity-safe scenes"
      ]
    },

    "lightricks/ltx-2.5/image-to-video/fast": {
      className: "Ltx25ImageToVideoFast",
      docstring:
        "LTX 2.5 animates a still into video with synchronized audio in a speed-optimized pass.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "video",
        "ltx",
        "ltx-2-5",
        "audio",
        "fast"
      ],
      useCases: [
        "Preview how a still will animate",
        "Iterate on motion direction cheaply",
        "Animate key art with sound",
        "Batch-draft clips from a photo set",
        "Test a shot before a quality render"
      ]
    },

    "lightricks/ltx-2.5/image-to-video/pro": {
      className: "Ltx25ImageToVideoPro",
      docstring:
        "LTX 2.5 animates a still into video with synchronized audio in a quality-optimized pass.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "video",
        "ltx",
        "ltx-2-5",
        "audio",
        "quality"
      ],
      useCases: [
        "Deliver a final animated still",
        "Produce high-fidelity motion from key art",
        "Animate product photography with sound",
        "Finish an approved motion draft",
        "Create polished clips from images"
      ]
    },

    "minimax/h3/image-to-video/lora": {
      className: "MinimaxH3ImageToVideoLora",
      docstring:
        "MiniMax H3 animates an image into video with synchronized audio, with LoRA support for subject consistency.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "video",
        "minimax",
        "h3",
        "lora",
        "audio"
      ],
      useCases: [
        "Animate a still with a trained subject",
        "Hold character identity across clips",
        "Apply a custom style to animation",
        "Generate video with matching audio",
        "Produce consistent series content"
      ]
    },

    "minimax/h3-max/image-to-video/lora": {
      className: "MinimaxH3MaxImageToVideoLora",
      docstring:
        "MiniMax H3 Max animates a still into video with trained LoRAs applied at adjustable strength.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "video",
        "minimax",
        "h3",
        "lora"
      ],
      useCases: [
        "Animate a still with a trained subject",
        "Hold character identity across clips",
        "Apply a custom style to animation",
        "Stack several LoRAs on one shot",
        "Produce consistent series content"
      ]
    },

    "mirage-api/avatar-x/reference-to-video": {
      className: "AvatarXReferenceToVideo",
      docstring:
        "Avatar X generates a talking-head video from reference material, preserving the referenced identity.",
      tags: [
        "generation",
        "image-to-video",
        "img2vid",
        "video",
        "avatar",
        "lipsync",
        "talking-head",
        "reference",
        "mirage"
      ],
      useCases: [
        "Animate a reference portrait as a presenter",
        "Keep one avatar identity across videos",
        "Produce lip-synced spokesperson clips",
        "Reuse a cast member in new scripts",
        "Generate consistent avatar series"
      ]
    },

    "bytedance/seedance-2.5/us/image-to-video": {
      className: "Seedance25UsImageToVideo",
      docstring:
        "US-hosted Seedance 2.5 animates a still image into video with synchronized audio and an optional end frame, up to 30 seconds.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "seedance",
        "bytedance",
        "us"
      ],
      useCases: [
        "Animate a still with native audio",
        "Keep generation on US infrastructure",
        "Control a shot's first and last frame",
        "Produce long single takes",
        "Turn product photos into clips"
      ]
    },

    "bytedance/seedance-2.5/us/reference-to-video": {
      className: "Seedance25UsReferenceToVideo",
      docstring:
        "US-hosted Seedance 2.5 generates video with native audio from up to 30 images, 10 videos, and 10 audio references.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "seedance",
        "bytedance",
        "us",
        "reference"
      ],
      useCases: [
        "Keep a cast consistent across shots",
        "Keep generation on US infrastructure",
        "Edit or extend a clip with references",
        "Match a reference video's motion",
        "Combine voice, image, and video references"
      ]
    },

    "bytedance/seedance-2.0/us/image-to-video": {
      className: "Seedance20UsImageToVideo",
      docstring:
        "US-hosted Seedance 2.0 animates a still image into video with synchronized audio and optional start and end frames.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "seedance",
        "bytedance",
        "us"
      ],
      useCases: [
        "Animate a still with native audio",
        "Keep generation on US infrastructure",
        "Control a shot's first and last frame",
        "Turn product photos into clips",
        "Animate storyboard frames"
      ]
    },

    "bytedance/seedance-2.0/us/reference-to-video": {
      className: "Seedance20UsReferenceToVideo",
      docstring:
        "US-hosted Seedance 2.0 generates video with native audio from up to 9 images, 3 videos, and 3 audio references.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "seedance",
        "bytedance",
        "us",
        "reference"
      ],
      useCases: [
        "Keep a cast consistent across shots",
        "Keep generation on US infrastructure",
        "Match a reference video's motion",
        "Combine voice, image, and video references",
        "Generate a shot from a mood board"
      ]
    },

    "minimax/h3-max/lip-sync/image-to-video": {
      className: "MinimaxH3MaxLipSyncImageToVideo",
      docstring:
        "H3 Max generates a talking video from an image and an audio track, synchronizing mouth movement to the speech.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "minimax",
        "h3",
        "lipsync",
        "avatar"
      ],
      useCases: [
        "Make a portrait speak a voiceover",
        "Produce talking-head explainers",
        "Animate a character with dialogue",
        "Localize a presenter into other languages",
        "Create avatar videos from a photo"
      ]
    },

    "minimax/h3-max/camera-controls": {
      className: "MinimaxH3MaxCameraControls",
      docstring:
        "H3 Max animates a single image with keyframed control over the camera's orbit, elevation, and distance.",
      tags: [
        "video",
        "generation",
        "image-to-video",
        "img2vid",
        "minimax",
        "h3",
        "camera"
      ],
      useCases: [
        "Orbit around a product shot",
        "Push in on a subject on cue",
        "Design a precise camera move from a still",
        "Produce turntable-style reveals",
        "Match a planned camera path"
      ]
    }
  }
};
