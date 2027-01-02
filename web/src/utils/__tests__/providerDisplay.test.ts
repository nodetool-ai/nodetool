import { describe, it, expect } from "@jest/globals";
import {
  isHuggingFaceProvider,
  isLocalProvider,
  isAccountBilledProvider,
  accountBilledServiceName,
  getModelUrl,
  toTitleCase,
  getProviderBaseName,
  formatGenericProviderName,
  getProviderDisplayName,
  groupProvidersBySite,
  getProviderUrl
} from "../providerDisplay";

describe("providerDisplay", () => {
  describe("isHuggingFaceProvider", () => {
    it("should return true for various HuggingFace formats", () => {
      expect(isHuggingFaceProvider("huggingface")).toBe(true);
      expect(isHuggingFaceProvider("huggingface/")).toBe(true);
      expect(isHuggingFaceProvider("huggingface/fireworks-ai")).toBe(true);
      expect(isHuggingFaceProvider("huggingface_cerebras")).toBe(true);
      expect(isHuggingFaceProvider("huggingface-nvidia")).toBe(true);
      expect(isHuggingFaceProvider("huggingface openai")).toBe(true);
      expect(isHuggingFaceProvider("HuggingFace")).toBe(true);
      expect(isHuggingFaceProvider("HUGGINGFACE")).toBe(true);
      expect(isHuggingFaceProvider("HuggingFaceOpenAI")).toBe(true);
      expect(isHuggingFaceProvider("HuggingFaceBlackForestLabs")).toBe(true);
    });

    it("should return false for non-HuggingFace providers", () => {
      expect(isHuggingFaceProvider("openai")).toBe(false);
      expect(isHuggingFaceProvider("anthropic")).toBe(false);
      expect(isHuggingFaceProvider("google")).toBe(false);
      expect(isHuggingFaceProvider("ollama")).toBe(false);
      expect(isHuggingFaceProvider("hugging")).toBe(false);
      expect(isHuggingFaceProvider("face")).toBe(false);
      expect(isHuggingFaceProvider("")).toBe(false);
      expect(isHuggingFaceProvider(undefined)).toBe(false);
      expect(isHuggingFaceProvider(null as unknown as string)).toBe(false);
    });
  });

  describe("getProviderDisplayName", () => {
    it("names the hosting provider for a HuggingFace route", () => {
      expect(getProviderDisplayName("huggingface_groq")).toBe(
        getProviderBaseName("huggingface_groq")
      );
    });

    it("formats any other provider id", () => {
      expect(getProviderDisplayName("google")).toBe("Gemini");
      expect(getProviderDisplayName("llama_cpp")).toBe("llama-server");
      expect(getProviderDisplayName("node_llama_cpp")).toBe("llama.cpp");
      expect(getProviderDisplayName("bf16")).toBe("bf16.ai");
      expect(getProviderDisplayName("aigrow")).toBe("AIGROW");
      expect(getProviderUrl("bf16")).toBe("https://bf16.ai");
      expect(getProviderDisplayName("trustedrouter")).toBe("TrustedRouter");
      expect(getProviderUrl("aigrow")).toBe("https://aigrow.gg");
      expect(getProviderDisplayName("sidehop")).toBe("Sidehop");
      expect(getProviderUrl("sidehop")).toBe("https://sidehop.com/");
      expect(getProviderDisplayName("aiapi_network")).toBe(
        "AI API (aiapi.network)"
      );
      expect(getProviderUrl("aiapi_network")).toBe("https://aiapi.network");
      expect(getProviderDisplayName(undefined)).toBe("");
    });

    it("distinguishes API-key and account-billed providers with plain-language labels", () => {
      expect(getProviderDisplayName("kling")).toBe("Kling AI (API key)");
      expect(getProviderDisplayName("kling_mcp")).toBe("Kling AI (your account)");
      expect(getProviderDisplayName("elevenlabs")).toBe("ElevenLabs (API key)");
      expect(getProviderDisplayName("elevenlabs_mcp")).toBe(
        "ElevenLabs (your account)"
      );
      expect(getProviderDisplayName("krea")).toBe("Krea (API key)");
      expect(getProviderDisplayName("krea_account")).toBe("Krea (your account)");
      expect(getProviderDisplayName("runway")).toBe("Runway (your account)");
      expect(getProviderDisplayName("pika")).toBe("Pika (your account)");

      expect(isAccountBilledProvider("kling_mcp")).toBe(true);
      expect(isAccountBilledProvider("elevenlabs_mcp")).toBe(true);
      expect(isAccountBilledProvider("krea_account")).toBe(true);
      expect(isAccountBilledProvider("runway")).toBe(true);
      expect(isAccountBilledProvider("pika")).toBe(true);
      expect(isAccountBilledProvider("kling")).toBe(false);
      expect(isAccountBilledProvider("krea")).toBe(false);
      expect(accountBilledServiceName("kling_mcp")).toBe("Kling AI");
      expect(accountBilledServiceName("krea_account")).toBe("Krea");
      expect(accountBilledServiceName("kling")).toBeNull();
    });
  });

  describe("toTitleCase", () => {
    it("should convert strings to title case", () => {
      expect(toTitleCase("hello world")).toBe("Hello World");
      expect(toTitleCase("HELLO WORLD")).toBe("Hello World");
      expect(toTitleCase("hElLo WoRlD")).toBe("Hello World");
      expect(toTitleCase("hello")).toBe("Hello");
      expect(toTitleCase("")).toBe("");
    });

    it("should handle multiple spaces", () => {
      expect(toTitleCase("hello   world")).toBe("Hello World");
      expect(toTitleCase("  hello  world  ")).toBe("Hello World");
    });

    it("should handle single word", () => {
      expect(toTitleCase("openai")).toBe("Openai");
      expect(toTitleCase("ANTHROPIC")).toBe("Anthropic");
    });
  });

  describe("getProviderBaseName", () => {
    it("should extract base name from HuggingFace providers", () => {
      expect(getProviderBaseName("huggingface/fireworks-ai")).toBe(
        "Fireworks Ai"
      );
      expect(getProviderBaseName("huggingface_cerebras")).toBe("Cerebras");
      expect(getProviderBaseName("huggingface-nvidia")).toBe("Nvidia");
      expect(getProviderBaseName("huggingface openai")).toBe("Openai");
      expect(getProviderBaseName("HuggingFaceOpenAI")).toBe("Open Ai");
      expect(getProviderBaseName("HuggingFaceBlackForestLabs")).toBe(
        "Black Forest Labs"
      );
    });

    it("should handle plain huggingface", () => {
      expect(getProviderBaseName("huggingface")).toBe("Hugging Face");
      expect(getProviderBaseName("HuggingFace")).toBe("Hugging Face");
      expect(getProviderBaseName("huggingface/")).toBe("Hugging Face");
    });

    it("should handle nested paths", () => {
      expect(getProviderBaseName("huggingface/org/model")).toBe("Model");
      expect(getProviderBaseName("provider/sub/path")).toBe("Path");
    });

    it("should normalize separators", () => {
      expect(getProviderBaseName("test-provider_name")).toBe(
        "Test Provider Name"
      );
      expect(getProviderBaseName("test--provider__name")).toBe(
        "Test Provider Name"
      );
    });

    it("should add spaces before capitals", () => {
      expect(getProviderBaseName("TestProvider")).toBe("Test Provider");
      expect(getProviderBaseName("testProviderName")).toBe(
        "Test Provider Name"
      );
      expect(getProviderBaseName("XMLParser")).toBe("Xmlparser");
    });

    it("should handle empty or undefined input", () => {
      expect(getProviderBaseName("")).toBe("");
      expect(getProviderBaseName(undefined)).toBe("");
      expect(getProviderBaseName(null as unknown as string)).toBe("");
    });

    it("should handle whitespace", () => {
      expect(getProviderBaseName("  test  provider  ")).toBe("Test Provider");
      expect(getProviderBaseName("huggingface/  test  ")).toBe("Test");
    });
  });

  describe("formatGenericProviderName", () => {
    it("names subscription providers by their product", () => {
      expect(formatGenericProviderName("chatgpt")).toBe("ChatGPT (browser)");
      expect(formatGenericProviderName("codex")).toBe("ChatGPT (Codex)");
      expect(formatGenericProviderName("claude_agent_sdk")).toBe("Claude");
    });

    it("should format generic provider names", () => {
      expect(formatGenericProviderName("openai")).toBe("OpenAI");
      expect(formatGenericProviderName("anthropic")).toBe("Anthropic");
      expect(formatGenericProviderName("test_provider")).toBe("Test Provider");
      expect(formatGenericProviderName("test-provider")).toBe("Test Provider");
      expect(formatGenericProviderName("hunyuan3d-v2")).toBe("Hunyuan3D V2");
      expect(formatGenericProviderName("trellis-2")).toBe("Trellis 2");
      expect(formatGenericProviderName("triposr")).toBe("TripoSR");
      expect(formatGenericProviderName("shap_e")).toBe("Shap-E");
      expect(formatGenericProviderName("point_e")).toBe("Point-E");
      expect(formatGenericProviderName("meshy")).toBe("Meshy");
      expect(formatGenericProviderName("rodin")).toBe("Rodin");
      expect(formatGenericProviderName("mlx")).toBe("MLX");
    });

    it("should handle special case for Google", () => {
      expect(formatGenericProviderName("google")).toBe("Gemini");
      expect(formatGenericProviderName("Google")).toBe("Gemini");
      expect(formatGenericProviderName("GOOGLE")).toBe("Gemini");
    });

    it("should handle special case for Z.ai", () => {
      expect(formatGenericProviderName("zai-org")).toBe("Z.ai");
      expect(formatGenericProviderName("zai_org")).toBe("Z.ai");
      expect(formatGenericProviderName("zai")).toBe("Z.ai");
    });

    it("should handle special case for Moonshot (Kimi)", () => {
      expect(formatGenericProviderName("moonshot")).toBe("Kimi");
      expect(formatGenericProviderName("Moonshot")).toBe("Kimi");
      expect(formatGenericProviderName("kimi")).toBe("Kimi");
    });

    it("should handle special case for Sarvam", () => {
      expect(formatGenericProviderName("sarvam")).toBe("Sarvam AI");
    });

    it("names the llama.cpp server provider after the server", () => {
      expect(formatGenericProviderName("llama_cpp")).toBe("llama-server");
      expect(formatGenericProviderName("llama-cpp")).toBe("llama-server");
      expect(formatGenericProviderName("llamacpp")).toBe("llama-server");
    });

    it("should handle FAL variants", () => {
      expect(formatGenericProviderName("fal_ai")).toBe("FAL");
      expect(formatGenericProviderName("fal-ai")).toBe("FAL");
      expect(formatGenericProviderName("falai")).toBe("FAL");
      expect(formatGenericProviderName("fal")).toBe("FAL");
    });

    // Review F2: the picker names a provider as its Settings card does.
    it("names providers as the Settings provider cards do", () => {
      expect(formatGenericProviderName("openrouter")).toBe("OpenRouter");
      expect(formatGenericProviderName("xai")).toBe("xAI");
      expect(formatGenericProviderName("bfl")).toBe("Black Forest Labs");
      expect(formatGenericProviderName("kie")).toBe("Kie.ai");
      expect(formatGenericProviderName("gemini_vertex")).toBe("Gemini (Google Cloud)");
      expect(formatGenericProviderName("comfy_cloud")).toBe("Comfy Cloud");
    });

    it("should handle ElevenLabs variants", () => {
      expect(formatGenericProviderName("elevenlabs")).toBe("ElevenLabs");
      expect(formatGenericProviderName("eleven_labs")).toBe("ElevenLabs");
      expect(formatGenericProviderName("eleven-labs")).toBe("ElevenLabs");
    });

    it("should handle other provider aliases", () => {
      expect(formatGenericProviderName("minimax")).toBe("MiniMax");
      expect(formatGenericProviderName("gmi")).toBe("GMI Cloud");
      expect(formatGenericProviderName("meta")).toBe("Meta AI");
      expect(formatGenericProviderName("alibaba")).toBe("Alibaba Cloud");
      expect(formatGenericProviderName("Alibaba")).toBe("Alibaba Cloud");
      expect(formatGenericProviderName("cohere")).toBe("Cohere");
      expect(formatGenericProviderName("voyage")).toBe("Voyage AI");
      expect(formatGenericProviderName("voyage-ai")).toBe("Voyage AI");
      expect(formatGenericProviderName("voyageai")).toBe("Voyage AI");
      expect(formatGenericProviderName("jina")).toBe("Jina AI");
      expect(formatGenericProviderName("jina-ai")).toBe("Jina AI");
      expect(formatGenericProviderName("jinaai")).toBe("Jina AI");
    });

    it("should add spaces before capitals", () => {
      expect(formatGenericProviderName("OpenAI")).toBe("OpenAI");
      expect(formatGenericProviderName("BlackForestLabs")).toBe(
        "Black Forest Labs"
      );
      expect(formatGenericProviderName("testProviderName")).toBe(
        "Test Provider Name"
      );
    });

    it("should handle empty or undefined input", () => {
      expect(formatGenericProviderName("")).toBe("");
      expect(formatGenericProviderName(undefined)).toBe("");
      expect(formatGenericProviderName(null as unknown as string)).toBe("");
    });

    it("should normalize multiple separators", () => {
      expect(formatGenericProviderName("test___provider---name")).toBe(
        "Test Provider Name"
      );
    });
  });

  describe("getProviderUrl", () => {
    it("should return HuggingFace URLs for HF providers", () => {
      expect(getProviderUrl("huggingface")).toBe("https://huggingface.co");
      expect(getProviderUrl("huggingface/fireworks-ai")).toBe(
        "https://huggingface.co/fireworks-ai"
      );
      expect(getProviderUrl("huggingface_cerebras")).toBe(
        "https://huggingface.co/cerebras"
      );
      expect(getProviderUrl("HuggingFaceBlackForestLabs")).toBe(
        "https://huggingface.co/blackforestlabs"
      );
    });

    it("should handle HuggingFace org aliases", () => {
      expect(getProviderUrl("huggingface/together")).toBe(
        "https://huggingface.co/togethercomputer"
      );
      expect(getProviderUrl("huggingface_sambanova")).toBe(
        "https://huggingface.co/sambanovasystems"
      );
    });

    it("should return URLs for known providers", () => {
      expect(getProviderUrl("ollama")).toBe("https://ollama.com");
      expect(getProviderUrl("Ollama")).toBe("https://ollama.com");
      expect(getProviderUrl("lmstudio")).toBe("https://lmstudio.ai");
      expect(getProviderUrl("LMStudio")).toBe("https://lmstudio.ai");
      expect(getProviderUrl("openai")).toBe("https://platform.openai.com");
      expect(getProviderUrl("OpenAI")).toBe("https://platform.openai.com");
      expect(getProviderUrl("anthropic")).toBe("https://console.anthropic.com");
      expect(getProviderUrl("Anthropic")).toBe("https://console.anthropic.com");
      expect(getProviderUrl("gemini")).toBe("https://ai.google.dev");
      expect(getProviderUrl("google")).toBe("https://ai.google.dev");
      expect(getProviderUrl("google_flow")).toBe("https://flow.google.com");
      expect(getProviderUrl("suno")).toBe("https://suno.com");
      expect(getProviderUrl("replicate")).toBe("https://replicate.com");
      expect(getProviderUrl("Replicate")).toBe("https://replicate.com");
      expect(getProviderUrl("meshy")).toBe("https://www.meshy.ai");
      expect(getProviderUrl("rodin")).toBe("https://rodin.ai");
      expect(getProviderUrl("triposr")).toBe("https://triposr.github.io");
      expect(getProviderUrl("trellis-2")).toBe("https://trellis3d.github.io");
      expect(getProviderUrl("shap_e")).toBe("https://github.com/openai/shap-e");
      expect(getProviderUrl("point_e")).toBe(
        "https://github.com/openai/point-e"
      );
      expect(getProviderUrl("hunyuan3d")).toBe(
        "https://github.com/Tencent/Hunyuan3D"
      );
      expect(getProviderUrl("zai")).toBe("https://z.ai");
      expect(getProviderUrl("zai-org")).toBe("https://z.ai");
      expect(getProviderUrl("Z.AI")).toBe("https://z.ai");
      expect(getProviderUrl("moonshot")).toBe("https://platform.moonshot.ai");
      expect(getProviderUrl("kimi")).toBe("https://platform.moonshot.ai");
      expect(getProviderUrl("sarvam")).toBe("https://www.sarvam.ai");
    });

    it("should return URLs for additional known providers", () => {
      expect(getProviderUrl("elevenlabs")).toBe("https://elevenlabs.io");
      expect(getProviderUrl("ElevenLabs")).toBe("https://elevenlabs.io");
      expect(getProviderUrl("fal")).toBe("https://fal.ai");
      expect(getProviderUrl("fal_ai")).toBe("https://fal.ai");
      expect(getProviderUrl("llama_cpp")).toBe(
        "https://github.com/ggerganov/llama.cpp"
      );
      expect(getProviderUrl("llama-cpp")).toBe(
        "https://github.com/ggerganov/llama.cpp"
      );
      expect(getProviderUrl("minimax")).toBe("https://platform.minimax.io");
      expect(getProviderUrl("gmi")).toBe("https://www.gmicloud.ai");
      expect(getProviderUrl("meta")).toBe("https://dev.meta.ai");
      expect(getProviderUrl("alibaba")).toBe(
        "https://modelstudio.console.alibabacloud.com/"
      );
      expect(getProviderUrl("cohere")).toBe("https://cohere.com");
      expect(getProviderUrl("voyage")).toBe("https://www.voyageai.com");
      expect(getProviderUrl("voyage-ai")).toBe("https://www.voyageai.com");
      expect(getProviderUrl("jina")).toBe("https://jina.ai");
      expect(getProviderUrl("jina-ai")).toBe("https://jina.ai");
    });

    it("should return null for unknown providers", () => {
      expect(getProviderUrl("unknown")).toBeNull();
      expect(getProviderUrl("test-provider")).toBeNull();
      expect(getProviderUrl("random")).toBeNull();
    });

    it("should handle empty or undefined input", () => {
      expect(getProviderUrl("")).toBeNull();
      expect(getProviderUrl(undefined)).toBeNull();
      expect(getProviderUrl(null as unknown as string)).toBeNull();
    });

    it("should handle partial matches", () => {
      expect(getProviderUrl("my-ollama-instance")).toBe("https://ollama.com");
      expect(getProviderUrl("openai-custom")).toBe(
        "https://platform.openai.com"
      );
      expect(getProviderUrl("anthropic-claude")).toBe(
        "https://console.anthropic.com"
      );
    });

    it("should handle complex HuggingFace paths", () => {
      expect(getProviderUrl("huggingface/org/sub/path")).toBe(
        "https://huggingface.co/path"
      );
      expect(getProviderUrl("HuggingFace/")).toBe("https://huggingface.co");
    });

    it("should normalize HuggingFace slugs", () => {
      expect(getProviderUrl("huggingface/Test Provider")).toBe(
        "https://huggingface.co/test-provider"
      );
      expect(getProviderUrl("huggingface_test_provider")).toBe(
        "https://huggingface.co/test-provider"
      );
      expect(getProviderUrl("HuggingFaceTestProvider")).toBe(
        "https://huggingface.co/testprovider"
      );
    });
  });

  describe("groupProvidersBySite", () => {
    it("splits enabled providers into cloud and local, and keeps disabled ones apart", () => {
      const groups = groupProvidersBySite(
        ["openai", "stable_diffusion_cpp", "huggingface-local", "anthropic", "ollama"],
        { ollama: false }
      );
      expect(groups.cloud.map((g) => g.label)).toEqual(["Anthropic", "OpenAI"]);
      expect(groups.local.map((g) => g.label)).toEqual([
        "Hugging Face",
        "sd.cpp"
      ]);
      expect(groups.disabled.map((g) => g.provider)).toEqual(["ollama"]);
    });
  });

  describe("the local Hugging Face provider", () => {
    it("names the provider, not where it runs", () => {
      expect(getProviderDisplayName("huggingface-local")).toBe("Hugging Face");
      expect(getProviderDisplayName("huggingface")).toBe("Hugging Face");
    });
  });

  describe("isLocalProvider", () => {
    it("returns true for local providers", () => {
      expect(isLocalProvider("huggingface-local")).toBe(true);
      expect(isLocalProvider("ollama")).toBe(true);
      expect(isLocalProvider("llama_cpp")).toBe(true);
      expect(isLocalProvider("llama-cpp")).toBe(true);
      expect(isLocalProvider("llamacpp")).toBe(true);
      expect(isLocalProvider("mlx")).toBe(true);
    });

    it("counts the in-process and self-hosted engines as local", () => {
      for (const id of [
        "node_llama_cpp",
        "stable_diffusion_cpp",
        "transformers_js",
        "whisper_cpp",
        "whisper_cpp_server",
        "lmstudio",
        "vllm"
      ]) {
        expect(isLocalProvider(id)).toBe(true);
      }
    });

    it("is case-insensitive", () => {
      expect(isLocalProvider("Ollama")).toBe(true);
      expect(isLocalProvider("OLLAMA")).toBe(true);
      expect(isLocalProvider("MLX")).toBe(true);
      expect(isLocalProvider("HuggingFace-Local")).toBe(true);
      expect(isLocalProvider("LLAMA_CPP")).toBe(true);
    });

    it("returns false for cloud providers", () => {
      expect(isLocalProvider("openai")).toBe(false);
      expect(isLocalProvider("anthropic")).toBe(false);
      expect(isLocalProvider("google")).toBe(false);
      expect(isLocalProvider("huggingface")).toBe(false);
    });

    it("returns false for undefined/empty", () => {
      expect(isLocalProvider(undefined)).toBe(false);
      expect(isLocalProvider("")).toBe(false);
    });
  });

  describe("getModelUrl", () => {
    it("returns null when modelId is missing", () => {
      expect(getModelUrl("openai", undefined)).toBeNull();
      expect(getModelUrl("openai", "")).toBeNull();
    });

    it("returns HuggingFace URL for HF provider", () => {
      expect(getModelUrl("huggingface", "user/repo")).toBe(
        "https://huggingface.co/user/repo"
      );
      expect(getModelUrl("huggingface-local", "user/repo")).toBe(
        "https://huggingface.co/user/repo"
      );
    });

    it("returns Ollama library URL for Ollama models", () => {
      expect(getModelUrl("ollama", "gemma:2b")).toBe(
        "https://ollama.com/library/gemma"
      );
    });

    it("returns OpenAI docs URL", () => {
      expect(getModelUrl("openai", "gpt-4")).toBe(
        "https://platform.openai.com/docs/models"
      );
    });

    it("returns Anthropic docs URL", () => {
      expect(getModelUrl("anthropic", "claude-3")).toBe(
        "https://docs.anthropic.com/claude/docs/models-overview"
      );
    });

    it("returns Google docs URL", () => {
      expect(getModelUrl("gemini", "gemini-pro")).toBe(
        "https://ai.google.dev/models"
      );
      expect(getModelUrl("google", "gemini-pro")).toBe(
        "https://ai.google.dev/models"
      );
      expect(getModelUrl("google_flow", "veo-3.1-lite")).toBe(
        "https://flow.google.com"
      );
      expect(getModelUrl("suno", "chirp-junco")).toBe("https://suno.com");
    });

    it("infers Ollama from model ID with colon", () => {
      expect(getModelUrl("", "llama3:latest")).toBe(
        "https://ollama.com/library/llama3"
      );
    });

    it("infers HuggingFace as default", () => {
      expect(getModelUrl("", "user/model")).toBe(
        "https://huggingface.co/user/model"
      );
    });

    it("uses modelType hint for llama_model", () => {
      expect(getModelUrl("", "some-model", "llama_model")).toBe(
        "https://ollama.com/library/some-model"
      );
    });

    it("returns Mistral docs URL", () => {
      expect(getModelUrl("mistral", "mistral-large")).toBe(
        "https://docs.mistral.ai/getting-started/models/"
      );
    });

    it("returns HuggingFace URL for HF sub-providers", () => {
      expect(getModelUrl("hf_inference", "user/repo")).toBe(
        "https://huggingface.co/user/repo"
      );
      expect(getModelUrl("huggingface_cerebras", "user/repo")).toBe(
        "https://huggingface.co/user/repo"
      );
    });

    it("returns null for unknown provider", () => {
      expect(getModelUrl("unknown", "model")).toBeNull();
    });
  });
});
