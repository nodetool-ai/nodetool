/**
 * `nodetool generate` — generate media from any provider, from the terminal.
 *
 *   nodetool generate fal_ai flux-schnell "a red fox in snow" -o fox.png
 *   nodetool generate openai gpt-image-1 "a logo" --aspect-ratio 1:1
 *   nodetool generate fal_ai --list-models            # discover model ids
 *
 * Built to be agent-friendly: positional `<provider> <model> <prompt>`, lenient
 * model/provider name matching, `--json` machine output, and a `--list-models`
 * discovery mode. Today it covers text-to-image (and image-to-image with
 * `--image`); the surface is shaped to grow to other modalities.
 *
 * Heavy deps (runtime providers, DB) load lazily inside the action.
 */
import type { Command } from "commander";
import { parseNumericOption } from "@nodetool-ai/cli-common/numeric-options";
import {
  formatPricedModel,
  mediaToolCall,
  parseGenerateKind,
  priceAndSortModels,
  runMediaToolCall,
  type ListedModel
} from "./generate-media.js";
import type {
  ImageModel,
  ImageToImageParams,
  TextToImageParams
} from "@nodetool-ai/runtime";

export interface GenerateCliOptions {
  output?: string;
  width?: string;
  height?: string;
  aspectRatio?: string;
  negativePrompt?: string;
  seed?: string;
  numImages?: string;
  steps?: string;
  guidance?: string;
  strength?: string;
  image?: string[];
  listModels?: boolean;
  json?: boolean;
  kind?: string;
  voice?: string;
  speed?: string;
  instructions?: string;
  duration?: string;
  resolution?: string;
}

/** Hyphen/space spellings agents are likely to type for an underscored id. */
const PROVIDER_ALIASES: Record<string, string> = {
  fal: "fal_ai",
  "fal-ai": "fal_ai",
  falai: "fal_ai",
  "eleven-labs": "elevenlabs",
  "claude-agent-sdk": "claude_agent_sdk",
  "llama-cpp": "llama_cpp"
};

const normKey = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9]/g, "");

function pickExtension(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0x89 && bytes[1] === 0x50) return "png";
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return "jpg";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49) return "gif";
  if (
    bytes.length >= 12 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return "webp";
  return "png";
}

/** Resolve a user-typed provider name to a registered runtime provider id. */
function resolveProviderId(input: string, registered: string[]): string | null {
  const lower = input.toLowerCase();
  const underscore = lower.replace(/[-\s]+/g, "_");
  for (const candidate of [lower, underscore]) {
    if (registered.includes(candidate)) return candidate;
    if (
      PROVIDER_ALIASES[candidate] &&
      registered.includes(PROVIDER_ALIASES[candidate])
    )
      return PROVIDER_ALIASES[candidate];
  }
  return null;
}

/** Match a loose model name ("flux-schnell") to a real image model. */
function resolveImageModel(
  models: ImageModel[],
  input: string,
  provider: string
): ImageModel {
  if (models.length === 0) {
    // No manifest available — trust the raw id (works for FAL endpoint ids).
    return {
      id: input,
      name: input,
      provider: provider
    };
  }
  const want = normKey(input);
  const exact = models.find((m) => m.id === input);
  if (exact) return exact;
  const norm = models.find(
    (m) => normKey(m.id) === want || normKey(m.name) === want
  );
  if (norm) return norm;
  const suffix = models.find(
    (m) => m.id.endsWith(input) || normKey(m.id).endsWith(want)
  );
  if (suffix) return suffix;
  const partial = models.filter(
    (m) => normKey(m.id).includes(want) || normKey(m.name).includes(want)
  );
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    const list = partial
      .slice(0, 10)
      .map((m) => `  ${m.id}`)
      .join("\n");
    throw new Error(
      `Model "${input}" is ambiguous for ${provider}. Candidates:\n${list}\n` +
        `Pass a full model id.`
    );
  }
  if (input.includes("/")) {
    return {
      id: input,
      name: input,
      provider: provider
    };
  }
  throw new Error(
    `Model "${input}" not found for ${provider}. ` +
      `Run \`nodetool generate ${provider} --list-models\` to see image model ids. ` +
      "For speech or video, pass --kind speech or --kind video."
  );
}

