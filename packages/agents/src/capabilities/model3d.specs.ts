/**
 * The `model3d` module's specs — data only, no implementation.
 *
 * Split out for the same reason every other module splits: the registry's
 * eager spec table imports this file and never the implementation, so nothing
 * `model3d.ts` pulls in reaches the entry graph.
 */

import type { JsonSchema } from "@nodetool-ai/runtime";
import type { CapabilitySpec } from "./types.js";

export const DEFAULT_LIMIT = 20;

export const MAX_LIMIT = 100;

/** Operations one `edit_model3d` call may apply. */
export const MAX_OPS = 60;

const MODEL_ID_PROPERTY = {
  type: "string" as const,
  description:
    "The 3D model's asset id, from list_model3ds or create_model3d. An " +
    "`asset://<id>.glb` URI is accepted too."
};

const TARGET_PROPERTY = {
  type: "string" as const,
  description: "The object's uuid or its name (case-insensitive)."
};

const VEC3_PROPERTY = {
  type: "array" as const,
  items: { type: "number" as const },
  minItems: 3,
  maxItems: 3,
  description: "An [x, y, z] triple."
};

export const LIST_MODEL3DS_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description: "Only models whose name contains this text (case-insensitive)."
    },
    limit: {
      type: "number",
      description: `Max models to return (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`
    }
  }
};

export const listModel3dsSpec: CapabilitySpec = {
  name: "list_model3ds",
  description:
    "List the 3D models (.glb/.gltf assets) in the library, newest first, " +
    "with each one's asset id, name, content type and size. The starting " +
    "point for every other 3D capability, which address a model by asset id.",
  inputSchema: LIST_MODEL3DS_SCHEMA,
  category: "read",
  userMessage: () => "Listing 3D models"
};

export const CREATE_MODEL3D_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "File name for the new model, e.g. \"studio.gltf\"."
    },
    ops: {
      type: "array",
      items: { type: "object" },
      description:
        "Optional scene operations to apply to the new document, in the same " +
        "form edit_model3d takes. A scene built in one call."
    }
  },
  required: ["name"]
};

export const createModel3dSpec: CapabilitySpec = {
  name: "create_model3d",
  description:
    "Create a 3D model asset holding an empty glTF scene, optionally " +
    "applying scene operations to it in the same call. Returns the asset id " +
    "to pass to get_model3d and edit_model3d. Use this when there is nothing " +
    "to start from; to change an existing model, edit it in place instead.",
  inputSchema: CREATE_MODEL3D_SCHEMA,
  category: "write",
  userMessage: (params) => `Creating 3D model ${String(params["name"])}`
};

export const GET_MODEL3D_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    model_id: MODEL_ID_PROPERTY
  },
  required: ["model_id"]
};

export const getModel3dSpec: CapabilitySpec = {
  name: "get_model3d",
  description:
    "List every object in a 3D model's scene with its uuid, name, type, " +
    "visibility, transform (position, rotation in degrees, scale) and " +
    "material color, a figure's body, pose, entityId and label, a camera's " +
    "lens, plus the scene's world-space bounds. Call this first to " +
    "see what is in a model and to get the uuids the edit operations take. " +
    "This is the headless twin of ui_3d_list_scene, and needs no open editor.",
  inputSchema: GET_MODEL3D_SCHEMA,
  category: "read",
  userMessage: (params) => `Reading 3D model ${String(params["model_id"])}`
};

