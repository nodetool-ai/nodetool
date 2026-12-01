// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { ImageRef, AudioRef, VideoRef, DataframeRef, FolderRef, ModelRef } from "../../types.js";

// Value Input — nodetool.input.ValueInput
export type ValueInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** Value */
  value?: unknown;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface ValueInputOutputs {
  output: any;
}

/** Accept a named workflow parameter without converting its value. */
export function valueInput(inputs: ValueInputInputs): Promise<ValueInputOutputs> {
  return callNode<ValueInputOutputs>("nodetool.input.ValueInput", inputs);
}

// Float Input — nodetool.input.FloatInput
export type FloatInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** Value */
  value?: number;
  /** The description of the input for the workflow. */
  description?: string;
  /** Min */
  min?: number;
  /** Max */
  max?: number;
};

export interface FloatInputOutputs {
  output: number;
}

/**
 * Accepts a floating-point number as a parameter for workflows, typically constrained by a minimum and maximum value.  This input allows for precise numeric settings, such as adjustments, scores, or any value requiring decimal precision.
 * input, parameter, float, number, decimal, range
 */
export function floatInput(inputs: FloatInputInputs): Promise<FloatInputOutputs> {
  return callNode<FloatInputOutputs>("nodetool.input.FloatInput", inputs);
}

// Boolean Input — nodetool.input.BooleanInput
export type BooleanInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** Value */
  value?: boolean;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface BooleanInputOutputs {
  output: boolean;
}

/**
 * Accepts a boolean (true/false) value as a parameter for workflows.  This input is used for binary choices, enabling or disabling features, or controlling conditional logic paths.
 * input, parameter, boolean, bool, toggle, switch, flag
 */
export function booleanInput(inputs: BooleanInputInputs): Promise<BooleanInputOutputs> {
  return callNode<BooleanInputOutputs>("nodetool.input.BooleanInput", inputs);
}

// Integer Input — nodetool.input.IntegerInput
export type IntegerInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** Value */
  value?: number;
  /** The description of the input for the workflow. */
  description?: string;
  /** Min */
  min?: number;
  /** Max */
  max?: number;
};

export interface IntegerInputOutputs {
  output: number;
}

/**
 * Accepts an integer (whole number) as a parameter for workflows, typically constrained by a minimum and maximum value.  This input is used for discrete numeric values like counts, indices, or iteration limits.
 * input, parameter, integer, number, count, index, whole_number
 */
export function integerInput(inputs: IntegerInputInputs): Promise<IntegerInputOutputs> {
  return callNode<IntegerInputOutputs>("nodetool.input.IntegerInput", inputs);
}

// String Input — nodetool.input.StringInput
export type StringInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** Value */
  value?: string;
  /** The description of the input for the workflow. */
  description?: string;
  /** Maximum number of characters allowed. Use 0 for unlimited. */
  max_length?: number;
  /** Controls whether the UI should render the input as single-line or multiline. */
  line_mode?: string;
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
export function stringInput(inputs: StringInputInputs): Promise<StringInputOutputs> {
  return callNode<StringInputOutputs>("nodetool.input.StringInput", inputs);
}

// Select Input — nodetool.input.SelectInput
export type SelectInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The currently selected value. */
  value?: string;
  /** The description of the input for the workflow. */
  description?: string;
  /** The list of available options to choose from. */
  options?: string[];
  /** The enum type name this select corresponds to (for type matching). */
  enum_type_name?: string;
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
export function selectInput(inputs: SelectInputInputs): Promise<SelectInputOutputs> {
  return callNode<SelectInputOutputs>("nodetool.input.SelectInput", inputs);
}

// String List Input — nodetool.input.StringListInput
export type StringListInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The list of strings to use as input. */
  value?: string[];
  /** The description of the input for the workflow. */
  description?: string;
};

export interface StringListInputOutputs {
  output: string[];
}

