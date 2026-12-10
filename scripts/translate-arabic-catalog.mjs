import { spawn } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = path.resolve(import.meta.dirname, "..");
const EN_PATH = path.join(ROOT, "web", "src", "i18n", "locales", "en.json");
const AR_PATH = path.join(ROOT, "web", "src", "i18n", "locales", "ar.json");
const CACHE_DIR = path.join(ROOT, ".cache", "raidan-arabic-i18n");
const CHECKPOINT_PATH = path.join(CACHE_DIR, "checkpoint.json");
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;
const ARABIC_CATEGORIES = new Intl.PluralRules("ar").resolvedOptions().pluralCategories;

function parseArgs(argv) {
  const options = { engine: "agy", maxChars: 12000, maxEntries: 60, dryRun: false, resume: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--engine") options.engine = argv[++i];
    else if (arg === "--max-chars") options.maxChars = Number(argv[++i]);
    else if (arg === "--max-entries") options.maxEntries = Number(argv[++i]);
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--resume") options.resume = true;
    else if (arg === "--help") options.help = true;
    else throw new Error("Unknown argument: " + arg);
  }
  if (!["agy", "gemini"].includes(options.engine)) throw new Error("--engine must be agy or gemini.");
  if (!Number.isInteger(options.maxChars) || options.maxChars < 2000 || options.maxChars > 20000) {
    throw new Error("--max-chars must be between 2000 and 20000.");
  }
  if (!Number.isInteger(options.maxEntries) || options.maxEntries < 5 || options.maxEntries > 100) {
    throw new Error("--max-entries must be between 5 and 100.");
  }
  return options;
}

function printHelp() {
  process.stdout.write(
    "Generate the complete Arabic NodeTool UI catalog using an authenticated CLI subscription.\n\n" +
    "Usage: node scripts/translate-arabic-catalog.mjs [--engine agy|gemini] [--resume] [--dry-run]\n" +
    "The script uses cached CLI login; it does not use Gemini API keys or Flow credits.\n" +
    "A resumable checkpoint is stored under .cache/raidan-arabic-i18n.\n"
  );
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function flattenLeaves(value, prefix = "", output = []) {
  if (typeof value === "string") {
    output.push({ path: prefix, source: value });
    return output;
  }
  if (Array.isArray(value)) {
    value.forEach((child, index) => flattenLeaves(child, prefix ? prefix + "." + index : String(index), output));
    return output;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      flattenLeaves(child, prefix ? prefix + "." + key : key, output);
    }
  }
  return output;
}

function buildTranslationGroups(leaves) {
  const consumed = new Set();
  const groups = [];

  for (const entry of leaves) {
    const match = entry.path.match(PLURAL_SUFFIX);
    if (!match || match[1] !== "other" || consumed.has(entry.path)) continue;

    const base = entry.path.slice(0, -"_other".length);
    const group = new Map();
    for (const candidate of leaves) {
      if (candidate.path.startsWith(base + "_") && PLURAL_SUFFIX.test(candidate.path)) {
        group.set(candidate.path, candidate.source);
        consumed.add(candidate.path);
      }
    }

    for (const category of ARABIC_CATEGORIES) {
      const pluralPath = base + "_" + category;
      if (!group.has(pluralPath)) group.set(pluralPath, entry.source);
    }

    groups.push([...group].map(([key, source]) => ({ path: key, source })));
  }

  for (const entry of leaves) {
    if (!consumed.has(entry.path)) groups.push([entry]);
  }
  return groups;
}

