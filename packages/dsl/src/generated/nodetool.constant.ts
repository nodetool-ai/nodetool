// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, AudioRef, VideoRef, DataframeRef, StoryboardRef, Entity, ModelRef } from "../types.js";

// Bool — nodetool.constant.Bool
export type BoolInputs = {
  /** Value */
  value?: Connectable<boolean>;
};

export interface BoolOutputs {
  output: boolean;
}

/**
 * Represents a boolean constant in the workflow.
 * boolean, logic, flag
 *
 * Use cases:
 * - Control flow decisions in conditional nodes
 * - Toggle features or behaviors in the workflow
 * - Set default boolean values for configuration
 */
export function bool(inputs: BoolInputs, options?: NodeOptions): NodeWithOutputs<BoolOutputs, "output"> {
  return createNode("nodetool.constant.Bool", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"bool"}, defaultOutput: "output" });
}

// Integer — nodetool.constant.Integer
export type IntegerInputs = {
  /** Value */
  value?: Connectable<number>;
};

export interface IntegerOutputs {
  output: number;
}

/**
 * Represents an integer constant in the workflow.
 * number, integer, whole
 *
 * Use cases:
 * - Set numerical parameters for calculations
 * - Define counts, indices, or sizes
 * - Provide fixed numerical inputs for processing
 */
export function integer(inputs: IntegerInputs, options?: NodeOptions): NodeWithOutputs<IntegerOutputs, "output"> {
  return createNode("nodetool.constant.Integer", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"int"}, defaultOutput: "output" });
}

// Float — nodetool.constant.Float
export type FloatInputs = {
  /** Value */
  value?: Connectable<number>;
};

export interface FloatOutputs {
  output: number;
}

/**
 * Represents a floating-point number constant in the workflow.
 * number, decimal, float
 *
 * Use cases:
 * - Set numerical parameters for calculations
 * - Define thresholds or limits
 * - Provide fixed numerical inputs for processing
 */
export function float(inputs: FloatInputs, options?: NodeOptions): NodeWithOutputs<FloatOutputs, "output"> {
  return createNode("nodetool.constant.Float", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"float"}, defaultOutput: "output" });
}

// String — nodetool.constant.String
export type StringInputs = {
  /** Value */
  value?: Connectable<string>;
};

export interface StringOutputs {
  output: string;
}

/**
 * Represents a string constant in the workflow.
 * text, string, characters
 *
 * Use cases:
 * - Provide fixed text inputs for processing
 * - Define labels, identifiers, or names
 * - Set default text values for configuration
 */
