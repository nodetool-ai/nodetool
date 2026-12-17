import { isRecord } from "./predicates.js";

/**
 * Collect every leaf/branch path the parse output dropped from the input.
 *
 * A document save and the timeline debug report both use it, so a field a
 * stripping schema loses on autosave is named at the moment it is lost, in
 * the words the next debug run would use.
 */
export function collectStrippedPaths(
  input: unknown,
  output: unknown,
  path: string,
  found: Set<string>
): void {
  if (Array.isArray(input)) {
    if (!Array.isArray(output)) return;
    input.forEach((item, index) => {
      collectStrippedPaths(item, output[index], `${path}[*]`, found);
    });
    return;
  }
  if (!isRecord(input)) return;
  if (!isRecord(output)) return;
  for (const [key, value] of Object.entries(input)) {
    // An explicit `undefined` carries nothing, so its absence loses nothing.
    if (value === undefined) continue;
    const childPath = path ? `${path}.${key}` : key;
    if (!(key in output) || output[key] === undefined) {
      found.add(childPath);
      continue;
    }
    collectStrippedPaths(value, output[key], childPath, found);
  }
}