/**
 * Accepts a list of strings as a parameter for workflows.
 * input, parameter, string, text, label, name, value
 */
export function stringListInput(inputs: StringListInputInputs): Promise<StringListInputOutputs> {
  return callNode<StringListInputOutputs>("nodetool.input.StringListInput", inputs);
}

// Folder Path Input — nodetool.input.FolderPathInput
export type FolderPathInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The folder path to use as input. */
  value?: string;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface FolderPathInputOutputs {
  output: string;
}

/**
 * Accepts a folder path as a parameter for workflows.
 * input, parameter, folder, path, folderpath, local_folder, filesystem
 */
export function folderPathInput(inputs: FolderPathInputInputs): Promise<FolderPathInputOutputs> {
  return callNode<FolderPathInputOutputs>("nodetool.input.FolderPathInput", inputs);
}

// Hugging Face Model Input — nodetool.input.HuggingFaceModelInput
export type HuggingFaceModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The Hugging Face model to use as input. */
  value?: unknown;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface HuggingFaceModelInputOutputs {
  output: any;
}

/**
 * Accepts a Hugging Face model as a parameter for workflows.
 * input, parameter, model, huggingface, hugging_face, model_name
 */
export function huggingFaceModelInput(inputs: HuggingFaceModelInputInputs): Promise<HuggingFaceModelInputOutputs> {
  return callNode<HuggingFaceModelInputOutputs>("nodetool.input.HuggingFaceModelInput", inputs);
}

// Color Input — nodetool.input.ColorInput
export type ColorInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The color to use as input. */
  value?: unknown;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface ColorInputOutputs {
  output: any;
}

/**
 * Accepts a color value as a parameter for workflows.
 * input, parameter, color, color_picker, color_input
 */
export function colorInput(inputs: ColorInputInputs): Promise<ColorInputOutputs> {
  return callNode<ColorInputOutputs>("nodetool.input.ColorInput", inputs);
}

// Image Size Input — nodetool.input.ImageSizeInput
export type ImageSizeInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The image size to use as input. */
  value: unknown;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface ImageSizeInputOutputs {
  output: any;
}

/**
 * Accepts image dimensions as a parameter for workflows.
 * input, parameter, image_size, resolution, width, height, dimensions
 */
export function imageSizeInput(inputs: ImageSizeInputInputs): Promise<ImageSizeInputOutputs> {
  return callNode<ImageSizeInputOutputs>("nodetool.input.ImageSizeInput", inputs);
}

// Language Model Input — nodetool.input.LanguageModelInput
export type LanguageModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The language model to use as input. */
  value?: ModelRef<"language_model">;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface LanguageModelInputOutputs {
  output: ModelRef<"language_model">;
}

/**
 * Accepts a language model as a parameter for workflows.
 * input, parameter, model, language, model_name
 */
export function languageModelInput(inputs: LanguageModelInputInputs): Promise<LanguageModelInputOutputs> {
  return callNode<LanguageModelInputOutputs>("nodetool.input.LanguageModelInput", inputs);
}

// Image Model Input — nodetool.input.ImageModelInput
export type ImageModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The image generation model to use as input. */
  value?: ModelRef<"image_model">;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface ImageModelInputOutputs {
  output: ModelRef<"image_model">;
}

/**
 * Accepts an image generation model as a parameter for workflows.
 * input, parameter, model, image, generation
 */
export function imageModelInput(inputs: ImageModelInputInputs): Promise<ImageModelInputOutputs> {
  return callNode<ImageModelInputOutputs>("nodetool.input.ImageModelInput", inputs);
}

// Video Model Input — nodetool.input.VideoModelInput
export type VideoModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The video generation model to use as input. */
  value?: ModelRef<"video_model">;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface VideoModelInputOutputs {
  output: ModelRef<"video_model">;
}

/**
 * Accepts a video generation model as a parameter for workflows.
 * input, parameter, model, video, generation
 */