export function string(inputs: StringInputs, options?: NodeOptions): NodeWithOutputs<StringOutputs, "output"> {
  return createNode("nodetool.constant.String", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}

// List — nodetool.constant.List
export type ListInputs = {
  /** Value */
  value?: Connectable<unknown[]>;
};

export interface ListOutputs {
  output: any[];
}

/**
 * Represents a list constant in the workflow.
 * array, sequence, collection
 *
 * Use cases:
 * - Store multiple values of the same type
 * - Provide ordered data inputs
 * - Define sequences for iteration in other nodes
 */
export function list(inputs: ListInputs, options?: NodeOptions): NodeWithOutputs<ListOutputs, "output"> {
  return createNode("nodetool.constant.List", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[any]"}, defaultOutput: "output" });
}

// Text List — nodetool.constant.TextList
export type TextListInputs = {
  /** List of text strings */
  value: Connectable<string[]>;
};

export interface TextListOutputs {
  output: string[];
}

/**
 * Represents a list of text strings in the workflow.
 * texts, strings, text collection
 *
 * Use cases:
 * - Provide a fixed list of text strings for batch processing
 * - Reference multiple text values in the workflow
 * - Set default text list for testing or demonstration purposes
 */
export function textList(inputs: TextListInputs, options?: NodeOptions): NodeWithOutputs<TextListOutputs, "output"> {
  return createNode("nodetool.constant.TextList", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[str]"}, defaultOutput: "output" });
}

// Dict — nodetool.constant.Dict
export type DictInputs = {
  /** Value */
  value?: Connectable<Record<string, unknown>>;
};

export interface DictOutputs {
  output: Record<string, any>;
}

/**
 * Represents a dictionary constant in the workflow.
 * dictionary, key-value, mapping
 *
 * Use cases:
 * - Store configuration settings
 * - Provide structured data inputs
 * - Define parameter sets for other nodes
 */
export function dict(inputs: DictInputs, options?: NodeOptions): NodeWithOutputs<DictOutputs, "output"> {
  return createNode("nodetool.constant.Dict", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"dict[str, any]"}, defaultOutput: "output" });
}

// Audio — nodetool.constant.Audio
export type AudioInputs = {
  /** Value */
  value: Connectable<AudioRef>;
};

export interface AudioOutputs {
  output: AudioRef;
}

/**
 * Represents an audio file constant in the workflow.
 * audio, file, mp3, wav
 *
 * Use cases:
 * - Provide a fixed audio input for audio processing nodes
 * - Reference a specific audio file in the workflow
 * - Set default audio for testing or demonstration purposes
 */
export function audio(inputs: AudioInputs, options?: NodeOptions): NodeWithOutputs<AudioOutputs, "output"> {
  return createNode("nodetool.constant.Audio", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Image — nodetool.constant.Image
export type ImageInputs = {
  /** Value */
  value: Connectable<ImageRef>;
};

export interface ImageOutputs {
  output: ImageRef;
}

/**
 * Represents an image file constant in the workflow.
 * picture, photo, image
 *
 * Use cases:
 * - Provide a fixed image input for image processing nodes
 * - Reference a specific image file in the workflow
 * - Set default image for testing or demonstration purposes
 */
export function image(inputs: ImageInputs, options?: NodeOptions): NodeWithOutputs<ImageOutputs, "output"> {
  return createNode("nodetool.constant.Image", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Video — nodetool.constant.Video
export type VideoInputs = {
  /** Value */
  value: Connectable<VideoRef>;
};

export interface VideoOutputs {
  output: VideoRef;
}

/**
 * Represents a video file constant in the workflow.
 * video, movie, mp4, file
 *
 * Use cases:
 * - Provide a fixed video input for video processing nodes
 * - Reference a specific video file in the workflow
 * - Set default video for testing or demonstration purposes
 */
export function video(inputs: VideoInputs, options?: NodeOptions): NodeWithOutputs<VideoOutputs, "output"> {
  return createNode("nodetool.constant.Video", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Document — nodetool.constant.Document
export type DocumentInputs = {
  /** Document */
  value: Connectable<unknown>;
};

export interface DocumentOutputs {
  output: any;
  text: string;
}

/**
 * Reference to an editable Markdown document in the project.
 * document, markdown, text, notes, writing
 */
export function document(inputs: DocumentInputs, options?: NodeOptions): NodeWithOutputs<DocumentOutputs> {
  return createNode("nodetool.constant.Document", inputs, { id: options?.id, outputNames: ["output", "text"], outputTypes: {"output":"document","text":"str"} });
}

// Sketch — nodetool.constant.Sketch
export type SketchInputs = {
  /** Value */
  value?: Connectable<unknown>;
  /** Serialized editor document (managed by the UI). */
  sketch_data?: Connectable<string>;
  /** Flattened composite (filled when you edit in the UI). */
  image?: Connectable<ImageRef>;
  /** Mask output when configured in the editor. */
  mask?: Connectable<ImageRef>;
  /** List of exposed layer image references. */
  layers?: Connectable<unknown[]>;
  [name: string]: unknown;
};

export interface SketchOutputs {
  output: any;
  image: ImageRef;
  mask: ImageRef;
  layers: ImageRef[];
  [name: string]: any;
}

/**
 * Layered sketch document for drawing, masking, and image composition.
 * sketch, drawing, canvas, paint, image editor
 *
 * Use cases:
 * - Pass a sketch document between nodes
 * - Edit the sketch directly from the workflow canvas
 * - Expose flattened image, mask, and layer outputs for downstream nodes
 */
export function sketch(inputs: SketchInputs, options?: NodeOptions): NodeWithOutputs<SketchOutputs> {
  return createNode("nodetool.constant.Sketch", inputs, { id: options?.id, outputNames: ["output", "image", "mask", "layers"], outputTypes: {"output":"sketch","image":"image","mask":"image","layers":"list[image]"}, supportsDynamicOutputs: true });
}

// Timeline — nodetool.constant.Timeline
export type TimelineInputs = {
  /** Value */
  value?: Connectable<unknown>;
};

export interface TimelineOutputs {
  output: any;
}

/**
 * References a timeline sequence in the workflow.
 * timeline, video editor, sequence, clips, tracks
 *
 * Use cases:
 * - Pass a timeline between nodes for video rendering or editing
 * - Open and edit the referenced timeline in the timeline editor
 * - Provide a fixed timeline input for downstream nodes
 */
export function timeline(inputs: TimelineInputs, options?: NodeOptions): NodeWithOutputs<TimelineOutputs, "output"> {
  return createNode("nodetool.constant.Timeline", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"timeline"}, defaultOutput: "output" });
}

// Script — nodetool.constant.Script
export type ScriptInputs = {
  /** Value */
  value?: Connectable<unknown>;
};

export interface ScriptOutputs {
  output: any;
}

/**
 * References a script in the workflow.
 * script, voiceover, narration, cast, tts
 *
 * Use cases:
 * - Pass a script between nodes for voicing or timeline assembly
 * - Open and edit the referenced script in the script editor
 * - Provide a fixed script input for downstream nodes
 */
export function script(inputs: ScriptInputs, options?: NodeOptions): NodeWithOutputs<ScriptOutputs, "output"> {
  return createNode("nodetool.constant.Script", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"script"}, defaultOutput: "output" });
}

// Storyboard — nodetool.constant.Storyboard
export type StoryboardInputs = {
  /** Value */
  value?: Connectable<StoryboardRef>;
};

export interface StoryboardOutputs {
  output: StoryboardRef;
}

/**
 * References a storyboard in the workflow.
 * storyboard, shots, screenplay, board, director
 *
 * Use cases:
 * - Pass a board between nodes for recasting or rendering
 * - Open and edit the referenced board in the storyboard editor
 * - Provide a fixed board input for downstream nodes
 */
export function storyboard(inputs: StoryboardInputs, options?: NodeOptions): NodeWithOutputs<StoryboardOutputs, "output"> {
  return createNode("nodetool.constant.Storyboard", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"storyboard"}, defaultOutput: "output" });
}

// Workflow — nodetool.constant.Workflow
export type WorkflowInputs = {
  /** Value */
  value?: Connectable<unknown>;
};

export interface WorkflowOutputs {
  output: any;
}

/**
 * References a saved workflow in the workflow.
 * workflow, graph, pipeline, subgraph, reference
 *
 * Use cases:
 * - Pass a workflow between nodes that run or inspect it
 * - Bring a workflow file from the project into a graph
 * - Provide a fixed workflow input for downstream nodes
 */
export function workflow(inputs: WorkflowInputs, options?: NodeOptions): NodeWithOutputs<WorkflowOutputs, "output"> {
  return createNode("nodetool.constant.Workflow", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"workflow"}, defaultOutput: "output" });
}