/**
 * Init the secret DB under `writer.lock` so encrypted keys resolve; env-only
 * keys work regardless. Returns `true` when the local DB was opened and must
 * be closed via `closeLocalDb()`.
 */
async function initSecretStore(opts: GenerateCliOptions): Promise<boolean> {
  try {
    const { setupLocalDb } = await import("@nodetool-ai/cli-local/local-db");
    const { initMasterKey } = await import("@nodetool-ai/security");
    await setupLocalDb({ unlockSecrets: false });
    try {
      await initMasterKey();
    } catch {
      // Decryption is best-effort; env-var keys still resolve via the registry.
    }
    return true;
  } catch (err) {
    const { ReservedDbPathError, WriterLockBusyError } = await import(
      "@nodetool-ai/config/writer-lock"
    );
    if (err instanceof ReservedDbPathError) {
      throw err;
    }
    if (err instanceof WriterLockBusyError && !opts.json) {
      process.stderr.write(
        `Note: ${err.message} Continuing with environment provider keys only.\n`
      );
    }
    // No DB available — rely on process.env for the provider key.
    return false;
  }
}

export interface ImageNumberOptions {
  numImages: number;
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  guidance?: number;
  strength?: number;
}

/**
 * The numeric image flags, read strictly. `parseInt` read `--width 1024px` as
 * 1024 and `--width abc` as NaN, which JSON sends as null, so a typo reached a
 * paid generation as a different request. A flag that cannot be read fails
 * before any provider call.
 */
export function imageNumberOptions(opts: Pick<GenerateCliOptions, "numImages" | "width" | "height" | "seed" | "steps" | "guidance" | "strength">): ImageNumberOptions {
  const read = (value: string | undefined, flag: string, constraints: Parameters<typeof parseNumericOption>[2]): number | undefined =>
    value === undefined ? undefined : parseNumericOption(value, flag, constraints);
  const result: ImageNumberOptions = { numImages: read(opts.numImages, "--num-images", { integer: true, min: 1 }) ?? 1 };
  const width = read(opts.width, "--width", { integer: true, min: 1 });
  const height = read(opts.height, "--height", { integer: true, min: 1 });
  const seed = read(opts.seed, "--seed", { integer: true });
  const steps = read(opts.steps, "--steps", { integer: true, min: 1 });
  const guidance = read(opts.guidance, "--guidance", {});
  const strength = read(opts.strength, "--strength", { min: 0, max: 1 });
  if (width !== undefined) result.width = width;
  if (height !== undefined) result.height = height;
  if (seed !== undefined) result.seed = seed;
  if (steps !== undefined) result.steps = steps;
  if (guidance !== undefined) result.guidance = guidance;
  if (strength !== undefined) result.strength = strength;
  return result;
}