export function videoModelInput(inputs: VideoModelInputInputs): Promise<VideoModelInputOutputs> {
  return callNode<VideoModelInputOutputs>("nodetool.input.VideoModelInput", inputs);
}

// TTS Model Input — nodetool.input.TTSModelInput
export type TTSModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The text-to-speech model to use as input. */
  value?: ModelRef<"tts_model">;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface TTSModelInputOutputs {
  output: ModelRef<"tts_model">;
}

/**
 * Accepts a text-to-speech model as a parameter for workflows.
 * input, parameter, model, tts, speech, voice
 */
export function ttsModelInput(inputs: TTSModelInputInputs): Promise<TTSModelInputOutputs> {
  return callNode<TTSModelInputOutputs>("nodetool.input.TTSModelInput", inputs);
}

// ASR Model Input — nodetool.input.ASRModelInput
export type ASRModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The speech recognition model to use as input. */
  value?: ModelRef<"asr_model">;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface ASRModelInputOutputs {
  output: ModelRef<"asr_model">;
}

/**
 * Accepts an automatic speech recognition model as a parameter for workflows.
 * input, parameter, model, asr, transcription, speech
 */
export function asrModelInput(inputs: ASRModelInputInputs): Promise<ASRModelInputOutputs> {
  return callNode<ASRModelInputOutputs>("nodetool.input.ASRModelInput", inputs);
}

// Embedding Model Input — nodetool.input.EmbeddingModelInput
export type EmbeddingModelInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The embedding model to use as input. */
  value?: ModelRef<"embedding_model">;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface EmbeddingModelInputOutputs {
  output: ModelRef<"embedding_model">;
}

/**
 * Accepts an embedding model as a parameter for workflows.
 * input, parameter, model, embedding, vector
 */
export function embeddingModelInput(inputs: EmbeddingModelInputInputs): Promise<EmbeddingModelInputOutputs> {
  return callNode<EmbeddingModelInputOutputs>("nodetool.input.EmbeddingModelInput", inputs);
}

// Dataframe Input — nodetool.input.DataframeInput
export type DataframeInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The dataframe to use as input. */
  value?: DataframeRef;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface DataframeInputOutputs {
  output: DataframeRef;
}

/**
 * Accepts a reference to a dataframe asset for workflows.
 * input, parameter, dataframe, table, data
 */
export function dataframeInput(inputs: DataframeInputInputs): Promise<DataframeInputOutputs> {
  return callNode<DataframeInputOutputs>("nodetool.input.DataframeInput", inputs);
}

// Document Input — nodetool.input.DocumentInput
export type DocumentInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The document to use as input. */
  value?: unknown;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface DocumentInputOutputs {
  output: any;
  text: string;
}

/**
 * Accepts an editable Markdown document or converts .txt, .html, .docx, or .pdf input files to Markdown, outputting both the document reference and its Markdown text.
 * input, parameter, document, markdown, text, pdf, docx, html, reference
 */
export function documentInput(inputs: DocumentInputInputs): Promise<DocumentInputOutputs> {
  return callNode<DocumentInputOutputs>("nodetool.input.DocumentInput", inputs);
}

// Image Input — nodetool.input.ImageInput
export type ImageInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The image to use as input. */
  value?: ImageRef;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface ImageInputOutputs {
  output: ImageRef;
}

/**
 * Accepts a reference to an image asset for workflows, specified by an 'ImageRef'.  An 'ImageRef' points to image data that can be used for display, analysis, or processing by vision models.
 * input, parameter, image, picture, graphic, visual, asset
 */
export function imageInput(inputs: ImageInputInputs): Promise<ImageInputOutputs> {
  return callNode<ImageInputOutputs>("nodetool.input.ImageInput", inputs);
}

// Image List Input — nodetool.input.ImageListInput
export type ImageListInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The list of images to use as input. */
  value?: ImageRef[];
  /** The description of the input for the workflow. */
  description?: string;
};