// Application — nodetool.constant.Application
export type ApplicationInputs = {
  /** Value */
  value?: Connectable<unknown>;
};

export interface ApplicationOutputs {
  output: any;
}

/**
 * References a mini app in the workflow.
 * application, app, mini app, screen, reference
 *
 * Use cases:
 * - Pass a mini app between nodes
 * - Open and edit the referenced app in the app builder
 * - Bring an app file from the project into a graph
 */
export function application(inputs: ApplicationInputs, options?: NodeOptions): NodeWithOutputs<ApplicationOutputs, "output"> {
  return createNode("nodetool.constant.Application", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"application"}, defaultOutput: "output" });
}

// JS Script — nodetool.constant.JsScript
export type JsScriptInputs = {
  /** Value */
  value?: Connectable<unknown>;
};

export interface JsScriptOutputs {
  output: any;
}

/**
 * References a JavaScript script document in the workflow.
 * javascript, js, script, code, reference
 *
 * Use cases:
 * - Pass a JS script between nodes
 * - Open and edit the referenced script in the code editor
 * - Bring a JS script file from the project into a graph
 */
export function jsScript(inputs: JsScriptInputs, options?: NodeOptions): NodeWithOutputs<JsScriptOutputs, "output"> {
  return createNode("nodetool.constant.JsScript", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"jsscript"}, defaultOutput: "output" });
}

// Entity — nodetool.constant.Entity
export type EntityInputs = {
  /** Value */
  value?: Connectable<Entity>;
};

export interface EntityOutputs {
  output: Entity;
}

