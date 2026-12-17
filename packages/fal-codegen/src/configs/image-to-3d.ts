import type { ModuleConfig } from "../types.js";

export const config: ModuleConfig = {
  configs: {
    "hunyuan-3d/v3.6/image-to-3d": {
      className: "Hunyuan3dV36ImageTo3d",
      docstring:
        "Hunyuan 3D v3.6 generates 3D models from reference images, supporting geometry-only output or textured meshes with optional PBR materials.",
      tags: [
        "image-to-3d",
        "hunyuan-3d",
        "3d-generation",
        "geometry",
        "textures"
      ]
    },

    "hyper3d/lowpoly/image-to-3d": {
      className: "Hyper3dLowpolyImageTo3d",
      docstring:
        "Hyper3D Low Poly generates low-poly 3D models from reference images, with optional texture generation and support for triangle or quad topology.",
      tags: ["image-to-3d", "hyper3d", "3d", "low-poly", "topology", "textures"]
    },

    "meshy/relief": {
      className: "MeshyRelief",
      docstring:
        "Meshy Relief converts an image into a 3D relief model with a raised surface and a flat back.",
      tags: ["image-to-3d", "meshy", "3d", "relief"]
    },

    "meshy/t2.5/image-to-3d": {
      className: "MeshyT25ImageTo3d",
      docstring: "Meshy T2.5 is Meshy's latest Smart Topology model.",
      tags: [
        "image-to-3d",
        "meshy",
        "3d",
        "smart-topology",
        "low-poly",
        "textures"
      ]
    },

    "meshy/t2/image-to-3d": {
      className: "MeshyT2ImageTo3d",
      docstring: "Meshy T2 is Meshy's faster Smart Topology model.",
      tags: [
        "image-to-3d",
        "meshy",
        "3d",
        "smart-topology",
        "low-poly",
        "textures"
      ]
    },

    "meshy/v7.5/image-to-3d": {
      className: "MeshyV75ImageTo3d",
      docstring:
        "Meshy 7.5 generates detailed 3D models from a single reference image, reconstructing object shapes, surface details, and raised or engraved lettering as geometry.",
      tags: ["image-to-3d", "meshy", "3d", "textures", "pbr"]
    },

    "meshy/v7.5/multi-image-to-3d": {
      className: "MeshyV75MultiImageTo3d",
      docstring:
        "Meshy 7.5 generates detailed 3D models from multiple reference images, combining different viewpoints to reconstruct object geometry and surface details.",
      tags: [
        "image-to-3d",
        "meshy",
        "3d",
        "multi-image-to-3d",
        "textures",
        "pbr"
      ]
    },

    "microsoft/moge-2": {
      className: "Moge2",
      docstring:
        "Estimates metric 3D geometry from a single image, returning a point map, depth, a validity mask and the camera field of view, with surface normals on the normal-capable checkpoints.",
      tags: [
        "image-to-3d",
        "microsoft",
        "depth-estimation",
        "monocular-geometry",
        "point-cloud",
        "surface-normals"
      ]
    },

    "microsoft/moge-3": {
      className: "Moge3",
      docstring:
        "Estimates metric 3D geometry from a single image, returning a point map, depth, surface normals, a validity mask and the camera field of view.",
      tags: [
        "image-to-3d",
        "microsoft",
        "depth-estimation",
        "monocular-geometry",
        "point-cloud",
        "surface-normals"
      ]
    },

    "speridlabs/idol": {
      className: "SperidlabsIdol",
      docstring:
        "Idol by Sperid Labs turns a single image of an object into a 3D Gaussian splat, with a GLB point-cloud preview.",
      tags: ["image-to-3d", "speridlabs", "3d", "gaussian-splat"]
    },

    "speridlabs/idol/max": {
      className: "SperidlabsIdolMax",
      docstring:
        "Turn one image into a game-ready 3D mesh with clean geometry and a sharp repainted texture, with an optional rig and animations.",
      tags: [
        "image-to-3d",
        "speridlabs",
        "3d",
        "game-assets",
        "rigging",
        "animation"
      ]
    },

    "speridlabs/idol/max/turbo": {
      className: "SperidlabsIdolMaxTurbo",
      docstring:
        "Turn one image into a game-ready 3D mesh in about 20 seconds, with an optional rig and animations.",
      tags: [
        "image-to-3d",
        "speridlabs",
        "3d",
        "game-assets",
        "rigging",
        "animation"
      ]
    },

    "tripo3d/h3.5/image-to-3d": {
      className: "Tripo3dH35ImageTo3d",
      docstring:
        "Tripo H3.5 generates detailed 3D models from a single reference image, preserving proportions, complex poses, fine structures, and clear separation between parts.",
      tags: ["image-to-3d", "tripo3d", "3d", "geometry", "high-fidelity"]
    },

    "tripo3d/h3.5/multiview-to-3d": {
      className: "Tripo3dH35MultiviewTo3d",
      docstring:
        "Tripo H3.5 generates detailed 3D models from multiple reference views, capturing proportions, fine structures, and spatial relationships across different angles.",
      tags: [
        "image-to-3d",
        "tripo3d",
        "3d",
        "multiview-to-3d",
        "geometry",
        "high-fidelity"
      ]
    },

    "fal-ai/trellis-2": {
      className: "Trellis2",
      docstring: "Trellis 2",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/hunyuan3d-v3/sketch-to-3d": {
      className: "Hunyuan3DV3SketchTo3D",
      docstring: "Hunyuan3d V3",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/hunyuan3d-v3/image-to-3d": {
      className: "Hunyuan3DV3ImageTo3D",
      docstring: "Hunyuan3d V3",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/sam-3/3d-body": {
      className: "Sam33DBody",
      docstring: "Sam 3",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/sam-3/3d-objects": {
      className: "Sam33DObjects",
      docstring: "Sam 3",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/omnipart": {
      className: "Omnipart",
      docstring: "Omnipart",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/bytedance/seed3d/image-to-3d": {
      className: "BytedanceSeed3DImageTo3D",
      docstring: "Bytedance",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/meshy/v5/multi-image-to-3d": {
      className: "MeshyV5MultiImageTo3D",
      docstring: "Meshy 5 Multi",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/meshy/v6-preview/image-to-3d": {
      className: "MeshyV6PreviewImageTo3D",
      docstring: "Meshy 6 Preview",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/hyper3d/rodin/v2": {
      className: "Hyper3DRodinV2",
      docstring: "Hyper3d",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/hunyuan_world/image-to-world": {
      className: "Hunyuan_WorldImageToWorld",
      docstring: "Hunyuan World",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "tripo3d/tripo/v2.5/multiview-to-3d": {
      className: "Tripo3dTripoV25MultiviewTo3d",
      docstring:
        "State of the art Multiview to 3D Object generation. Generate 3D models from multiple images!",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/hunyuan3d-v21": {
      className: "Hunyuan3dV21",
      docstring:
        "Hunyuan3D-2.1 is a scalable 3D asset creation system that advances state-of-the-art 3D generation through Physically-Based Rendering (PBR).",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/trellis/multi": {
      className: "TrellisMulti",
      docstring:
        "Generate 3D models from multiple images using Trellis. A native 3D generative model enabling versatile and high-quality 3D asset creation.",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "tripo3d/tripo/v2.5/image-to-3d": {
      className: "Tripo3dTripoV25ImageTo3d",
      docstring:
        "State of the art Image to 3D Object generation. Generate 3D model from a single image!",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/hunyuan3d/v2/multi-view": {
      className: "Hunyuan3dV2MultiView",
      docstring:
        "Generate 3D models from your images using Hunyuan 3D. A native 3D generative model enabling versatile and high-quality 3D asset creation.",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/hunyuan3d/v2/mini": {
      className: "Hunyuan3dV2Mini",
      docstring:
        "Generate 3D models from your images using Hunyuan 3D. A native 3D generative model enabling versatile and high-quality 3D asset creation.",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/hunyuan3d/v2/turbo": {
      className: "Hunyuan3dV2Turbo",
      docstring:
        "Generate 3D models from your images using Hunyuan 3D. A native 3D generative model enabling versatile and high-quality 3D asset creation.",
      tags: ["3d", "generation", "image-to-3d", "modeling", "fast"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/hunyuan3d/v2/mini/turbo": {
      className: "Hunyuan3dV2MiniTurbo",
      docstring:
        "Generate 3D models from your images using Hunyuan 3D. A native 3D generative model enabling versatile and high-quality 3D asset creation.",
      tags: ["3d", "generation", "image-to-3d", "modeling", "fast"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/hunyuan3d/v2": {
      className: "Hunyuan3dV2",
      docstring:
        "Generate 3D models from your images using Hunyuan 3D. A native 3D generative model enabling versatile and high-quality 3D asset creation.",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/hunyuan3d/v2/multi-view/turbo": {
      className: "Hunyuan3dV2MultiViewTurbo",
      docstring:
        "Generate 3D models from your images using Hunyuan 3D. A native 3D generative model enabling versatile and high-quality 3D asset creation.",
      tags: ["3d", "generation", "image-to-3d", "modeling", "fast"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/hyper3d/rodin": {
      className: "Hyper3dRodin",
      docstring:
        "Rodin by Hyper3D generates realistic and production ready 3D models from text or images.",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/trellis": {
      className: "Trellis",
      docstring:
        "Generate 3D models from your images using Trellis. A native 3D generative model enabling versatile and high-quality 3D asset creation.",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/triposr": {
      className: "Triposr",
      docstring: "State of the art Image to 3D Object generation",
      tags: ["3d", "generation", "image-to-3d", "modeling"],
      useCases: [
        "3D model generation from photos",
        "Product 3D visualization",
        "AR/VR content creation",
        "Game asset generation",
        "Architectural visualization"
      ]
    },
    "fal-ai/meshy/v6/multi-image-to-3d": {
      className: "MeshyV6MultiImageTo3d",
      docstring: "Meshy v6: multi-image to 3D mesh generation.",
      tags: ["3d", "generation", "image-to-3d", "meshy", "modeling"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/hunyuan-3d/v3.1/pro/image-to-3d": {
      className: "Hunyuan3dV31ProImageTo3d",
      docstring: "Generate 3D models from images with Hunyuan 3D Pro",
      tags: ["generation", "image-to-3d", "3d", "mesh", "hunyuan", "pro"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d": {
      className: "Hunyuan3dV31RapidImageTo3d",
      docstring: "Rapidly generate 3D models from images using Hunyuan 3D.",
      tags: ["generation", "image-to-3d", "3d", "mesh", "hunyuan", "rapid"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/hyper3d/rodin/v2.5": {
      className: "Hyper3dRodinV25",
      docstring:
        "Rodin V2.5 by Hyper3D generates realistic and production ready 3D models from text or images.",
      tags: ["generation", "image-to-3d", "3d", "mesh", "hyper3d", "rodin"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/hyper3d/rodin/v2.5/fast": {
      className: "Hyper3dRodinV25Fast",
      docstring:
        "Rodin V2.5 by Hyper3D generates realistic and production ready 3D models from text or images. Do fast prototyping using the fast model.",
      tags: [
        "generation",
        "image-to-3d",
        "3d",
        "mesh",
        "hyper3d",
        "rodin",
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
    "fal-ai/meshy/v6/image-to-3d": {
      className: "MeshyV6ImageTo3d",
      docstring:
        "Meshy-6 is the latest model from Meshy. It generates realistic and production ready 3D models.",
      tags: ["generation", "image-to-3d", "3d", "mesh", "meshy", "v6"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/pixal3d": {
      className: "Pixal3d",
      docstring:
        "Pixal3D turns a single image into a high-fidelity 3D model with detailed geometry and realistic textures.",
      tags: ["generation", "image-to-3d", "3d", "mesh", "pixal3d"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/reconviagen-0.5": {
      className: "Reconviagen05",
      docstring:
        "Generate 3D models from one or more images using ReconViaGen 0.5",
      tags: ["generation", "image-to-3d", "3d", "mesh", "reconviagen"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/trellis-2-lora": {
      className: "Trellis2Lora",
      docstring: "Run inference on LoRA adapters for TRELLIS.2 model",
      tags: ["generation", "image-to-3d", "3d", "mesh", "trellis", "lora"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/trellis-2/retexture": {
      className: "Trellis2Retexture",
      docstring:
        "Generate 3D models from your images using Trellis 2. A native 3D generative model enabling versatile and high-quality 3D asset creation.",
      tags: ["generation", "image-to-3d", "3d", "mesh", "trellis", "retexture"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "tripo3d/h3.1/image-to-3d": {
      className: "H31ImageTo3d",
      docstring:
        "Generate high-quality 3D models from a single image using Tripo H3.1.",
      tags: ["generation", "image-to-3d", "3d", "mesh", "tripo3d", "h3"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "tripo3d/h3.1/multiview-to-3d": {
      className: "H31MultiviewTo3d",
      docstring:
        "Generate 3D models from multiple view images using Tripo H3.1.",
      tags: [
        "generation",
        "image-to-3d",
        "3d",
        "mesh",
        "tripo3d",
        "h3",
        "multiview"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "tripo3d/p1/image-to-3d": {
      className: "P1ImageTo3d",
      docstring: "Generate 3D models from a single image using Tripo P1.",
      tags: ["generation", "image-to-3d", "3d", "mesh", "tripo3d", "p1"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "tripo3d/triposplat": {
      className: "Triposplat",
      docstring:
        "TripoSplat is an open-source model from TripoAI / VAST AI Research that converts a single 2D image into high-quality 3D Gaussians using a novel learned density-control approach",
      tags: [
        "generation",
        "image-to-3d",
        "3d",
        "mesh",
        "tripo3d",
        "triposplat"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },

    "hitem3d/hi3d/image-to-3d": {
      className: "Hi3dImageTo3d",
      docstring: "Hi3D generates a 3D model from a single image.",
      tags: ["generation", "image-to-3d", "3d", "mesh", "hi3d"],
      useCases: [
        "Turn a product photo into a mesh",
        "Generate 3D props from concept art",
        "Build game assets from references",
        "Prototype a model from one photo",
        "Create printable geometry from an image"
      ]
    },

    "hitem3d/hi3d/multi-view-to-3d": {
      className: "Hi3dMultiViewTo3d",
      docstring:
        "Hi3D generates a 3D model from several view images of one object.",
      tags: ["generation", "image-to-3d", "multiview", "3d", "mesh", "hi3d"],
      useCases: [
        "Reconstruct an object from photos",
        "Build a mesh from turntable shots",
        "Improve accuracy over single-image 3D",
        "Digitize a physical product",
        "Generate game assets from reference sheets"
      ]
    },

    "hitem3d/hi3d/v3.0/image-to-3d": {
      className: "Hi3dV30ImageTo3d",
      docstring: "Hi3D V3.0 generates a 3D model from a single image.",
      tags: ["generation", "image-to-3d", "3d", "mesh", "hi3d", "v3"],
      useCases: [
        "Generate a mesh from one photo",
        "Convert concept art to 3D",
        "Produce game-ready props",
        "Prototype geometry for print",
        "Rebuild an object from a reference"
      ]
    },

    "hitem3d/hi3d/v3.0/multi-view-to-3d": {
      className: "Hi3dV30MultiViewTo3d",
      docstring:
        "Hi3D V3.0 generates a 3D model from several view images of one object.",
      tags: [
        "generation",
        "image-to-3d",
        "multiview",
        "3d",
        "mesh",
        "hi3d",
        "v3"
      ],
      useCases: [
        "Reconstruct an object from multiple angles",
        "Digitize a product for a catalog",
        "Build accurate meshes from photo sets",
        "Generate assets from reference sheets",
        "Capture geometry without a scanner"
      ]
    },

    "meshy/v7/image-to-3d": {
      className: "MeshyV7ImageTo3d",
      docstring:
        "Meshy V7 turns a single image into a textured PBR-ready mesh with game-ready topology.",
      tags: ["generation", "image-to-3d", "3d", "mesh", "pbr", "meshy"],
      useCases: [
        "Convert concept art to a game asset",
        "Generate a mesh from a product photo",
        "Produce PBR textures automatically",
        "Control polygon count for engines",
        "Prototype 3D from a single image"
      ]
    },

    "meshy/v7/multi-image-to-3d": {
      className: "MeshyV7MultiImageTo3d",
      docstring:
        "Meshy V7 reconstructs a textured mesh from several angle views of one object, with polygon control.",
      tags: [
        "generation",
        "image-to-3d",
        "multiview",
        "3d",
        "mesh",
        "pbr",
        "meshy"
      ],
      useCases: [
        "Reconstruct an object from photo sets",
        "Improve fidelity over single-image 3D",
        "Digitize props for a game",
        "Produce game-ready topology from photos",
        "Capture geometry without a scanner"
      ]
    },

    "tripo3d/p2/image-to-3d": {
      className: "TripoP2ImageTo3d",
      docstring:
        "Tripo P2 generates a 3D model from a single image, with optional PBR textures, adjustable face count, and triangle or quad topology.",
      tags: ["3d", "generation", "image-to-3d", "tripo", "mesh"],
      useCases: [
        "Turn a product photo into a 3D model",
        "Convert concept art into a mesh",
        "Produce quad meshes from a reference",
        "Create textured assets for a scene",
        "Build 3D props from sketches"
      ]
    },

    "meshy/v7.1/image-to-3d": {
      className: "MeshyV71ImageTo3d",
      docstring:
        "Meshy 7.1 generates a 3D model from a single image, with standard, low-poly, and Smart Topology modes, optional PBR textures, and geometry resolution up to 4K.",
      tags: ["3d", "generation", "image-to-3d", "meshy", "mesh"],
      useCases: [
        "Turn a reference image into a 3D asset",
        "Produce low-poly models for games",
        "Generate rigged or animated characters",
        "Create PBR-textured props",
        "Convert concept art into a mesh"
      ]
    },

    "meshy/v7.1/multi-image-to-3d": {
      className: "MeshyV71MultiImageTo3d",
      docstring:
        "Meshy 7.1 generates a textured 3D model from one to four views of the same object, with polygon count, topology, symmetry, and PBR controls.",
      tags: ["3d", "generation", "image-to-3d", "meshy", "multi-view", "mesh"],
      useCases: [
        "Reconstruct an object from several photos",
        "Model a product from front, side, and back views",
        "Improve geometry over a single-image result",
        "Produce symmetric character meshes",
        "Create PBR-textured assets from turnarounds"
      ]
    }
  }
};
