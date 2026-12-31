import type { Provider } from "@nodetool-ai/protocol";

export interface LanguageModelValue {
  type: "language_model";
  id: string;
  provider: Provider;
  name: string;
}

export interface ImageModelValue {
  type: "image_model";
  id: string;
  provider: Provider;
  name: string;
  path: string;
  aspectRatios?: string[];
  resolutions?: string[];
}

export interface VideoModelValue {
  type: "video_model";
  id: string;
  provider: Provider;
  name: string;
  supported_tasks?: string[];
}