/**
 * References a library entity in the workflow.
 * entity, character, location, style, prop, cast
 *
 * Use cases:
 * - Pass a character or product into a generator for consistency
 * - Pick an entity from the library on the canvas
 * - Provide a fixed cast member for downstream nodes
 */
export function entity(inputs: EntityInputs, options?: NodeOptions): NodeWithOutputs<EntityOutputs, "output"> {
  return createNode("nodetool.constant.Entity", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"entity"}, defaultOutput: "output" });
}

// JSON — nodetool.constant.JSON
export type JSONInputs = {
  /** Value */
  value?: Connectable<unknown>;
};

export interface JSONOutputs {
  output: any;
}

/**
 * Represents a JSON constant in the workflow.
 * json, object, dictionary
 */
export function json(inputs: JSONInputs, options?: NodeOptions): NodeWithOutputs<JSONOutputs, "output"> {
  return createNode("nodetool.constant.JSON", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"json"}, defaultOutput: "output" });
}

// Model 3D — nodetool.constant.Model3D
export type Model3DInputs = {
  /** Value */
  value?: Connectable<unknown>;
};

export interface Model3DOutputs {
  output: any;
}

/**
 * Represents a 3D model constant in the workflow.
 * 3d, model, mesh, glb, obj, stl
 *
 * Use cases:
 * - Provide a fixed 3D model input for processing nodes
 * - Reference a specific 3D model file in the workflow
 * - Set default 3D model for testing or demonstration purposes
 */
export function model3D(inputs: Model3DInputs, options?: NodeOptions): NodeWithOutputs<Model3DOutputs, "output"> {
  return createNode("nodetool.constant.Model3D", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"model_3d"}, defaultOutput: "output" });
}

// Data Frame — nodetool.constant.DataFrame
export type DataFrameInputs = {
  /** DataFrame */
  value?: Connectable<DataframeRef>;
};

export interface DataFrameOutputs {
  output: DataframeRef;
}

/**
 * Represents a fixed DataFrame constant in the workflow.
 * table, data, dataframe, pandas
 *
 * Use cases:
 * - Provide static data for analysis or processing
 * - Define lookup tables or reference data
 * - Set sample data for testing or demonstration
 */
export function dataFrame(inputs: DataFrameInputs, options?: NodeOptions): NodeWithOutputs<DataFrameOutputs, "output"> {
  return createNode("nodetool.constant.DataFrame", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"dataframe"}, defaultOutput: "output" });
}

// Audio List — nodetool.constant.AudioList
export type AudioListInputs = {
  /** List of audio references */
  value: Connectable<AudioRef[]>;
};

export interface AudioListOutputs {
  output: AudioRef[];
}

/**
 * Represents a list of audio file constants in the workflow.
 * audios, sounds, audio files, collection
 *
 * Use cases:
 * - Provide a fixed list of audio files for batch processing
 * - Reference multiple audio files in the workflow
 * - Set default audio list for testing or demonstration purposes
 */
