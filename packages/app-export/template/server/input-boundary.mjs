import { lstat, readlink, realpath } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PATH_PROPERTIES = new Set(["path", "file_path", "folder_path", "folder", "directory", "input_path", "output_path"]);
const MEDIA_TYPES = new Set(["image", "audio", "video", "document", "folder", "model3d", "model_3d"]);
const WRITERS = new Set(["nodetool.text.SaveText", "nodetool.document.SaveDocument", "nodetool.image.SaveImage", "nodetool.audio.SaveAudio", "nodetool.video.SaveVideo", "nodetool.model3d.SaveModel3D"]);
const FALLBACK_FILENAMES = {
  "nodetool.document.SaveDocument": "document.txt",
  "nodetool.audio.SaveAudio": "audio.wav",
  "nodetool.video.SaveVideo": "video.mp4",
  "nodetool.image.SaveImage": "image_%Y-%m-%d_%H-%M-%S",
  "nodetool.model3d.SaveModel3D": "model_%Y-%m-%d_%H-%M-%S"
};

function datedName(name) {
  const now = new Date();
  const fields = { Y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate(), H: now.getHours(), M: now.getMinutes(), S: now.getSeconds() };
  return name.replace(/%([YmdHMS])/g, (_, field) => String(fields[field]).padStart(field === "Y" ? 4 : 2, "0"));
}

export async function existingPath(path) {
  const seen = new Set();
  async function walk(target) {
    const normalized = resolve(target);
    try {
      return await realpath(normalized);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      try {
        if ((await lstat(normalized)).isSymbolicLink()) {
          if (seen.has(normalized)) throw error;
          seen.add(normalized);
          return walk(resolve(dirname(normalized), await readlink(normalized)));
        }
      } catch (missing) {
        if (missing.code !== "ENOENT") throw missing;
      }
      const parent = dirname(normalized);
      if (parent === normalized) throw error;
      return resolve(await walk(parent), basename(normalized));
    }
  }
  return walk(path);
}