export const EDIT_MODEL3D_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    model_id: MODEL_ID_PROPERTY,
    ops: {
      type: "array",
      description: `Operations to apply in order (at most ${MAX_OPS}).`,
      items: {
        type: "object",
        properties: {
          op: {
            type: "string",
            enum: [
              "add_object",
              "add_model",
              "delete_object",
              "set_transform",
              "set_visibility",
              "rename_object",
              "set_material_color",
              "select_object",
              "set_figure",
              "pose_figure",
              "key_figure_pose",
              "set_camera"
            ],
            description: "Which operation this entry applies."
          },
          kind: {
            type: "string",
            enum: [
              "box",
              "sphere",
              "plane",
              "cylinder",
              "torus",
              "directionalLight",
              "pointLight",
              "figure",
              "camera"
            ],
            description:
              "add_object: what to add. A figure is a jointed mannequin that " +
              "stands on y = 0 and faces +Z. A camera is a named view that " +
              "looks down its own -Z."
          },
          model: {
            type: "string",
            description:
              "add_model: the id or asset:// URI of a .glb/.gltf model from " +
              "list_model3ds. It is copied into this scene as one object whose " +
              "bottom center stands at position, with its meshes, textures " +
              "and animations."
          },
          name: {
            type: "string",
            description:
              "add_object, add_model: an optional name (a unique default is " +
              "assigned otherwise). rename_object: the new name."
          },
          target: {
            ...TARGET_PROPERTY,
            description:
              TARGET_PROPERTY.description +
              " Pass null on select_object to clear the selection."
          },
          position: {
            ...VEC3_PROPERTY,
            description:
              "set_transform, set_camera: [x, y, z] position. add_object, " +
              "add_model: where the new object goes."
          },
          rotation: {
            ...VEC3_PROPERTY,
            description: "set_transform: [x, y, z] Euler rotation in degrees."
          },
          scale: { ...VEC3_PROPERTY, description: "set_transform: [x, y, z] scale." },
          visible: {
            type: "boolean",
            description: "set_visibility: whether the object renders."
          },
          color: {
            type: "string",
            description:
              "set_material_color: a CSS hex string like \"#ff8800\". Meshes " +
              "and figures. add_object, set_figure: the figure's color."
          },
          body: {
            type: "string",
            enum: ["male", "female", "child"],
            description:
              "Figures: the body. male stands about 1.8 m, female about " +
              "1.65 m, child about 1.2 m. Default male."
          },
          pose: {
            type: "string",
            enum: ["stand", "sit", "walk", "run", "lie"],
            description:
              "Figures: the pose preset. Default stand. set_figure with a new " +
              "pose clears the bones set by pose_figure. key_figure_pose: the " +
              "preset at that key."
          },
          bones: {
            type: "object",
            description:
              "pose_figure, key_figure_pose: bone rotations as {bone: [x, y, z]} " +
              "Euler degrees (XYZ order) from the T-pose rest, in the parent " +
              "bone's frame. Bones are the VRM humanoid names: hips, spine, " +
              "chest, neck, head, leftShoulder, leftUpperArm, leftLowerArm, " +
              "leftHand, leftUpperLeg, leftLowerLeg, leftFoot, leftToes and the " +
              "right* twins. At rest the left arm points +X, so leftUpperArm " +
              "[0, 0, -80] lowers it and [0, -90, 0] points it forward; " +
              "rightUpperArm [0, 90, 0] points the right arm forward."
          },
          aim: {
            type: "object",
            properties: { leftArm: VEC3_PROPERTY, rightArm: VEC3_PROPERTY },
            description:
              "pose_figure, key_figure_pose: world [x, y, z] points the left " +
              "and right arms point straight at, such as a gun's target."
          },
          reset: {
            type: "boolean",
            description: "pose_figure: true clears every bone set before."
          },
          atMs: {
            type: "number",
            description:
              "key_figure_pose: the key's time in milliseconds. A key starts " +
              "from the key before it. The figure's glTF animation plays the " +
              "keys with linear steps, and a timeline 3D clip plays it."
          },
          clear: {
            type: "boolean",
            description: "key_figure_pose: true removes every key and the animation."
          },
          height: {
            type: "number",
            description:
              "Figures: standing height in meters, 0.3 to 3. Defaults to the body's own. " +
              "add_model: scale the model to this height in meters. Defaults to its own size."
          },
          entityId: {
            type: ["string", "null"],
            description:
              "Figures: the id of the cast entity the figure stands in for. " +
              "Null clears it."
          },
          label: {
            type: ["string", "null"],
            description:
              "Figures: a label such as a character name. Null clears it."
          },
          fovDeg: {
            type: "number",
            description:
              "Cameras: vertical field of view in degrees, 1 to 179. Default 40."
          },
          lookAt: {
            ...VEC3_PROPERTY,
            description:
              "Cameras: an [x, y, z] point the camera is turned to face, " +
              "applied after position. pose_figure, key_figure_pose: a world " +
              "point the figure's head turns toward."
          },
          aspectRatio: {
            type: "number",
            description: "Cameras: width over height. Default 16:9."
          },
          znear: { type: "number", description: "Cameras: near clip distance." },
          zfar: { type: "number", description: "Cameras: far clip distance." }
        },
        required: ["op"]
      }
    }
  },
  required: ["model_id", "ops"]
};

export const editModel3dSpec: CapabilitySpec = {
  name: "edit_model3d",
  description:
    "Edit a 3D model's scene headlessly: add and delete primitives, " +
    "lights, blockout figures, cameras and other library models, set transforms (rotation in " +
    "degrees), rename, show and hide, recolor a mesh's material, pose a " +
    "figure bone by bone or over time, aim a camera, and set the selected object. Operations run " +
    "in order against the stored glTF and the result is saved back to the " +
    "same asset, so the id stays valid and an open editor reloads it. These " +
    "are the ui_3d_* verbs with no editor open. Anything the operations do " +
    "not name — meshes, textures, animations — is kept as it was. Call " +
    "get_model3d for the uuids and validate_model3d afterwards.",
  inputSchema: EDIT_MODEL3D_SCHEMA,
  category: "write",
  userMessage: (params) => {
    const count = Array.isArray(params["ops"]) ? params["ops"].length : 0;
    return `Editing 3D model ${String(params["model_id"])} (${count} ops)`;
  }
};

