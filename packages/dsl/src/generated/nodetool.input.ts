// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, AudioRef, VideoRef, DataframeRef, FolderRef, ModelRef } from "../types.js";

// Value Input — nodetool.input.ValueInput
export type ValueInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** Value */
  value?: Connectable<unknown>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface ValueInputOutputs {
  output: any;
}

/** Accept a named workflow parameter without converting its value. */
export function valueInput(inputs: ValueInputInputs, options?: NodeOptions): NodeWithOutputs<ValueInputOutputs, "output"> {
  return createNode("nodetool.input.ValueInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output" });
}

// Float Input — nodetool.input.FloatInput
export type FloatInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** Value */
  value?: Connectable<number>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
  /** Min */
  min?: Connectable<number>;
  /** Max */
  max?: Connectable<number>;
};

export interface FloatInputOutputs {
  output: number;
}

/**
 * Accepts a floating-point number as a parameter for workflows, typically constrained by a minimum and maximum value.  This input allows for precise numeric settings, such as adjustments, scores, or any value requiring decimal precision.
 * input, parameter, float, number, decimal, range
 */
export function floatInput(inputs: FloatInputInputs, options?: NodeOptions): NodeWithOutputs<FloatInputOutputs, "output"> {
  return createNode("nodetool.input.FloatInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"float"}, defaultOutput: "output" });
}

// Boolean Input — nodetool.input.BooleanInput
export type BooleanInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** Value */
  value?: Connectable<boolean>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface BooleanInputOutputs {
  output: boolean;
}

/**
 * Accepts a boolean (true/false) value as a parameter for workflows.  This input is used for binary choices, enabling or disabling features, or controlling conditional logic paths.
 * input, parameter, boolean, bool, toggle, switch, flag
 */
export function booleanInput(inputs: BooleanInputInputs, options?: NodeOptions): NodeWithOutputs<BooleanInputOutputs, "output"> {
  return createNode("nodetool.input.BooleanInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"bool"}, defaultOutput: "output" });
}

// Integer Input — nodetool.input.IntegerInput
export type IntegerInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** Value */
  value?: Connectable<number>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
  /** Min */
  min?: Connectable<number>;
  /** Max */
  max?: Connectable<number>;
};

export interface IntegerInputOutputs {
  output: number;
}

/**
 * Accepts an integer (whole number) as a parameter for workflows, typically constrained by a minimum and maximum value.  This input is used for discrete numeric values like counts, indices, or iteration limits.
 * input, parameter, integer, number, count, index, whole_number
 */
export function integerInput(inputs: IntegerInputInputs, options?: NodeOptions): NodeWithOutputs<IntegerInputOutputs, "output"> {
  return createNode("nodetool.input.IntegerInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"int"}, defaultOutput: "output" });
}

// String Input — nodetool.input.StringInput
export type StringInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** Value */
  value?: Connectable<string>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
  /** Maximum number of characters allowed. Use 0 for unlimited. */
  max_length?: Connectable<number>;
  /** Controls whether the UI should render the input as single-line or multiline. */
  line_mode?: Connectable<string>;
};

export interface StringInputOutputs {
  output: string;
}

/**
 * Accepts a string value as a parameter for workflows.
 * input, parameter, string, text, label, name, value
 *
 * Use cases:
 * - Define a name for an entity or process.
 * - Specify a label for a component or output.
 * - Enter a short keyword or search term.
 * - Provide a simple configuration value (e.g., an API key, a model name).
 * - If you need to input multi-line text or the content of a file, use 'DocumentFileInput'.
 */
export function stringInput(inputs: StringInputInputs, options?: NodeOptions): NodeWithOutputs<StringInputOutputs, "output"> {
  return createNode("nodetool.input.StringInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}

// Select Input — nodetool.input.SelectInput
export type SelectInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The currently selected value. */
  value?: Connectable<string>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
  /** The list of available options to choose from. */
  options?: Connectable<string[]>;
  /** The enum type name this select corresponds to (for type matching). */
  enum_type_name?: Connectable<string>;
};

export interface SelectInputOutputs {
  output: string;
}

/**
 * Accepts a selection from a predefined set of options as a parameter for workflows.
 * input, parameter, select, enum, dropdown, choice, options
 *
 * Use cases:
 * - Let users choose from a fixed set of values in app mode
 * - Configure enum-like options for downstream nodes
 * - Provide dropdown selection for workflow parameters
 *
 * The output is a string that can be connected to enum-typed inputs.
 */
export function selectInput(inputs: SelectInputInputs, options?: NodeOptions): NodeWithOutputs<SelectInputOutputs, "output"> {
  return createNode("nodetool.input.SelectInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}

// String List Input — nodetool.input.StringListInput
export type StringListInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The list of strings to use as input. */
  value?: Connectable<string[]>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface StringListInputOutputs {
  output: string[];
}

/**
 * Accepts a list of strings as a parameter for workflows.
 * input, parameter, string, text, label, name, value
 */
export function stringListInput(inputs: StringListInputInputs, options?: NodeOptions): NodeWithOutputs<StringListInputOutputs, "output"> {
  return createNode("nodetool.input.StringListInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[str]"}, defaultOutput: "output" });
}

// Folder Path Input — nodetool.input.FolderPathInput
export type FolderPathInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The folder path to use as input. */
  value?: Connectable<string>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface FolderPathInputOutputs {
  output: string;
}

/**
 * Accepts a folder path as a parameter for workflows.
 * input, parameter, folder, path, folderpath, local_folder, filesystem
 */
export function folderPathInput(inputs: FolderPathInputInputs, options?: NodeOptions): NodeWithOutputs<FolderPathInputOutputs, "output"> {
  return createNode("nodetool.input.FolderPathInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}

// Hugging Face Model Input — nodetool.input.HuggingFaceModelInput
export type HuggingFaceModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The Hugging Face model to use as input. */
  value?: Connectable<unknown>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface HuggingFaceModelInputOutputs {
  output: any;
}

/**
 * Accepts a Hugging Face model as a parameter for workflows.
 * input, parameter, model, huggingface, hugging_face, model_name
 */
export function huggingFaceModelInput(inputs: HuggingFaceModelInputInputs, options?: NodeOptions): NodeWithOutputs<HuggingFaceModelInputOutputs, "output"> {
  return createNode("nodetool.input.HuggingFaceModelInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"hf.model"}, defaultOutput: "output" });
}

// Color Input — nodetool.input.ColorInput
export type ColorInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The color to use as input. */
  value?: Connectable<unknown>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface ColorInputOutputs {
  output: any;
}

/**
 * Accepts a color value as a parameter for workflows.
 * input, parameter, color, color_picker, color_input
 */
export function colorInput(inputs: ColorInputInputs, options?: NodeOptions): NodeWithOutputs<ColorInputOutputs, "output"> {
  return createNode("nodetool.input.ColorInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"color"}, defaultOutput: "output" });
}

// Image Size Input — nodetool.input.ImageSizeInput
export type ImageSizeInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The image size to use as input. */
  value: Connectable<unknown>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface ImageSizeInputOutputs {
  output: any;
}

/**
 * Accepts image dimensions as a parameter for workflows.
 * input, parameter, image_size, resolution, width, height, dimensions
 */
export function imageSizeInput(inputs: ImageSizeInputInputs, options?: NodeOptions): NodeWithOutputs<ImageSizeInputOutputs, "output"> {
  return createNode("nodetool.input.ImageSizeInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image_size"}, defaultOutput: "output" });
}

// Language Model Input — nodetool.input.LanguageModelInput
export type LanguageModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The language model to use as input. */
  value?: Connectable<ModelRef<"language_model">>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface LanguageModelInputOutputs {
  output: ModelRef<"language_model">;
}

/**
 * Accepts a language model as a parameter for workflows.
 * input, parameter, model, language, model_name
 */
export function languageModelInput(inputs: LanguageModelInputInputs, options?: NodeOptions): NodeWithOutputs<LanguageModelInputOutputs, "output"> {
  return createNode("nodetool.input.LanguageModelInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"language_model"}, defaultOutput: "output" });
}

// Image Model Input — nodetool.input.ImageModelInput
export type ImageModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The image generation model to use as input. */
  value?: Connectable<ModelRef<"image_model">>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface ImageModelInputOutputs {
  output: ModelRef<"image_model">;
}

/**
 * Accepts an image generation model as a parameter for workflows.
 * input, parameter, model, image, generation
 */
export function imageModelInput(inputs: ImageModelInputInputs, options?: NodeOptions): NodeWithOutputs<ImageModelInputOutputs, "output"> {
  return createNode("nodetool.input.ImageModelInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image_model"}, defaultOutput: "output" });
}

// Video Model Input — nodetool.input.VideoModelInput
export type VideoModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The video generation model to use as input. */
  value?: Connectable<ModelRef<"video_model">>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface VideoModelInputOutputs {
  output: ModelRef<"video_model">;
}

/**
 * Accepts a video generation model as a parameter for workflows.
 * input, parameter, model, video, generation
 */
export function videoModelInput(inputs: VideoModelInputInputs, options?: NodeOptions): NodeWithOutputs<VideoModelInputOutputs, "output"> {
  return createNode("nodetool.input.VideoModelInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video_model"}, defaultOutput: "output" });
}

// TTS Model Input — nodetool.input.TTSModelInput
export type TTSModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The text-to-speech model to use as input. */
  value?: Connectable<ModelRef<"tts_model">>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface TTSModelInputOutputs {
  output: ModelRef<"tts_model">;
}

/**
 * Accepts a text-to-speech model as a parameter for workflows.
 * input, parameter, model, tts, speech, voice
 */
export function ttsModelInput(inputs: TTSModelInputInputs, options?: NodeOptions): NodeWithOutputs<TTSModelInputOutputs, "output"> {
  return createNode("nodetool.input.TTSModelInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"tts_model"}, defaultOutput: "output" });
}

// ASR Model Input — nodetool.input.ASRModelInput
export type ASRModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The speech recognition model to use as input. */
  value?: Connectable<ModelRef<"asr_model">>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface ASRModelInputOutputs {
  output: ModelRef<"asr_model">;
}

/**
 * Accepts an automatic speech recognition model as a parameter for workflows.
 * input, parameter, model, asr, transcription, speech
 */
export function asrModelInput(inputs: ASRModelInputInputs, options?: NodeOptions): NodeWithOutputs<ASRModelInputOutputs, "output"> {
  return createNode("nodetool.input.ASRModelInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"asr_model"}, defaultOutput: "output" });
}

// Embedding Model Input — nodetool.input.EmbeddingModelInput
export type EmbeddingModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The embedding model to use as input. */
  value?: Connectable<ModelRef<"embedding_model">>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface EmbeddingModelInputOutputs {
  output: ModelRef<"embedding_model">;
}

/**
 * Accepts an embedding model as a parameter for workflows.
 * input, parameter, model, embedding, vector
 */
export function embeddingModelInput(inputs: EmbeddingModelInputInputs, options?: NodeOptions): NodeWithOutputs<EmbeddingModelInputOutputs, "output"> {
  return createNode("nodetool.input.EmbeddingModelInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"embedding_model"}, defaultOutput: "output" });
}

// Dataframe Input — nodetool.input.DataframeInput
export type DataframeInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The dataframe to use as input. */
  value?: Connectable<DataframeRef>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface DataframeInputOutputs {
  output: DataframeRef;
}

/**
 * Accepts a reference to a dataframe asset for workflows.
 * input, parameter, dataframe, table, data
 */
export function dataframeInput(inputs: DataframeInputInputs, options?: NodeOptions): NodeWithOutputs<DataframeInputOutputs, "output"> {
  return createNode("nodetool.input.DataframeInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"dataframe"}, defaultOutput: "output" });
}

// Document Input — nodetool.input.DocumentInput
export type DocumentInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The document to use as input. */
  value?: Connectable<unknown>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface DocumentInputOutputs {
  output: any;
  text: string;
}

/**
 * Accepts an editable Markdown document or converts .txt, .html, .docx, or .pdf input files to Markdown, outputting both the document reference and its Markdown text.
 * input, parameter, document, markdown, text, pdf, docx, html, reference
 */
export function documentInput(inputs: DocumentInputInputs, options?: NodeOptions): NodeWithOutputs<DocumentInputOutputs> {
  return createNode("nodetool.input.DocumentInput", inputs, { id: options?.id, outputNames: ["output", "text"], outputTypes: {"output":"document","text":"str"} });
}

// Image Input — nodetool.input.ImageInput
export type ImageInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The image to use as input. */
  value?: Connectable<ImageRef>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface ImageInputOutputs {
  output: ImageRef;
}

/**
 * Accepts a reference to an image asset for workflows, specified by an 'ImageRef'.  An 'ImageRef' points to image data that can be used for display, analysis, or processing by vision models.
 * input, parameter, image, picture, graphic, visual, asset
 */
export function imageInput(inputs: ImageInputInputs, options?: NodeOptions): NodeWithOutputs<ImageInputOutputs, "output"> {
  return createNode("nodetool.input.ImageInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Image List Input — nodetool.input.ImageListInput
export type ImageListInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The list of images to use as input. */
  value?: Connectable<ImageRef[]>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface ImageListInputOutputs {
  output: ImageRef[];
}

/**
 * Accepts a list of image references as a parameter for workflows.
 * input, parameter, image, picture, graphic, visual, asset, list
 */
export function imageListInput(inputs: ImageListInputInputs, options?: NodeOptions): NodeWithOutputs<ImageListInputOutputs, "output"> {
  return createNode("nodetool.input.ImageListInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[image]"}, defaultOutput: "output" });
}

// Video List Input — nodetool.input.VideoListInput
export type VideoListInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The list of videos to use as input. */
  value?: Connectable<VideoRef[]>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface VideoListInputOutputs {
  output: VideoRef[];
}

/**
 * Accepts a list of video references as a parameter for workflows.
 * input, parameter, video, movie, clip, visual, asset, list
 */
export function videoListInput(inputs: VideoListInputInputs, options?: NodeOptions): NodeWithOutputs<VideoListInputOutputs, "output"> {
  return createNode("nodetool.input.VideoListInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[video]"}, defaultOutput: "output" });
}

// Audio List Input — nodetool.input.AudioListInput
export type AudioListInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The list of audio files to use as input. */
  value?: Connectable<AudioRef[]>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface AudioListInputOutputs {
  output: AudioRef[];
}

/**
 * Accepts a list of audio references as a parameter for workflows.
 * input, parameter, audio, sound, voice, speech, asset, list
 */
export function audioListInput(inputs: AudioListInputInputs, options?: NodeOptions): NodeWithOutputs<AudioListInputOutputs, "output"> {
  return createNode("nodetool.input.AudioListInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[audio]"}, defaultOutput: "output" });
}

// Text List Input — nodetool.input.TextListInput
export type TextListInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The list of text strings to use as input. */
  value?: Connectable<string[]>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface TextListInputOutputs {
  output: string[];
}

/**
 * Accepts a list of text strings as a parameter for workflows.
 * input, parameter, text, string, list
 */
export function textListInput(inputs: TextListInputInputs, options?: NodeOptions): NodeWithOutputs<TextListInputOutputs, "output"> {
  return createNode("nodetool.input.TextListInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[str]"}, defaultOutput: "output" });
}