export function registerGenerateCommand(program: Command): void {
  program
    .command("generate [provider] [model] [prompt...]")
    .description(
      "Generate an image, speech or video from any provider (--kind image|speech|video)"
    )
    .addHelpText(
      "after",
      `
Examples:
  nodetool generate fal_ai flux-schnell "a red fox in snow" -o fox.png
  nodetool generate openai gpt-4o-mini-tts "Welcome to NodeTool" --kind speech --voice alloy -o hello.mp3
  nodetool generate fal_ai <video-model-id> "waves at dusk" --kind video --duration 5 -o waves.mp4
  nodetool generate fal_ai --kind video --list-models   models with catalog prices, cheapest first

Speech and video run the generate_speech and generate_video tools of the cli-chat feature
(nodetool packs add cli-chat --yes), the same tools as \`nodetool tools call\`.
`
    )
    .option("--kind <kind>", "What to generate: image, speech or video", "image")
    .option("-o, --output <path>", "Output file or directory")
    .option("--width <n>", "Image width in pixels")
    .option("--height <n>", "Image height in pixels")
    .option("--aspect-ratio <ratio>", "Aspect ratio, e.g. 16:9, 1:1, 9:16")
    .option("--negative-prompt <text>", "What to avoid in the image")
    .option("--seed <n>", "Random seed for reproducible output")
    .option("-n, --num-images <n>", "Number of images to generate", "1")
    .option("--steps <n>", "Inference steps")
    .option("--guidance <n>", "Guidance scale")
    .option("--strength <n>", "Image-to-image strength (with --image)")
    .option("--image <path...>", "Input image(s) — switches to image-to-image")
    .option("--voice <name>", "Voice for --kind speech")
    .option("--speed <n>", "Speech speed for --kind speech (e.g. 0.25-4.0)")
    .option("--instructions <text>", "Delivery direction for --kind speech")
    .option("--duration <seconds>", "Clip length for --kind video")
    .option("--resolution <res>", "Resolution for --kind video, e.g. 720p")
    .option("--list-models", "List the provider's models of --kind with catalog prices, cheapest first, and exit")
    .option("--json", "Print the result as JSON")
    .action(
      async (
        providerArg: string | undefined,
        modelArg: string | undefined,
        promptParts: string[] | undefined,
        opts: GenerateCliOptions
      ) => {
        try {
          await run(providerArg, modelArg, promptParts ?? [], opts);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (opts.json) {
            console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
          } else {
            console.error(`\n❌ ${msg}`);
          }
          process.exit(1);
        }
      }
    );
}

async function run(
  providerArg: string | undefined,
  modelArg: string | undefined,
  promptParts: string[],
  opts: GenerateCliOptions
): Promise<void> {
  if (!providerArg) {
    throw new Error(
      "Provider is required. Usage: nodetool generate <provider> <model> <prompt>"
    );
  }

  const { listRegisteredProviderIds, manifestLoadFailures } = await import("@nodetool-ai/runtime");
  const { createProvider, providerSecretKey } = await import("@nodetool-ai/cli-providers");

  const dbOpened = await initSecretStore(opts);
  try {
    await runWithInitializedStore(
      providerArg,
      modelArg,
      promptParts,
      opts,
      dbOpened,
      listRegisteredProviderIds,
      manifestLoadFailures,
      createProvider,
      providerSecretKey
    );
  } finally {
    if (dbOpened) {
      const { closeLocalDb } = await import("@nodetool-ai/cli-local/local-db");
      await closeLocalDb().catch(() => undefined);
    }
  }
}