export interface ImageListInputOutputs {
  output: ImageRef[];
}

/**
 * Accepts a list of image references as a parameter for workflows.
 * input, parameter, image, picture, graphic, visual, asset, list
 */
export function imageListInput(inputs: ImageListInputInputs): Promise<ImageListInputOutputs> {
  return callNode<ImageListInputOutputs>("nodetool.input.ImageListInput", inputs);
}

// Video List Input — nodetool.input.VideoListInput
export type VideoListInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The list of videos to use as input. */
  value?: VideoRef[];
  /** The description of the input for the workflow. */
  description?: string;
};

export interface VideoListInputOutputs {
  output: VideoRef[];
}

/**
 * Accepts a list of video references as a parameter for workflows.
 * input, parameter, video, movie, clip, visual, asset, list
 */
export function videoListInput(inputs: VideoListInputInputs): Promise<VideoListInputOutputs> {
  return callNode<VideoListInputOutputs>("nodetool.input.VideoListInput", inputs);
}

// Audio List Input — nodetool.input.AudioListInput
export type AudioListInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The list of audio files to use as input. */
  value?: AudioRef[];
  /** The description of the input for the workflow. */
  description?: string;
};

export interface AudioListInputOutputs {
  output: AudioRef[];
}

/**
 * Accepts a list of audio references as a parameter for workflows.
 * input, parameter, audio, sound, voice, speech, asset, list
 */
export function audioListInput(inputs: AudioListInputInputs): Promise<AudioListInputOutputs> {
  return callNode<AudioListInputOutputs>("nodetool.input.AudioListInput", inputs);
}

// Text List Input — nodetool.input.TextListInput
export type TextListInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The list of text strings to use as input. */
  value?: string[];
  /** The description of the input for the workflow. */
  description?: string;
};

export interface TextListInputOutputs {
  output: string[];
}

/**
 * Accepts a list of text strings as a parameter for workflows.
 * input, parameter, text, string, list
 */
export function textListInput(inputs: TextListInputInputs): Promise<TextListInputOutputs> {
  return callNode<TextListInputOutputs>("nodetool.input.TextListInput", inputs);
}

// Video Input — nodetool.input.VideoInput
export type VideoInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The video to use as input. */
  value?: VideoRef;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface VideoInputOutputs {
  output: VideoRef;
}

/**
 * Accepts a reference to a video asset for workflows, specified by a 'VideoRef'.  A 'VideoRef' points to video data that can be used for playback, analysis, frame extraction, or processing by video-capable models.
 * input, parameter, video, movie, clip, visual, asset
 */
export function videoInput(inputs: VideoInputInputs): Promise<VideoInputOutputs> {
  return callNode<VideoInputOutputs>("nodetool.input.VideoInput", inputs);
}

// Audio Input — nodetool.input.AudioInput
export type AudioInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The audio to use as input. */
  value?: AudioRef;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface AudioInputOutputs {
  output: AudioRef;
}

/**
 * Accepts a reference to an audio asset for workflows, specified by an 'AudioRef'.  An 'AudioRef' points to audio data that can be used for playback, transcription, analysis, or processing by audio-capable models.
 * input, parameter, audio, sound, voice, speech, asset
 */
export function audioInput(inputs: AudioInputInputs): Promise<AudioInputOutputs> {
  return callNode<AudioInputOutputs>("nodetool.input.AudioInput", inputs);
}

// Model 3D Input — nodetool.input.Model3DInput
export type Model3DInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The 3D model to use as input. */
  value?: unknown;
  /** The description of the input for the workflow. */
  description?: string;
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
export function model3DInput(inputs: Model3DInputInputs): Promise<Model3DInputOutputs> {
  return callNode<Model3DInputOutputs>("nodetool.input.Model3DInput", inputs);
}

// Realtime Audio Input — nodetool.input.RealtimeAudioInput
export type RealtimeAudioInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The audio to use as input. */
  value?: AudioRef;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface RealtimeAudioInputOutputs {
  chunk: any;
}