export const VALIDATE_MODEL3D_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    model_id: MODEL_ID_PROPERTY,
    document: {
      type: "object",
      description:
        "An inline glTF 2.0 JSON document to check instead of a stored one."
    }
  }
};

export const RENDER_MODEL3D_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    background: {
      type: "boolean",
      description:
        "Return at once with a generation_id while Blender renders; collect the result with await_generation. At most 16 open per run.",
      default: false
    },
    model_id: MODEL_ID_PROPERTY,
    camera_mode: {
      type: "string",
      enum: ["auto", "scene", "orbit"],
      description:
        "Whose camera renders: auto (the scene's first camera when the " +
        "model has one, else an orbit camera), scene (the scene's first " +
        "camera; an error when the model has none), or orbit (always an " +
        "orbit camera from the props below)."
    },
    width: {
      type: "number",
      description: "Output image width in pixels (default 1024)."
    },
    height: {
      type: "number",
      description: "Output image height in pixels (default 1024)."
    },
    azimuth: {
      type: "number",
      description:
        "Horizontal camera orbit angle in degrees (default 45; orbit cameras only)."
    },
    elevation: {
      type: "number",
      description:
        "Camera angle above the horizon in degrees (default 25; orbit cameras only)."
    },
    fov: {
      type: "number",
      description:
        "Vertical field of view in degrees (default 35; orbit cameras only)."
    },
    zoom: {
      type: "number",
      description:
        "Distance multiplier on the auto-framed camera (default 1; orbit cameras only)."
    },
    lighting: {
      type: "string",
      enum: ["studio", "soft", "flat"],
      description:
        "Lighting preset used when the scene carries no lights of its own (default studio)."
    },
    light_intensity: {
      type: "number",
      description:
        "Multiplier applied to all lights in the preset (default 1)."
    },
    background_color: {
      type: "string",
      description: "Background hex color, ignored when transparent (default #808080)."
    },
    transparent: {
      type: "boolean",
      description: "Render on a transparent background (default false)."
    },
    engine: {
      type: "string",
      enum: ["eevee", "cycles"],
      description:
        "Render engine: eevee (fast) or cycles (slower, higher quality; default eevee)."
    },
    samples: {
      type: "number",
      description: "Render samples per pixel (default 16)."
    },
    denoise: {
      type: "boolean",
      description: "Denoise the render (default true; Cycles only)."
    },
    resolution_percentage: {
      type: "number",
      description: "Render scale in percent of width x height (default 100)."
    },
    timeout: {
      type: "number",
      description: "Maximum render time in seconds (default 600)."
    }
  },
  required: ["model_id"]
};

export const renderModel3dSpec: CapabilitySpec = {
  name: "render_model3d",
  description:
    "Render a 3D model to a PNG image with headless Blender (EEVEE or " +
    "Cycles) — higher quality than the preview renderer, with scene cameras " +
    "and lights honored. Takes the render_image node params and stores the " +
    "PNG as an image asset. Needs Blender on the server.",
  inputSchema: RENDER_MODEL3D_SCHEMA,
  category: "write",
  userMessage: (params) => `Rendering 3D model ${String(params["model_id"])}`
};

export const validateModel3dSpec: CapabilitySpec = {
  name: "validate_model3d",
  description:
    "Statically validate a 3D model WITHOUT rendering it: the glTF version, " +
    "node/mesh/accessor/material/buffer references that resolve to nothing, " +
    "a cycle in the node hierarchy, a node carrying both a matrix and TRS " +
    "fields, a buffer view reading past its buffer, a light the document does " +
    "not declare, and an extension this build cannot honor. Warns about an " +
    "empty scene, geometry with no light, and duplicate names that make " +
    "addressing by name ambiguous. Pass `model_id` for a stored model or " +
    "`document` for one you are building.",
  inputSchema: VALIDATE_MODEL3D_SCHEMA,
  category: "read",
  userMessage: (params) =>
    params["model_id"]
      ? `Validating 3D model ${String(params["model_id"])}`
      : "Validating glTF document"
};

/** Every spec this module declares, in declaration order. */
export const model3dSpecs: readonly CapabilitySpec[] = [
  listModel3dsSpec,
  createModel3dSpec,
  getModel3dSpec,
  editModel3dSpec,
  validateModel3dSpec,
  renderModel3dSpec
];