async function runWithInitializedStore(
  providerArg: string,
  modelArg: string | undefined,
  promptParts: string[],
  opts: GenerateCliOptions,
  dbOpened: boolean,
  listRegisteredProviderIds: () => string[],
  manifestLoadFailures: () => readonly { packageName: string; exportPath: string; error: string }[],
  createProvider: typeof import("@nodetool-ai/cli-providers").createProvider,
  providerSecretKey: typeof import("@nodetool-ai/cli-providers").providerSecretKey
): Promise<void> {

  const registered = listRegisteredProviderIds();
  const providerId = resolveProviderId(providerArg, registered);
  if (!providerId) {
    throw new Error(
      `Unknown provider "${providerArg}". Image providers include: ` +
        `fal-ai, openai, gemini, replicate, kie. ` +
        `Registered ids: ${registered.join(", ")}`
    );
  }

  let provider;
  try {
    provider = await createProvider(providerId);
  } catch (e) {
    const key = providerSecretKey(providerId);
    const hint = key
      ? ` Set ${key} (env var or \`nodetool secrets store ${key}\`).`
      : "";
    throw new Error(
      `Could not initialize provider "${providerId}": ${e instanceof Error ? e.message : String(e)}.${hint}`
    );
  }

  const kind = parseGenerateKind(opts.kind);
  const models = await provider
    .getAvailableImageModels()
    .catch(() => []);
  const kindModels: ListedModel[] =
    kind === "image"
      ? // `generate` makes an image from a prompt, so list text-to-image models.
        models.filter(
          (m) => !m.supportedTasks?.length || m.supportedTasks.includes("text_to_image")
        )
      : await (kind === "speech"
          ? provider.getAvailableTTSModels()
          : provider.getAvailableVideoModels()
        ).catch(() => []);

  if (opts.listModels) {
    const priced = priceAndSortModels(providerId, kindModels);
    if (opts.json) {
      console.log(JSON.stringify({ provider: providerId, kind, models: priced }, null, 2));
    } else if (priced.length === 0) {
      console.log(emptyModelListMessage(providerId, manifestLoadFailures(), kind));
    } else {
      console.log(
        `\n${kind[0].toUpperCase()}${kind.slice(1)} models for ${providerId} (${priced.length}), cheapest first; "—" means no catalog price:\n`
      );
      for (const m of priced) console.log(formatPricedModel(m));
    }
    return;
  }

  if (kind !== "image") {
    if (!modelArg) {
      throw new Error(
        `Model is required. Run \`nodetool generate ${providerId} --kind ${kind} --list-models\` to see options.`
      );
    }
    const text = promptParts.join(" ").trim();
    if (!text) throw new Error(kind === "speech" ? "Text to speak is required." : "Prompt is required.");
    await runMediaToolCall(mediaToolCall(kind, providerId, modelArg, text, opts));
    return;
  }

  if (!modelArg)
    throw new Error(
      "Model is required. Run with --list-models to see options."
    );
  const prompt = promptParts.join(" ").trim();
  if (!prompt) throw new Error("Prompt is required.");

  const numbers = imageNumberOptions(opts);
  const model = resolveImageModel(models, modelArg, providerId);
  const numImages = numbers.numImages;

  const params: TextToImageParams = {
    model,
    prompt,
    negativePrompt: opts.negativePrompt ?? null,
    aspectRatio: opts.aspectRatio ?? null
  };
  if (numbers.width !== undefined) {
    params.width = numbers.width;
  }
  if (numbers.height !== undefined) {
    params.height = numbers.height;
  }
  if (numbers.seed !== undefined) {
    params.seed = numbers.seed;
  }
  if (numbers.steps !== undefined) {
    params.numInferenceSteps = numbers.steps;
  }
  if (numbers.guidance !== undefined) {
    params.guidanceScale = numbers.guidance;
  }

  if (!opts.json) {
    console.error(
      `\nGenerating ${numImages > 1 ? `${numImages} images` : "image"} with ${providerId} / ${model.id} …`
    );
  }

  // The call runs inside the generation seam (docs/media-generation-tracking-
  // design.md § 8, S6): the row `nodetool costs` and `nodetool generations`
  // read is opened before the call and closed with its outcome, and the
  // images become assets when a database is open. The file on disk is still
  // written either way.
  const { ProcessingContext } = await import("@nodetool-ai/runtime");
  const { attachRunCostLedger } = await import("@nodetool-ai/execution");
  const { LOCAL_USER_ID } = await import("@nodetool-ai/cli-local/local-db");
  const { randomUUID } = await import("node:crypto");
  const context = new ProcessingContext({
    jobId: randomUUID(),
    userId: LOCAL_USER_ID
  });
  context.registerProvider(providerId, provider);
  if (dbOpened) {
    try {
      const { localModelInterfaces } = await import("@nodetool-ai/cli-execution/local-model-interfaces");
      context.setModelInterfaces(await localModelInterfaces());
    } catch {
      // No database: the row cannot be written and the asset cannot be saved;
      // the file on disk is the handle.
    }
  }
  const ledger = attachRunCostLedger(context, {
    userId: LOCAL_USER_ID,
    workflowId: null
  });

  const capability = opts.image?.length ? "image_to_image" : "text_to_image";
  const generation = await context.runGenerationWith(
    {
      provider: providerId,
      capability,
      model: model.id,
      params: {
        prompt,
        negative_prompt: params.negativePrompt,
        aspect_ratio: params.aspectRatio,
        width: params.width,
        height: params.height,
        seed: params.seed,
        num_images: numImages,
        input_images: opts.image ?? []
      },
      origin: { surface: "cli" },
      persist: {}
    },
    async (_provider, signal) => {
      if (opts.image && opts.image.length > 0) {
        const { readFile } = await import("node:fs/promises");
        const inputs = await Promise.all(
          opts.image.map(async (p) => new Uint8Array(await readFile(p)))
        );
        const i2iParams: ImageToImageParams = { ...params, signal };
        if (numbers.strength !== undefined) {
          i2iParams.strength = numbers.strength;
        }
        return numImages > 1
          ? provider.imageToImages(inputs, i2iParams, numImages)
          : [await provider.imageToImage(inputs, i2iParams)];
      }
      return numImages > 1
        ? provider.textToImages({ ...params, signal }, numImages)
        : [await provider.textToImage({ ...params, signal })];
    }
  );
  // The process exits right after printing; let the row land first.
  await ledger.settled();
  const images = generation.output;
  const assetIds = generation.assets
    .map((asset) => asset.asset_id)
    .filter((id): id is string => typeof id === "string");

  const paths = await writeImages(images, model, opts.output);

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          provider: providerId,
          model: model.id,
          prompt,
          generation_id: generation.id,
          asset_ids: assetIds,
          images: paths.map((path, i) => ({ path, bytes: images[i].length }))
        },
        null,
        2
      )
    );
  } else {
    console.log(`\n✅ Wrote ${paths.length} image(s):`);
    for (const p of paths) console.log(`  ${p}`);
  }
}