// Video Input — nodetool.input.VideoInput
export type VideoInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The video to use as input. */
  value?: Connectable<VideoRef>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface VideoInputOutputs {
  output: VideoRef;
}

/**
 * Accepts a reference to a video asset for workflows, specified by a 'VideoRef'.  A 'VideoRef' points to video data that can be used for playback, analysis, frame extraction, or processing by video-capable models.
 * input, parameter, video, movie, clip, visual, asset
 */
export function videoInput(inputs: VideoInputInputs, options?: NodeOptions): NodeWithOutputs<VideoInputOutputs, "output"> {
  return createNode("nodetool.input.VideoInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"video"}, defaultOutput: "output" });
}

// Audio Input — nodetool.input.AudioInput
export type AudioInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The audio to use as input. */
  value?: Connectable<AudioRef>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface AudioInputOutputs {
  output: AudioRef;
}

/**
 * Accepts a reference to an audio asset for workflows, specified by an 'AudioRef'.  An 'AudioRef' points to audio data that can be used for playback, transcription, analysis, or processing by audio-capable models.
 * input, parameter, audio, sound, voice, speech, asset
 */
export function audioInput(inputs: AudioInputInputs, options?: NodeOptions): NodeWithOutputs<AudioInputOutputs, "output"> {
  return createNode("nodetool.input.AudioInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Model 3D Input — nodetool.input.Model3DInput
export type Model3DInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The 3D model to use as input. */
  value?: Connectable<unknown>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface Model3DInputOutputs {
  output: any;
}

/**
 * Accepts a reference to a 3D model asset for workflows, specified by a 'Model3DRef'.
 * A 'Model3DRef' points to 3D model data that can be used for visualization, processing,
 * or conversion by 3D-capable nodes.
 * input, parameter, 3d, model, mesh, obj, glb, stl, ply, asset
 */
export function model3DInput(inputs: Model3DInputInputs, options?: NodeOptions): NodeWithOutputs<Model3DInputOutputs, "output"> {
  return createNode("nodetool.input.Model3DInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"model_3d"}, defaultOutput: "output" });
}

// Realtime Audio Input — nodetool.input.RealtimeAudioInput
export type RealtimeAudioInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The audio to use as input. */
  value?: Connectable<AudioRef>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface RealtimeAudioInputOutputs {
  chunk: any;
}

/**
 * Accepts streaming audio data for workflows.
 * input, parameter, audio, sound, voice, speech, asset
 */
export function realtimeAudioInput(inputs: RealtimeAudioInputInputs, options?: NodeOptions): NodeWithOutputs<RealtimeAudioInputOutputs, "chunk"> {
  return createNode("nodetool.input.RealtimeAudioInput", inputs, { id: options?.id, outputNames: ["chunk"], outputTypes: {"chunk":"chunk"}, defaultOutput: "chunk", streaming: true, inputMode: "buffered", outputCorrelation: {"chunk":{"kind":"chunk","source":"__execution__"}} });
}

// Asset Folder Input — nodetool.input.AssetFolderInput
export type AssetFolderInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The folder to use as input. */
  value?: Connectable<FolderRef>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface AssetFolderInputOutputs {
  output: FolderRef;
}

/**
 * Accepts an asset folder as a parameter for workflows.
 * input, parameter, folder, path, folderpath, local_folder, filesystem
 */
export function assetFolderInput(inputs: AssetFolderInputInputs, options?: NodeOptions): NodeWithOutputs<AssetFolderInputOutputs, "output"> {
  return createNode("nodetool.input.AssetFolderInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"folder"}, defaultOutput: "output" });
}

// File Path Input — nodetool.input.FilePathInput
export type FilePathInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The path to use as input. */
  value?: Connectable<string>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface FilePathInputOutputs {
  output: string;
}

/**
 * Accepts a local filesystem path (to a file or directory) as input for workflows.
 * input, parameter, path, filepath, directory, local_file, filesystem
 */
export function filePathInput(inputs: FilePathInputInputs, options?: NodeOptions): NodeWithOutputs<FilePathInputOutputs, "output"> {
  return createNode("nodetool.input.FilePathInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}

// Document File Input — nodetool.input.DocumentFileInput
export type DocumentFileInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The path to the document file. */
  value?: Connectable<string>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface DocumentFileInputOutputs {
  document: any;
  path: string;
}

/**
 * Accepts a project or local file path pointing to an editable document and converts it into a document reference.
 * input, parameter, document, markdown, file, path, local_file, load
 */
export function documentFileInput(inputs: DocumentFileInputInputs, options?: NodeOptions): NodeWithOutputs<DocumentFileInputOutputs> {
  return createNode("nodetool.input.DocumentFileInput", inputs, { id: options?.id, outputNames: ["document", "path"], outputTypes: {"document":"document","path":"str"} });
}

// Message Input — nodetool.input.MessageInput
export type MessageInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The message object containing role, content, and metadata. */
  value?: Connectable<unknown>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface MessageInputOutputs {
  output: any;
}

/**
 * Accepts a chat message object for workflows.
 * input, parameter, message, chat, conversation
 */
export function messageInput(inputs: MessageInputInputs, options?: NodeOptions): NodeWithOutputs<MessageInputOutputs, "output"> {
  return createNode("nodetool.input.MessageInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"message"}, defaultOutput: "output" });
}

// Message List Input — nodetool.input.MessageListInput
export type MessageListInputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The list of message objects representing chat history. */
  value?: Connectable<unknown[]>;
  /** The description of the input for the workflow. */
  description?: Connectable<string>;
};

export interface MessageListInputOutputs {
  output: any[];
}

/**
 * Accepts a list of chat message objects for workflows.
 * input, parameter, messages, chat, conversation, history
 */
export function messageListInput(inputs: MessageListInputInputs, options?: NodeOptions): NodeWithOutputs<MessageListInputOutputs, "output"> {
  return createNode("nodetool.input.MessageListInput", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[message]"}, defaultOutput: "output" });
}

// Message Deconstructor — nodetool.input.MessageDeconstructor
export type MessageDeconstructorInputs = {
  /** The message object to deconstruct. */
  value?: Connectable<unknown>;
};

export interface MessageDeconstructorOutputs {
  id: string;
  thread_id: string;
  role: string;
  text: string;
  image: ImageRef;
  audio: AudioRef;
  model: ModelRef<"language_model">;
}

/**
 * Deconstructs a chat message object into its individual fields.
 * extract, decompose, message, fields, chat
 *
 * Use cases:
 * - Extract specific fields from a message (e.g., role, content, thread_id).
 * - Access message metadata for workflow logic.
 * - Process different parts of a message separately.
 */
export function messageDeconstructor(inputs: MessageDeconstructorInputs, options?: NodeOptions): NodeWithOutputs<MessageDeconstructorOutputs> {
  return createNode("nodetool.input.MessageDeconstructor", inputs, { id: options?.id, outputNames: ["id", "thread_id", "role", "text", "image", "audio", "model"], outputTypes: {"id":"str","thread_id":"str","role":"str","text":"str","image":"image","audio":"audio","model":"language_model"} });
}