export function createNodeInputBoundary(roots) {
  const base = resolve(roots[0]);
  async function localPathString(value) {
    if (value === null || value === undefined || value === "") return base;
    if (typeof value !== "string") throw new Error("Invalid node input path");
    if (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(value) && !/^file:/i.test(value)) {
      throw new Error("Node input path leaves this application's storage");
    }
    const path = /^file:/i.test(value) ? fileURLToPath(value) : isAbsolute(value) ? value : resolve(base, value);
    const actual = await existingPath(path);
    const allowed = await Promise.all(roots.map(existingPath));
    if (!allowed.some((root) => actual === root || actual.startsWith(root + sep))) {
      throw new Error("Node input path leaves this application's storage");
    }
    return actual;
  }
  async function localPath(value) {
    if (value === null || value === undefined || value === "") return base;
    if (typeof value !== "string") {
      if (typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid node input path");
      const result = { ...value };
      let resolvedPath;
      if (Object.hasOwn(result, "path")) {
        resolvedPath = await localPathString(result.path);
        result.path = resolvedPath;
      }
      if (result.uri !== undefined && result.uri !== null && result.uri !== "") {
        result.uri = pathToFileURL(await localPathString(result.uri)).href;
      } else {
        result.uri = pathToFileURL(resolvedPath ?? base).href;
      }
      return result;
    }
    return localPathString(value);
  }
  async function media(value) {
    if (Array.isArray(value)) return Promise.all(value.map(media));
    if (value === null || typeof value !== "object" || value instanceof Uint8Array) return value;
    const entries = await Promise.all(Object.entries(value).map(async ([key, entry]) => [key,
      key === "uri" && typeof entry === "string" && !/^(https?:|data:|asset:|package:|memory:)/i.test(entry)
        ? entry === "" ? "" : pathToFileURL(await localPath(entry)).href
        : await media(entry)
    ]));
    return Object.fromEntries(entries);
  }
  return async (inputs, metadata) => {
    const writer = WRITERS.has(metadata?.node_type);
    const defaults = Object.fromEntries((metadata?.properties ?? []).filter((property) => property.default !== undefined && (PATH_PROPERTIES.has(property.name) || MEDIA_TYPES.has(property.type?.type) || writer && ["filename", "save_to_workspace"].includes(property.name))).map((property) => [property.name, property.default]));
    const result = await media({ ...defaults, ...inputs });
    async function typed(value, type) {
      if (type?.type === "list" && Array.isArray(value)) return Promise.all(value.map((item) => typed(item, type.type_args?.[0])));
      if (type?.type === "folder") return localPath(value);
      if (MEDIA_TYPES.has(type?.type) && typeof value === "string" && !/^(https?:|data:|asset:|package:|memory:)/i.test(value)) return value === "" ? "" : pathToFileURL(await localPath(value)).href;
      return value;
    }
    for (const property of metadata?.properties ?? []) {
      if (!Object.hasOwn(result, property.name)) continue;
      if (writer && property.name === "folder" && result.save_to_workspace === true) {
        result.folder = base;
        continue;
      }
      if (PATH_PROPERTIES.has(property.name) || ["file_path", "folder_path"].includes(property.json_schema_extra?.type)) {
        result[property.name] = await localPath(result[property.name]);
      } else result[property.name] = await typed(result[property.name], property.type);
    }
    if (writer) {
      const writableRoot = await existingPath(base);
      const assertWritable = async (target) => {
        const resolved = await localPathString(target);
        if (resolved !== writableRoot && !resolved.startsWith(writableRoot + sep)) {
          throw new Error("Node output path leaves this application's storage");
        }
        return resolved;
      };
      if (result.save_to_workspace === true) {
        result.folder = base;
      }
      const rawFolders =
        result.save_to_workspace === true
          ? [base]
          : typeof result.folder === "string"
            ? [result.folder]
            : result.folder && typeof result.folder === "object" && !Array.isArray(result.folder)
              ? [result.folder.path, result.folder.uri].filter((entry) => entry !== undefined && entry !== null && entry !== "")
              : [base];
      const destinations = await Promise.all((rawFolders.length > 0 ? rawFolders : [base]).map(assertWritable));
      const rawName = (result.filename == null ? "" : String(result.filename)).trim() || FALLBACK_FILENAMES[metadata.node_type] || "";
      const name = datedName(rawName);
      if (name.trim() !== "") {
        const names = [...new Set([rawName, name])];
        if (!extname(name) && metadata.node_type === "nodetool.image.SaveImage") names.push(...["png", "jpg", "webp", "gif", "bmp"].map((extension) => `${name}.${extension}`));
        if (!extname(name) && metadata.node_type === "nodetool.model3d.SaveModel3D") names.push(`${name}.${String(result.model?.format || extname(result.model?.uri ?? "").slice(1) || "glb").toLowerCase()}`);
        for (const destination of destinations) {
          for (const filename of names) {
            await assertWritable(resolve(destination, filename));
          }
        }
      }
      if (metadata.node_type === "nodetool.document.SaveDocument" && result.path) {
        result.path = await localPath(result.path);
        if (typeof result.path !== "string") throw new Error("Node output path leaves this application's storage");
        result.path = await assertWritable(result.path);
      }
    }
    return result;
  };
}

export function guardExecutor(executor, metadata, boundary, properties = {}) {
  return new Proxy(executor, {
    get(target, key) {
      const method = Reflect.get(target, key);
      if (key === "initialize") return async () => {
        const guarded = await boundary(properties, metadata);
        target.applyProperties?.(guarded);
        await method?.call(target);
      };
      if (typeof method !== "function") return method;
      if (key === "process") return async (inputs, ...args) => method.call(target, await boundary(inputs, metadata), ...args);
      if (key === "genProcess") return async function* (inputs, ...args) {
        yield* method.call(target, await boundary(inputs, metadata), ...args);
      };
      return method.bind(target);
    }
  });
}
