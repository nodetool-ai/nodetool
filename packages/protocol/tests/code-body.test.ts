import { describe, expect, it } from "vitest";
import { wrapImplicitReturn } from "../src/code-body.js";

function evalBody(body: string): unknown {
  return new Function(body)();
}

describe("wrapImplicitReturn", () => {
  it("strips trailing semicolons before wrapping", () => {
    const wrapped = wrapImplicitReturn("const x = 1;\nx + 2;");
    expect(wrapped).toBe("const x = 1;\nreturn (x + 2)");
    expect(evalBody(wrapped)).toBe(3);

    const objWrapped = wrapImplicitReturn("{ a: 1 };");
    expect(objWrapped).toBe("return ({ a: 1 })");
    expect(evalBody(objWrapped)).toEqual({ a: 1 });

    const multiSemi = wrapImplicitReturn("42 ; ; ");
    expect(multiSemi).toBe("return (42)");
    expect(evalBody(multiSemi)).toBe(42);
  });

  it("strips trailing line comments before wrapping", () => {
    const wrapped = wrapImplicitReturn("const x = 1;\nx + 2 // result");
    expect(wrapped).toBe("const x = 1;\nreturn (x + 2)");
    expect(evalBody(wrapped)).toBe(3);

    const semiAndComment = wrapImplicitReturn("const x = 1;\nx + 2; // result");
    expect(semiAndComment).toBe("const x = 1;\nreturn (x + 2)");
    expect(evalBody(semiAndComment)).toBe(3);
  });

  it("preserves // inside strings, template literals, block comments, and regex literals", () => {
    const doubleQuoted = wrapImplicitReturn('"https://example.com"; // url');
    expect(doubleQuoted).toBe('return ("https://example.com")');
    expect(evalBody(doubleQuoted)).toBe("https://example.com");

    const singleQuoted = wrapImplicitReturn("'a\\' // b'; // comment");
    expect(singleQuoted).toBe("return ('a\\' // b')");
    expect(evalBody(singleQuoted)).toBe("a' // b");

    const template = wrapImplicitReturn(
      "const host = 'example.com';\n`https://${host}/a // b`; // url"
    );
    expect(template).toBe(
      "const host = 'example.com';\nreturn (`https://${host}/a // b`)"
    );
    expect(evalBody(template)).toBe("https://example.com/a // b");

    const blockComment = wrapImplicitReturn(
      "1 /* // not a line comment */ + 2 // real comment"
    );
    expect(blockComment).toBe("return (1 /* // not a line comment */ + 2)");
    expect(evalBody(blockComment)).toBe(3);

    const regex = wrapImplicitReturn(
      'const url = "https://example.com";\nurl.replace(/^https?:\\/\\//, ""); // strip scheme'
    );
    expect(regex).toBe(
      'const url = "https://example.com";\nreturn (url.replace(/^https?:\\/\\//, ""))'
    );
    expect(evalBody(regex)).toBe("example.com");
  });

  it("does not split multiline chained method calls", () => {
    const code = [
      "const items = [1, 2, 3];",
      "items",
      "  .filter((x) => x > 1)",
      "  .map((x) => x * 2)"
    ].join("\n");
    const wrapped = wrapImplicitReturn(code);
    expect(wrapped).toBe(code);
    expect(() => new Function(wrapped)).not.toThrow();
  });

  it("still wraps leading-dot numeric literals", () => {
    const wrapped = wrapImplicitReturn(".5;");
    expect(wrapped).toBe("return (.5)");
    expect(evalBody(wrapped)).toBe(0.5);

    const exprWrapped = wrapImplicitReturn(".25 + .75 // one");
    expect(exprWrapped).toBe("return (.25 + .75)");
    expect(evalBody(exprWrapped)).toBe(1);
  });
});