function packGroups(groups, maxChars, maxEntries) {
  const chunks = [];
  let current = [];
  let currentChars = 2;

  for (const group of groups) {
    const groupChars = JSON.stringify(Object.fromEntries(group.map((item) => [item.path, item.source]))).length;
    if (current.length > 0 && (currentChars + groupChars > maxChars || current.length + group.length > maxEntries)) {
      chunks.push(current);
      current = [];
      currentChars = 2;
    }
    current.push(...group);
    currentChars += groupChars;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function buildPrompt(entries) {
  const payload = Object.fromEntries(entries.map((entry) => [entry.path, entry.source]));
  return [
    "You are a senior Arabic software UI localizer.",
    "Translate every English value into clear, concise, contemporary Modern Standard Arabic suitable for a professional creative desktop application.",
    "Return exactly one JSON object. Its keys must be exactly the input keys, and every value must be a string.",
    "Do not add explanations, markdown fences, comments, or extra keys.",
    "Preserve every interpolation placeholder exactly, including {{name}}, {{count}}, {0}, %s, and similar tokens.",
    "Preserve HTML tags, Markdown structure, URLs, file paths, keyboard shortcuts, code, command names, model identifiers, product names, and technical identifiers. Translate only user-facing natural language.",
    "Use natural Arabic UI wording. Keep labels concise. Do not transliterate technical names that should remain in English.",
    "For keys ending in _zero, _one, _two, _few, _many, or _other, use the Arabic plural form corresponding to that exact category. The suffix is metadata and must not be included in the translation.",
    "Input JSON:",
    JSON.stringify(payload)
  ].join("\n\n");
}

function buildSchema(entries) {
  const properties = {};
  for (const entry of entries) properties[entry.path] = { type: "string" };
  return {
    type: "object",
    properties,
    required: entries.map((entry) => entry.path),
    additionalProperties: false
  };
}

function runProcess(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: CACHE_DIR,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(command + " exited with code " + code + ".\n" + stderr.slice(-5000)));
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

async function invokeCli(engine, prompt, schemaPath) {
  if (process.platform === "win32") {
    const ps = engine === "agy"
      ? "& agy -p "$env:RAIDAN_TRANSLATE_PROMPT" --output-format json --json-schema "$env:RAIDAN_TRANSLATE_SCHEMA"; exit $LASTEXITCODE"
      : "& gemini -p "$env:RAIDAN_TRANSLATE_PROMPT" --output-format json; exit $LASTEXITCODE";
    const env = {
      ...process.env,
      RAIDAN_TRANSLATE_PROMPT: prompt,
      RAIDAN_TRANSLATE_SCHEMA: schemaPath
    };
    return runProcess("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", ps], env);
  }

  const args = engine === "agy"
    ? ["-p", prompt, "--output-format", "json", "--json-schema", schemaPath]
    : ["-p", prompt, "--output-format", "json"];
  return runProcess(engine, args, process.env);
}

function parseJsonText(value) {
  const fence = String.fromCharCode(96).repeat(3);
  const raw = String(value).trim();
  const withoutOpeningFence = raw.startsWith(fence) ? raw.slice(fence.length).replace(/^json\s*/i, "") : raw;
  const text = withoutOpeningFence.endsWith(fence)
    ? withoutOpeningFence.slice(0, -fence.length).trim()
    : withoutOpeningFence;
  try {
    return JSON.parse(text);
  } catch {
    const first = text.indexOf("{");
    const last = text.lastIndexOf("}");
    if (first >= 0 && last > first) return JSON.parse(text.slice(first, last + 1));
    throw new Error("The CLI response did not contain valid JSON.");
  }
}

function parseCliResult(stdout, engine) {
  const outer = parseJsonText(stdout);
  if (outer.status && outer.status !== "SUCCESS") {
    throw new Error(engine + " reported " + outer.status + ": " + (outer.error || outer.response || "No details."));
  }
  if (isRecord(outer.structured_output)) return outer.structured_output;
  if (isRecord(outer.translations)) return outer.translations;
  if (typeof outer.response === "string") return parseJsonText(outer.response);
  if (isRecord(outer.response)) return outer.response;
  if (isRecord(outer)) return outer;
  throw new Error("Could not extract a translation object from the CLI response.");
}

function placeholders(value) {
  return [...String(value).matchAll(/{{\s*-?\s*[^}]+}}|\{\d+\}|%[sdif]/g)]
    .map((match) => match[0])
    .sort();
}

function validateTranslation(entries, translated) {
  if (!isRecord(translated)) throw new Error("The model did not return a JSON object.");
  const expected = new Set(entries.map((entry) => entry.path));
  const received = Object.keys(translated);
  const missing = [...expected].filter((key) => !Object.prototype.hasOwnProperty.call(translated, key));
  const extra = received.filter((key) => !expected.has(key));
  if (missing.length || extra.length) {
    throw new Error("Translation keys mismatch. Missing: " + missing.slice(0, 8).join(", ") + ". Extra: " + extra.slice(0, 8).join(", "));
  }
  for (const entry of entries) {
    const value = translated[entry.path];
    if (typeof value !== "string" || value.length === 0) {
      throw new Error("Missing or empty Arabic translation for " + entry.path);
    }
    if (JSON.stringify(placeholders(value)) !== JSON.stringify(placeholders(entry.source))) {
      throw new Error("Interpolation placeholders changed in " + entry.path);
    }
  }
  return translated;
}

async function writeJsonAtomic(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = filePath + ".tmp";
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", "utf8");
  await rename(temporary, filePath);
}

