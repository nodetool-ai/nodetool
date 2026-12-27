import { describe, expect, it } from "vitest";
import { asRows } from "@nodetool-ai/data-nodes";

describe("asRows column-matrix conversion", () => {
  it("preserves column indices when empty headers are skipped", () => {
    const rows = asRows({
      columns: [
        { name: "", data_type: "string" },
        { name: "product", data_type: "string" },
        { name: "", data_type: "int" },
        { name: "revenue", data_type: "float" }
      ],
      data: [
        ["ignored-0", "Widget", 999, 120],
        ["ignored-1", "Gadget", 888, 250]
      ]
    });

    expect(rows).toEqual([
      { product: "Widget", revenue: 120 },
      { product: "Gadget", revenue: 250 }
    ]);
  });

  it("returns empty rows when all headers are empty", () => {
    const rows = asRows({
      columns: [{ name: "" }, ""],
      data: [["a", "b"]]
    });

    expect(rows).toEqual([]);
  });

  it("defines __proto__ as an own property without mutating prototypes", () => {
    const rows = asRows({
      columns: [
        { name: "__proto__", data_type: "object" },
        { name: "name", data_type: "string" }
      ],
      data: [
        [{ polluted: true }, "alpha"],
        ["primitive", "beta"]
      ]
    });

    expect(rows).toHaveLength(2);
    expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype);
    expect("polluted" in rows[0]).toBe(false);
    expect(Object.hasOwn(rows[0], "__proto__")).toBe(true);
    expect(rows[0]["__proto__"]).toEqual({ polluted: true });
    expect(rows[0].name).toBe("alpha");

    expect(Object.getPrototypeOf(rows[1])).toBe(Object.prototype);
    expect(Object.hasOwn(rows[1], "__proto__")).toBe(true);
    expect(rows[1]["__proto__"]).toBe("primitive");
    expect(rows[1].name).toBe("beta");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