export function audioList(inputs: AudioListInputs, options?: NodeOptions): NodeWithOutputs<AudioListOutputs, "output"> {
  return createNode("nodetool.constant.AudioList", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[audio]"}, defaultOutput: "output" });
}

// Image List — nodetool.constant.ImageList
export type ImageListInputs = {
  /** List of image references */
  value: Connectable<ImageRef[]>;
};

export interface ImageListOutputs {
  output: ImageRef[];
}

/**
 * Represents a list of image file constants in the workflow.
 * pictures, photos, images, collection
 *
 * Use cases:
 * - Provide a fixed list of images for batch processing
 * - Reference multiple image files in the workflow
 * - Set default image list for testing or demonstration purposes
 */
export function imageList(inputs: ImageListInputs, options?: NodeOptions): NodeWithOutputs<ImageListOutputs, "output"> {
  return createNode("nodetool.constant.ImageList", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[image]"}, defaultOutput: "output" });
}

// Video List — nodetool.constant.VideoList
export type VideoListInputs = {
  /** List of video references */
  value: Connectable<VideoRef[]>;
};

export interface VideoListOutputs {
  output: VideoRef[];
}

/**
 * Represents a list of video file constants in the workflow.
 * videos, movies, clips, collection
 *
 * Use cases:
 * - Provide a fixed list of videos for batch processing
 * - Reference multiple video files in the workflow
 * - Set default video list for testing or demonstration purposes
 */
export function videoList(inputs: VideoListInputs, options?: NodeOptions): NodeWithOutputs<VideoListOutputs, "output"> {
  return createNode("nodetool.constant.VideoList", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[video]"}, defaultOutput: "output" });
}

// Select — nodetool.constant.Select
export type SelectInputs = {
  /** The currently selected value. */
  value?: Connectable<string>;
  /** The list of available options to choose from. */
  options?: Connectable<string[]>;
  /** The enum type name this select corresponds to (for type matching). */
  enum_type_name?: Connectable<string>;
};

export interface SelectOutputs {
  output: string;
}

/**
 * Represents a selection from a predefined set of options in the workflow.
 * select, enum, dropdown, choice, options
 *
 * Use cases:
 * - Choose from a fixed set of values
 * - Configure options for downstream nodes
 * - Provide enum-compatible inputs for nodes that expect specific values
 *
 * The output is a string that can be connected to enum-typed inputs.
 */
export function select(inputs: SelectInputs, options?: NodeOptions): NodeWithOutputs<SelectOutputs, "output"> {
  return createNode("nodetool.constant.Select", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}

// Image Size — nodetool.constant.ImageSize
export type ImageSizeInputs = {
  /** Value */
  value: Connectable<unknown>;
};

export interface ImageSizeOutputs {
  image_size: any;
  width: number;
  height: number;
}

/**
 * Represents a fixed image size constant in the workflow.
 * constant, image_size, resolution, width, height, dimensions
 *
 * Use cases:
 * - Provide fixed output dimensions for image generation nodes
 * - Reference a standard resolution across the workflow
 * - Expose width and height as separate integer outputs
 */
export function imageSize(inputs: ImageSizeInputs, options?: NodeOptions): NodeWithOutputs<ImageSizeOutputs> {
  return createNode("nodetool.constant.ImageSize", inputs, { id: options?.id, outputNames: ["image_size", "width", "height"], outputTypes: {"image_size":"image_size","width":"int","height":"int"} });
}

// Date — nodetool.constant.Date
export type DateInputs = {
  /** Year of the date */
  year?: Connectable<number>;
  /** Month of the date */
  month?: Connectable<number>;
  /** Day of the date */
  day?: Connectable<number>;
};

export interface DateOutputs {
  output: any;
}

/**
 * Make a date object from year, month, day.
 * date, make, create
 */
export function date(inputs: DateInputs, options?: NodeOptions): NodeWithOutputs<DateOutputs, "output"> {
  return createNode("nodetool.constant.Date", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"date"}, defaultOutput: "output" });
}

// Date Time — nodetool.constant.DateTime
export type DateTimeInputs = {
  /** Year of the datetime */
  year?: Connectable<number>;
  /** Month of the datetime */
  month?: Connectable<number>;
  /** Day of the datetime */
  day?: Connectable<number>;
  /** Hour of the datetime */
  hour?: Connectable<number>;
  /** Minute of the datetime */
  minute?: Connectable<number>;
  /** Second of the datetime */
  second?: Connectable<number>;
  /** Millisecond of the datetime */
  millisecond?: Connectable<number>;
  /** Timezone of the datetime */
  tzinfo?: Connectable<string>;
  /** UTC offset of the datetime in minutes */
  utc_offset?: Connectable<number>;
};

export interface DateTimeOutputs {
  output: any;
}

/**
 * Make a datetime object from year, month, day, hour, minute, second.
 * datetime, make, create
 */
export function dateTime(inputs: DateTimeInputs, options?: NodeOptions): NodeWithOutputs<DateTimeOutputs, "output"> {
  return createNode("nodetool.constant.DateTime", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"datetime"}, defaultOutput: "output" });
}

// ASR Model Constant — nodetool.constant.ASRModelConstant
export type ASRModelConstantInputs = {
  /** Value */
  value: Connectable<ModelRef<"asr_model">>;
};

export interface ASRModelConstantOutputs {
  output: ModelRef<"asr_model">;
}

/**
 * Represents an automatic speech recognition model constant in the workflow.
 * asr, speech, recognition, transcription, model
 *
 * Use cases:
 * - Provide a fixed ASR model for transcription
 * - Set default ASR model for the workflow
 * - Configure model selection without user input
 */