async function translateChunk(entries, engine, chunkNumber) {
  const prompt = buildPrompt(entries);
  const schemaPath = path.join(CACHE_DIR, "schema-" + String(chunkNumber).padStart(4, "0") + ".json");
  await writeJsonAtomic(schemaPath, buildSchema(entries));

  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const result = await invokeCli(engine, prompt, schemaPath);
      const parsed = parseCliResult(result.stdout, engine);
      return validateTranslation(entries, parsed);
    } catch (error) {
      lastError = error;
      if (attempt === 1) process.stderr.write("Chunk " + chunkNumber + " failed validation; retrying once.\n");
    }
  }
  throw lastError;
}

function setPath(target, dottedPath, value) {
  const parts = dottedPath.split(".");
  let cursor = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const key = parts[index];
    const nextKey = parts[index + 1];
    if (cursor[key] === undefined) cursor[key] = /^\d+$/.test(nextKey) ? [] : {};
    cursor = cursor[key];
  }
  cursor[parts[parts.length - 1]] = value;
}

async function patchFile(relativePath, replacements) {
  const filePath = path.join(ROOT, relativePath);
  let content = await readFile(filePath, "utf8");
  let changed = false;
  for (const [before, after] of replacements) {
    if (content.includes(after)) continue;
    if (!content.includes(before)) {
      throw new Error("Could not safely patch " + relativePath + "; expected text was not found.");
    }
    content = content.replace(before, after);
    changed = true;
  }
  if (changed) {
    const backupPath = path.join(CACHE_DIR, "source-backups", relativePath.replaceAll("/", "__"));
    await mkdir(path.dirname(backupPath), { recursive: true });
    await writeFile(backupPath, await readFile(filePath));
    const temporary = filePath + ".tmp";
    await writeFile(temporary, content, "utf8");
    await rename(temporary, filePath);
  }
}

