/**
 * TypeMetadata — T-META-1.
 *
 * Parses and represents NodeTool type strings like "list[int]", "union[str, int]",
 * "ImageRef", "any". Supports type compatibility checking.
 */

const NUMERIC_TYPES = new Set(["int", "float", "number"]);
const COMPATIBLE_TYPE_PAIRS: ReadonlySet<string> = new Set([
  "enum|str",
  "chunk|cv"
]);

/**
 * Check compatibility between two distinct, non-parameterized type names.
 * This is the shared policy for static validation and kernel execution.
 */
export function areTypeNamesCompatible(a: string, b: string): boolean {
  if (a === b) return true;
  if (NUMERIC_TYPES.has(a) && NUMERIC_TYPES.has(b)) return true;
  const pair = a < b ? `${a}|${b}` : `${b}|${a}`;
  return COMPATIBLE_TYPE_PAIRS.has(pair);
}

export class TypeMetadata {
  /** The base type name (e.g. "list", "union", "int", "ImageRef"). */
  readonly type: string;
  /** Inner type arguments for parameterized types (e.g. ["int"] for list[int]). */
  readonly args: TypeMetadata[];

  private constructor(type: string, args: TypeMetadata[] = []) {
    this.type = type;
    this.args = args;
  }

  /**
   * Parse a type string into a TypeMetadata instance.
   *
   * Examples: "int", "list[int]", "union[str, int]", "ImageRef", "any"
   */
  static fromString(typeStr: string): TypeMetadata {
    const s = typeStr.trim();
    if (!s) return new TypeMetadata("any");

    const bracketIdx = s.indexOf("[");
    if (bracketIdx === -1) {
      return new TypeMetadata(s);
    }

    if (!s.endsWith("]")) {
      return new TypeMetadata(s);
    }

    const baseName = s.slice(0, bracketIdx);
    const inner = s.slice(bracketIdx + 1, -1).trim();

    const args = splitTypeArgs(inner).map((arg) =>
      TypeMetadata.fromString(arg)
    );
    return new TypeMetadata(baseName, args);
  }

  /** Returns true if this is a list type (e.g. "list[int]"). */
  isListType(): boolean {
    return this.type === "list";
  }

  /** Returns true if this is a union type (e.g. "union[str, int]"). */
  isUnionType(): boolean {
    return this.type === "union";
  }

  /** Returns true if this is the "any" type. */
  isAny(): boolean {
    return this.type === "any";
  }

  /**
   * Check if this type is compatible with another type.
   *
   * Compatible means:
   * - Same type (including args)
   * - Either is "any"
   * - Numeric widening (int -> float, int -> number, float -> number)
   * - Union contains the other type
   * - List element types are compatible
   */
  isCompatibleWith(other: TypeMetadata): boolean {
    if (this.isAny() || other.isAny()) return true;

    if (this.isUnionType() && this.args.length > 0) {
      return this.args.some((arg) => arg.isCompatibleWith(other));
    }
    if (other.isUnionType() && other.args.length > 0) {
      return other.args.some((arg) => arg.isCompatibleWith(this));
    }

    if (this.type === other.type) {
      if (this.args.length === 0 && other.args.length === 0) return true;
      if (this.args.length !== other.args.length) return true; // loose match for different arities
      return this.args.every((arg, i) => arg.isCompatibleWith(other.args[i]));
    }

    if (areTypeNamesCompatible(this.type, other.type)) {
      return true;
    }

    return false;
  }

  /** String representation. */
  toString(): string {
    if (this.args.length === 0) return this.type;
    return `${this.type}[${this.args.map((a) => a.toString()).join(", ")}]`;
  }
}

/**
 * Split comma-separated type arguments, respecting nested brackets.
 */
function splitTypeArgs(inner: string): string[] {
  if (!inner) return [];

  const args: string[] = [];
  let depth = 0;
  let current = "";

  for (const ch of inner) {
    if (ch === "[") {
      depth++;
      current += ch;
    } else if (ch === "]") {
      depth--;
      current += ch;
    } else if (ch === "," && depth === 0) {
      args.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }

  const last = current.trim();
  if (last) args.push(last);
  return args;
}