/** Write image bytes to disk, returning absolute paths. */
async function writeImages(
  images: Uint8Array[],
  model: ImageModel,
  output: string | undefined
): Promise<string[]> {
  const { writeFile, mkdir, stat } = await import("node:fs/promises");
  const path = await import("node:path");

  const slug = normKey(model.id).slice(0, 32) || "image";
  const stamp = `${Date.now()}`;

  // Decide directory + base name from --output.
  let dir = process.cwd();
  let base: string | null = null;
  if (output) {
    const isDir =
      output.endsWith("/") ||
      output.endsWith(path.sep) ||
      (await stat(output)
        .then((s) => s.isDirectory())
        .catch(() => false));
    if (isDir) {
      dir = output;
    } else {
      dir = path.dirname(output);
      base = path.basename(output).replace(/\.[^.]+$/, "");
    }
  }
  await mkdir(dir, { recursive: true });

  const paths: string[] = [];
  for (let i = 0; i < images.length; i++) {
    const ext = pickExtension(images[i]);
    const suffix = images.length > 1 ? `-${i + 1}` : "";
    const name = base
      ? `${base}${suffix}.${ext}`
      : `nodetool-${slug}-${stamp}${suffix}.${ext}`;
    const full = path.resolve(dir, name);
    await writeFile(full, images[i]);
    paths.push(full);
  }
  return paths;
}

/**
 * The --list-models output for an empty list. A provider whose model list
 * comes from a node pack's manifest lists nothing when the pack is absent, so
 * the message names the load failure and the install command.
 */
export function emptyModelListMessage(
  providerId: string,
  failures: readonly { packageName: string; exportPath: string; error: string }[],
  kind = "image"
): string {
  if (failures.length === 0) {
    return `No ${kind} models listed for ${providerId}.`;
  }
  // Catalog pack ids are the npm name without the scope and "-nodes".
  const packIds = [
    ...new Set(
      failures.map((f) => f.packageName.replace(/^@nodetool-ai\//, "").replace(/-nodes$/, ""))
    )
  ];
  const lines = [
    `The ${providerId} model list is not installed. Install it with:`,
    ...packIds.map((id) => `  nodetool packs add ${id} --yes`),
    "",
    "Details:"
  ];
  for (const failure of failures) {
    const firstLine = failure.error.split("\n")[0] ?? "";
    const short = firstLine.length > 160 ? `${firstLine.slice(0, 157)}...` : firstLine;
    lines.push(`  ${failure.packageName}/${failure.exportPath}: ${short}`);
  }
  return lines.join("\n");
}