async function activateArabicLocale() {
  await patchFile("web/src/i18n/locales.ts", [
    ['  "hi"\n]);', '  "hi",\n  "ar"\n]);'],
    ['  { value: "hi", label: "हिन्दी" }\n] as const;', '  { value: "hi", label: "हिन्दी" },\n  { value: "ar", label: "العربية" }\n] as const;']
  ]);

  await patchFile("web/src/i18n/i18n.ts", [
    ['import hi from "./locales/hi.json";', 'import hi from "./locales/hi.json";\nimport ar from "./locales/ar.json";'],
    ['      hi: { translation: hi }\n', '      hi: { translation: hi },\n      ar: { translation: ar }\n']
  ]);

  await patchFile("web/src/i18n/__tests__/catalogs.test.ts", [
    ['import hi from "../locales/hi.json";', 'import hi from "../locales/hi.json";\nimport ar from "../locales/ar.json";'],
    ['  ["hi", hi]\n])', '  ["hi", hi],\n  ["ar", ar]\n])']
  ]);

  await patchFile("web/src/i18n/__tests__/i18n.test.ts", [
    ['    expect(createAppI18n("zh-CN").t("common.save")).toBe("保存");', '    expect(createAppI18n("zh-CN").t("common.save")).toBe("保存");\n    expect(createAppI18n("ar").t("common.save")).toBe("حفظ");'],
    ['    ["hi", "सहेजें"]\n', '    ["hi", "सहेजें"],\n    ["ar", "حفظ"]\n']
  ]);

  await patchFile("web/src/contexts/TranslationProvider.tsx", [
    ['    const previousLanguage = document.documentElement.lang;\n    document.documentElement.lang = locale;', '    const previousLanguage = document.documentElement.lang;\n    const previousDirection = document.documentElement.dir;\n    document.documentElement.lang = locale;\n    document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";'],
    ['      document.documentElement.lang = previousLanguage;\n', '      document.documentElement.lang = previousLanguage;\n      document.documentElement.dir = previousDirection;\n']
  ]);

  await patchFile("web/src/components/themes/ThemeNodetool.tsx", [
    ['  contrast: ThemeContrast = DEFAULT_THEME_CONTRAST\n) => {', '  contrast: ThemeContrast = DEFAULT_THEME_CONTRAST,\n  direction: "ltr" | "rtl" = "ltr"\n) => {'],
    ['    ...nodetoolThemeOptions,\n', '    ...nodetoolThemeOptions,\n    direction,\n    ...(direction === "rtl" && { fontFamily1: "\'Segoe UI\', Tahoma, Arial, sans-serif" }),\n']
  ]);

  const tick = String.fromCharCode(96);
  const dollar = String.fromCharCode(36);
  const oldThemeKey = '  [' + tick + 'default:' + dollar + '{DEFAULT_THEME_CONTRAST}' + tick + ', ThemeNodetool]';
  const newThemeKey = '  ["default:" + DEFAULT_THEME_CONTRAST + ":ltr", ThemeNodetool]';
  const oldCacheKey = '  contrast: ThemeContrast = DEFAULT_THEME_CONTRAST\n): ReturnType<typeof createNodetoolTheme> => {\n  const key = ' + tick + dollar + '{textSize}:' + dollar + '{contrast}' + tick + ';';
  const newCacheKey = '  contrast: ThemeContrast = DEFAULT_THEME_CONTRAST,\n  direction: "ltr" | "rtl" = "ltr"\n): ReturnType<typeof createNodetoolTheme> => {\n  const key = [textSize, contrast, direction].join(":");';

  await patchFile("web/src/components/themes/AppThemeRoot.tsx", [
    ['import { useSettingsStore } from "../../stores/SettingsStore";', 'import { useSettingsStore } from "../../stores/SettingsStore";\nimport { resolveLocale } from "../../i18n/locales";'],
    [oldThemeKey, newThemeKey],
    [oldCacheKey, newCacheKey],
    ['    theme = createNodetoolTheme(textSize, contrast);', '    theme = createNodetoolTheme(textSize, contrast, direction);'],
    ['  const contrast = useSettingsStore((state) => state.settings.themeContrast);\n  const theme = useMemo(\n    () => nodetoolThemeFor(textSize, contrast),\n    [textSize, contrast]\n  );', '  const contrast = useSettingsStore((state) => state.settings.themeContrast);\n  const locale = useSettingsStore((state) => resolveLocale(state.settings.locale));\n  const direction = locale === "ar" ? "rtl" : "ltr";\n  const theme = useMemo(\n    () => nodetoolThemeFor(textSize, contrast, direction),\n    [textSize, contrast, direction]\n  );']
  ]);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return printHelp();

  const english = JSON.parse(await readFile(EN_PATH, "utf8"));
  const leaves = flattenLeaves(english);
  const groups = buildTranslationGroups(leaves);
  const chunks = packGroups(groups, options.maxChars, options.maxEntries);

  process.stdout.write(
    "English strings: " + leaves.length +
    "\nArabic plural categories: " + ARABIC_CATEGORIES.join(", ") +
    "\nTranslation groups: " + groups.length +
    "\nPlanned CLI calls: " + chunks.length +
    "\nEngine: " + options.engine + "\n"
  );

  if (options.dryRun) return;

  await mkdir(CACHE_DIR, { recursive: true });
  let checkpoint = { translations: {} };
  if (options.resume) {
    try {
      checkpoint = JSON.parse(await readFile(CHECKPOINT_PATH, "utf8"));
      if (!isRecord(checkpoint.translations)) checkpoint = { translations: {} };
    } catch {
      checkpoint = { translations: {} };
    }
  }

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    const pending = chunk.filter((entry) => !Object.prototype.hasOwnProperty.call(checkpoint.translations, entry.path));
    if (pending.length === 0) continue;

    process.stdout.write("Translating batch " + (index + 1) + "/" + chunks.length + " (" + pending.length + " strings)...\n");
    const translated = await translateChunk(pending, options.engine, index + 1);
    Object.assign(checkpoint.translations, translated);
    checkpoint.engine = options.engine;
    checkpoint.updatedAt = new Date().toISOString();
    await writeJsonAtomic(CHECKPOINT_PATH, checkpoint);
  }

  const expectedPaths = new Set(groups.flat().map((entry) => entry.path));
  const missing = [...expectedPaths].filter((key) => !Object.prototype.hasOwnProperty.call(checkpoint.translations, key));
  if (missing.length) throw new Error("Translation is incomplete. Missing " + missing.length + " entries. Rerun with --resume.");

  const arabic = JSON.parse(JSON.stringify(english));
  for (const [key, value] of Object.entries(checkpoint.translations)) setPath(arabic, key, value);
  await writeJsonAtomic(AR_PATH, arabic);

  await activateArabicLocale();

  process.stdout.write("Arabic catalog written to " + AR_PATH + "\n");
  process.stdout.write("Locale registration, plural tests, document direction, and MUI theme direction updated.\n");
  process.stdout.write("Run: npm test --workspace=web -- --runInBand src/i18n/__tests__\n");
}

main().catch((error) => {
  process.stderr.write(String(error && error.stack ? error.stack : error) + "\n");
  process.exitCode = 1;
});