/**
 * Accepts streaming audio data for workflows.
 * input, parameter, audio, sound, voice, speech, asset
 */
export function realtimeAudioInput(inputs: RealtimeAudioInputInputs): Promise<RealtimeAudioInputOutputs> {
  return callNode<RealtimeAudioInputOutputs>("nodetool.input.RealtimeAudioInput", inputs);
}

realtimeAudioInput.stream = function (inputs: RealtimeAudioInputInputs): AsyncIterable<Partial<RealtimeAudioInputOutputs>> {
  return streamNode<Partial<RealtimeAudioInputOutputs>>("nodetool.input.RealtimeAudioInput", inputs);
};

// Asset Folder Input — nodetool.input.AssetFolderInput
export type AssetFolderInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The folder to use as input. */
  value?: FolderRef;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface AssetFolderInputOutputs {
  output: FolderRef;
}

/**
 * Accepts an asset folder as a parameter for workflows.
 * input, parameter, folder, path, folderpath, local_folder, filesystem
 */
export function assetFolderInput(inputs: AssetFolderInputInputs): Promise<AssetFolderInputOutputs> {
  return callNode<AssetFolderInputOutputs>("nodetool.input.AssetFolderInput", inputs);
}

// File Path Input — nodetool.input.FilePathInput
export type FilePathInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The path to use as input. */
  value?: string;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface FilePathInputOutputs {
  output: string;
}

/**
 * Accepts a local filesystem path (to a file or directory) as input for workflows.
 * input, parameter, path, filepath, directory, local_file, filesystem
 */
export function filePathInput(inputs: FilePathInputInputs): Promise<FilePathInputOutputs> {
  return callNode<FilePathInputOutputs>("nodetool.input.FilePathInput", inputs);
}

// Document File Input — nodetool.input.DocumentFileInput
export type DocumentFileInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The path to the document file. */
  value?: string;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface DocumentFileInputOutputs {
  document: any;
  path: string;
}

/**
 * Accepts a project or local file path pointing to an editable document and converts it into a document reference.
 * input, parameter, document, markdown, file, path, local_file, load
 */
export function documentFileInput(inputs: DocumentFileInputInputs): Promise<DocumentFileInputOutputs> {
  return callNode<DocumentFileInputOutputs>("nodetool.input.DocumentFileInput", inputs);
}

// Message Input — nodetool.input.MessageInput
export type MessageInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The message object containing role, content, and metadata. */
  value?: unknown;
  /** The description of the input for the workflow. */
  description?: string;
};

export interface MessageInputOutputs {
  output: any;
}

/**
 * Accepts a chat message object for workflows.
 * input, parameter, message, chat, conversation
 */
export function messageInput(inputs: MessageInputInputs): Promise<MessageInputOutputs> {
  return callNode<MessageInputOutputs>("nodetool.input.MessageInput", inputs);
}

// Message List Input — nodetool.input.MessageListInput
export type MessageListInputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The list of message objects representing chat history. */
  value?: unknown[];
  /** The description of the input for the workflow. */
  description?: string;
};

export interface MessageListInputOutputs {
  output: any[];
}

/**
 * Accepts a list of chat message objects for workflows.
 * input, parameter, messages, chat, conversation, history
 */
export function messageListInput(inputs: MessageListInputInputs): Promise<MessageListInputOutputs> {
  return callNode<MessageListInputOutputs>("nodetool.input.MessageListInput", inputs);
}

// Message Deconstructor — nodetool.input.MessageDeconstructor
export type MessageDeconstructorInputs = {
  /** The message object to deconstruct. */
  value?: unknown;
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
export function messageDeconstructor(inputs: MessageDeconstructorInputs): Promise<MessageDeconstructorOutputs> {
  return callNode<MessageDeconstructorOutputs>("nodetool.input.MessageDeconstructor", inputs);
}