export function asrModelConstant(inputs: ASRModelConstantInputs, options?: NodeOptions): NodeWithOutputs<ASRModelConstantOutputs, "output"> {
  return createNode("nodetool.constant.ASRModelConstant", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"asr_model"}, defaultOutput: "output" });
}

// Embedding Model Constant — nodetool.constant.EmbeddingModelConstant
export type EmbeddingModelConstantInputs = {
  /** Value */
  value: Connectable<ModelRef<"embedding_model">>;
};

export interface EmbeddingModelConstantOutputs {
  output: ModelRef<"embedding_model">;
}

/**
 * Represents an embedding model constant in the workflow.
 * embedding, model, vector, semantic
 *
 * Use cases:
 * - Provide a fixed embedding model for vectorization
 * - Set default embedding model for the workflow
 * - Configure model selection without user input
 */
export function embeddingModelConstant(inputs: EmbeddingModelConstantInputs, options?: NodeOptions): NodeWithOutputs<EmbeddingModelConstantOutputs, "output"> {
  return createNode("nodetool.constant.EmbeddingModelConstant", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"embedding_model"}, defaultOutput: "output" });
}

// Image Model Constant — nodetool.constant.ImageModelConstant
export type ImageModelConstantInputs = {
  /** Value */
  value: Connectable<ModelRef<"image_model">>;
};

export interface ImageModelConstantOutputs {
  output: ModelRef<"image_model">;
}

/**
 * Represents an image generation model constant in the workflow.
 * image, model, ai, generation, diffusion
 *
 * Use cases:
 * - Provide a fixed image model for generation
 * - Set default image model for the workflow
 * - Configure model selection without user input
 */
export function imageModelConstant(inputs: ImageModelConstantInputs, options?: NodeOptions): NodeWithOutputs<ImageModelConstantOutputs, "output"> {
  return createNode("nodetool.constant.ImageModelConstant", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image_model"}, defaultOutput: "output" });
}

// Language Model Constant — nodetool.constant.LanguageModelConstant
export type LanguageModelConstantInputs = {
  /** Value */
  value: Connectable<ModelRef<"language_model">>;
};

export interface LanguageModelConstantOutputs {
  output: ModelRef<"language_model">;
}

/**
 * Represents a language model constant in the workflow.
 * llm, language, model, ai, chat, gpt
 *
 * Use cases:
 * - Provide a fixed language model for chat or text generation
 * - Set default language model for the workflow
 * - Configure model selection without user input
 */
export function languageModelConstant(inputs: LanguageModelConstantInputs, options?: NodeOptions): NodeWithOutputs<LanguageModelConstantOutputs, "output"> {
  return createNode("nodetool.constant.LanguageModelConstant", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"language_model"}, defaultOutput: "output" });
}

// TTS Model Constant — nodetool.constant.TTSModelConstant
export type TTSModelConstantInputs = {
  /** Value */
  value: Connectable<ModelRef<"tts_model">>;
};

export interface TTSModelConstantOutputs {
  output: ModelRef<"tts_model">;
}

/**
 * Represents a text-to-speech model constant in the workflow.
 * tts, speech, voice, model, audio
 *
 * Use cases:
 * - Provide a fixed TTS model for speech synthesis
 * - Set default TTS model for the workflow
 * - Configure model selection without user input
 */
export function ttsModelConstant(inputs: TTSModelConstantInputs, options?: NodeOptions): NodeWithOutputs<TTSModelConstantOutputs, "output"> {
  return createNode("nodetool.constant.TTSModelConstant", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"tts_model"}, defaultOutput: "output" });
}

// Video Model Constant — nodetool.constant.VideoModelConstant
export type VideoModelConstantInputs = {
  /** Value */
  value: Connectable<ModelRef<"video_model">>;
};

export interface VideoModelConstantOutputs {
  output: ModelRef<"video_model">;
}

/**
 * Represents a video generation model constant in the workflow.
 * video, model, ai, generation
 *
 * Use cases:
 * - Provide a fixed video model for generation
 * - Set default video model for the workflow
 * - Configure model selection without user input
 */
export function videoModelConstant(inputs: VideoModelConstantInputs, options?: NodeOptions): NodeWithOutputs<VideoModelConstantOutputs, "output"> {
  return createNode("nodetool.constant.VideoModelConstant", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video_model"}, defaultOutput: "output" });
}
