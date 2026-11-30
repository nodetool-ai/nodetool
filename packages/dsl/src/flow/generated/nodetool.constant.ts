// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, AudioRef, VideoRef, DataframeRef, StoryboardRef, Entity, ModelRef } from "../../types.js";

// Bool — nodetool.constant.Bool
export type BoolInputs = {
  /** Value */
  value?: boolean;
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
export function bool(inputs: BoolInputs): Promise<BoolOutputs> {
  return callNode<BoolOutputs>("nodetool.constant.Bool", inputs);
}

// Integer — nodetool.constant.Integer
export type IntegerInputs = {
  /** Value */
  value?: number;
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
export function integer(inputs: IntegerInputs): Promise<IntegerOutputs> {
  return callNode<IntegerOutputs>("nodetool.constant.Integer", inputs);
}

// Float — nodetool.constant.Float
export type FloatInputs = {
  /** Value */
  value?: number;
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
export function float(inputs: FloatInputs): Promise<FloatOutputs> {
  return callNode<FloatOutputs>("nodetool.constant.Float", inputs);
}

// String — nodetool.constant.String
export type StringInputs = {
  /** Value */
  value?: string;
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
export function string(inputs: StringInputs): Promise<StringOutputs> {
  return callNode<StringOutputs>("nodetool.constant.String", inputs);
}

// List — nodetool.constant.List
export type ListInputs = {
  /** Value */
  value?: unknown[];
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
export function list(inputs: ListInputs): Promise<ListOutputs> {
  return callNode<ListOutputs>("nodetool.constant.List", inputs);
}

// Text List — nodetool.constant.TextList
export type TextListInputs = {
  /** List of text strings */
  value: string[];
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
export function textList(inputs: TextListInputs): Promise<TextListOutputs> {
  return callNode<TextListOutputs>("nodetool.constant.TextList", inputs);
}

// Dict — nodetool.constant.Dict
export type DictInputs = {
  /** Value */
  value?: Record<string, unknown>;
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
export function dict(inputs: DictInputs): Promise<DictOutputs> {
  return callNode<DictOutputs>("nodetool.constant.Dict", inputs);
}

// Audio — nodetool.constant.Audio
export type AudioInputs = {
  /** Value */
  value: AudioRef;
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
export function audio(inputs: AudioInputs): Promise<AudioOutputs> {
  return callNode<AudioOutputs>("nodetool.constant.Audio", inputs);
}

// Image — nodetool.constant.Image
export type ImageInputs = {
  /** Value */
  value: ImageRef;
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
export function image(inputs: ImageInputs): Promise<ImageOutputs> {
  return callNode<ImageOutputs>("nodetool.constant.Image", inputs);
}

// Video — nodetool.constant.Video
export type VideoInputs = {
  /** Value */
  value: VideoRef;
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
export function video(inputs: VideoInputs): Promise<VideoOutputs> {
  return callNode<VideoOutputs>("nodetool.constant.Video", inputs);
}

// Document — nodetool.constant.Document
export type DocumentInputs = {
  /** Document */
  value: unknown;
};

export interface DocumentOutputs {
  output: any;
  text: string;
}

/**
 * Reference to an editable Markdown document in the project.
 * document, markdown, text, notes, writing
 */
export function document(inputs: DocumentInputs): Promise<DocumentOutputs> {
  return callNode<DocumentOutputs>("nodetool.constant.Document", inputs);
}

// Sketch — nodetool.constant.Sketch
export type SketchInputs = {
  /** Value */
  value?: unknown;
  /** Serialized editor document (managed by the UI). */
  sketch_data?: string;
  /** Flattened composite (filled when you edit in the UI). */
  image?: ImageRef;
  /** Mask output when configured in the editor. */
  mask?: ImageRef;
  /** List of exposed layer image references. */
  layers?: unknown[];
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
export function sketch(inputs: SketchInputs): Promise<SketchOutputs> {
  return callNode<SketchOutputs>("nodetool.constant.Sketch", inputs);
}

// Timeline — nodetool.constant.Timeline
export type TimelineInputs = {
  /** Value */
  value?: unknown;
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
export function timeline(inputs: TimelineInputs): Promise<TimelineOutputs> {
  return callNode<TimelineOutputs>("nodetool.constant.Timeline", inputs);
}

// Script — nodetool.constant.Script
export type ScriptInputs = {
  /** Value */
  value?: unknown;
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
export function script(inputs: ScriptInputs): Promise<ScriptOutputs> {
  return callNode<ScriptOutputs>("nodetool.constant.Script", inputs);
}

// Storyboard — nodetool.constant.Storyboard
export type StoryboardInputs = {
  /** Value */
  value?: StoryboardRef;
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
export function storyboard(inputs: StoryboardInputs): Promise<StoryboardOutputs> {
  return callNode<StoryboardOutputs>("nodetool.constant.Storyboard", inputs);
}

// Workflow — nodetool.constant.Workflow
export type WorkflowInputs = {
  /** Value */
  value?: unknown;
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
export function workflow(inputs: WorkflowInputs): Promise<WorkflowOutputs> {
  return callNode<WorkflowOutputs>("nodetool.constant.Workflow", inputs);
}

// Application — nodetool.constant.Application
export type ApplicationInputs = {
  /** Value */
  value?: unknown;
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
export function application(inputs: ApplicationInputs): Promise<ApplicationOutputs> {
  return callNode<ApplicationOutputs>("nodetool.constant.Application", inputs);
}

// JS Script — nodetool.constant.JsScript
export type JsScriptInputs = {
  /** Value */
  value?: unknown;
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
export function jsScript(inputs: JsScriptInputs): Promise<JsScriptOutputs> {
  return callNode<JsScriptOutputs>("nodetool.constant.JsScript", inputs);
}

// Entity — nodetool.constant.Entity
export type EntityInputs = {
  /** Value */
  value?: Entity;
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
export function entity(inputs: EntityInputs): Promise<EntityOutputs> {
  return callNode<EntityOutputs>("nodetool.constant.Entity", inputs);
}

// JSON — nodetool.constant.JSON
export type JSONInputs = {
  /** Value */
  value?: unknown;
};

export interface JSONOutputs {
  output: any;
}

/**
 * Represents a JSON constant in the workflow.
 * json, object, dictionary
 */
export function json(inputs: JSONInputs): Promise<JSONOutputs> {
  return callNode<JSONOutputs>("nodetool.constant.JSON", inputs);
}

// Model 3D — nodetool.constant.Model3D
export type Model3DInputs = {
  /** Value */
  value?: unknown;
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
export function model3D(inputs: Model3DInputs): Promise<Model3DOutputs> {
  return callNode<Model3DOutputs>("nodetool.constant.Model3D", inputs);
}

// Data Frame — nodetool.constant.DataFrame
export type DataFrameInputs = {
  /** DataFrame */
  value?: DataframeRef;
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
export function dataFrame(inputs: DataFrameInputs): Promise<DataFrameOutputs> {
  return callNode<DataFrameOutputs>("nodetool.constant.DataFrame", inputs);
}

// Audio List — nodetool.constant.AudioList
export type AudioListInputs = {
  /** List of audio references */
  value: AudioRef[];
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
export function audioList(inputs: AudioListInputs): Promise<AudioListOutputs> {
  return callNode<AudioListOutputs>("nodetool.constant.AudioList", inputs);
}

// Image List — nodetool.constant.ImageList
export type ImageListInputs = {
  /** List of image references */
  value: ImageRef[];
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
export function imageList(inputs: ImageListInputs): Promise<ImageListOutputs> {
  return callNode<ImageListOutputs>("nodetool.constant.ImageList", inputs);
}

// Video List — nodetool.constant.VideoList
export type VideoListInputs = {
  /** List of video references */
  value: VideoRef[];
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
export function videoList(inputs: VideoListInputs): Promise<VideoListOutputs> {
  return callNode<VideoListOutputs>("nodetool.constant.VideoList", inputs);
}

// Select — nodetool.constant.Select
export type SelectInputs = {
  /** The currently selected value. */
  value?: string;
  /** The list of available options to choose from. */
  options?: string[];
  /** The enum type name this select corresponds to (for type matching). */
  enum_type_name?: string;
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
export function select(inputs: SelectInputs): Promise<SelectOutputs> {
  return callNode<SelectOutputs>("nodetool.constant.Select", inputs);
}

// Image Size — nodetool.constant.ImageSize
export type ImageSizeInputs = {
  /** Value */
  value: unknown;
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
export function imageSize(inputs: ImageSizeInputs): Promise<ImageSizeOutputs> {
  return callNode<ImageSizeOutputs>("nodetool.constant.ImageSize", inputs);
}

// Date — nodetool.constant.Date
export type DateInputs = {
  /** Year of the date */
  year?: number;
  /** Month of the date */
  month?: number;
  /** Day of the date */
  day?: number;
};

export interface DateOutputs {
  output: any;
}

/**
 * Make a date object from year, month, day.
 * date, make, create
 */
export function date(inputs: DateInputs): Promise<DateOutputs> {
  return callNode<DateOutputs>("nodetool.constant.Date", inputs);
}

// Date Time — nodetool.constant.DateTime
export type DateTimeInputs = {
  /** Year of the datetime */
  year?: number;
  /** Month of the datetime */
  month?: number;
  /** Day of the datetime */
  day?: number;
  /** Hour of the datetime */
  hour?: number;
  /** Minute of the datetime */
  minute?: number;
  /** Second of the datetime */
  second?: number;
  /** Millisecond of the datetime */
  millisecond?: number;
  /** Timezone of the datetime */
  tzinfo?: string;
  /** UTC offset of the datetime in minutes */
  utc_offset?: number;
};

export interface DateTimeOutputs {
  output: any;
}

/**
 * Make a datetime object from year, month, day, hour, minute, second.
 * datetime, make, create
 */
export function dateTime(inputs: DateTimeInputs): Promise<DateTimeOutputs> {
  return callNode<DateTimeOutputs>("nodetool.constant.DateTime", inputs);
}

// ASR Model Constant — nodetool.constant.ASRModelConstant
export type ASRModelConstantInputs = {
  /** Value */
  value: ModelRef<"asr_model">;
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
export function asrModelConstant(inputs: ASRModelConstantInputs): Promise<ASRModelConstantOutputs> {
  return callNode<ASRModelConstantOutputs>("nodetool.constant.ASRModelConstant", inputs);
}

// Embedding Model Constant — nodetool.constant.EmbeddingModelConstant
export type EmbeddingModelConstantInputs = {
  /** Value */
  value: ModelRef<"embedding_model">;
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
export function embeddingModelConstant(inputs: EmbeddingModelConstantInputs): Promise<EmbeddingModelConstantOutputs> {
  return callNode<EmbeddingModelConstantOutputs>("nodetool.constant.EmbeddingModelConstant", inputs);
}

// Image Model Constant — nodetool.constant.ImageModelConstant
export type ImageModelConstantInputs = {
  /** Value */
  value: ModelRef<"image_model">;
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
export function imageModelConstant(inputs: ImageModelConstantInputs): Promise<ImageModelConstantOutputs> {
  return callNode<ImageModelConstantOutputs>("nodetool.constant.ImageModelConstant", inputs);
}

// Language Model Constant — nodetool.constant.LanguageModelConstant
export type LanguageModelConstantInputs = {
  /** Value */
  value: ModelRef<"language_model">;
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
export function languageModelConstant(inputs: LanguageModelConstantInputs): Promise<LanguageModelConstantOutputs> {
  return callNode<LanguageModelConstantOutputs>("nodetool.constant.LanguageModelConstant", inputs);
}

// TTS Model Constant — nodetool.constant.TTSModelConstant
export type TTSModelConstantInputs = {
  /** Value */
  value: ModelRef<"tts_model">;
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
export function ttsModelConstant(inputs: TTSModelConstantInputs): Promise<TTSModelConstantOutputs> {
  return callNode<TTSModelConstantOutputs>("nodetool.constant.TTSModelConstant", inputs);
}

// Video Model Constant — nodetool.constant.VideoModelConstant
export type VideoModelConstantInputs = {
  /** Value */
  value: ModelRef<"video_model">;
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
export function videoModelConstant(inputs: VideoModelConstantInputs): Promise<VideoModelConstantOutputs> {
  return callNode<VideoModelConstantOutputs>("nodetool.constant.VideoModelConstant", inputs);
}
