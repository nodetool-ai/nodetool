import { balancedCardRowSx } from "../StartCreationTypes";

type Tier = {
  gridTemplateColumns: string;
  "& > :nth-child(n)": { gridColumn: string };
  [lastRow: string]: unknown;
};

const tiersOf = (sx: Record<string, unknown>): Record<string, Tier> =>
  Object.fromEntries(
    Object.entries(sx).filter(([key]) => key.startsWith("@container"))
  ) as Record<string, Tier>;

describe("balancedCardRowSx", () => {
  it("lays five cards out as one row, then 3 + 2, then 2 + 2 + 1 at full width", () => {
    const tiers = tiersOf(balancedCardRowSx(5, 200, 12));
    expect(Object.keys(tiers)).toEqual([
      "@container (min-width: 412px)",
      "@container (min-width: 624px)",
      "@container (min-width: 1048px)"
    ]);
    expect(tiers["@container (min-width: 412px)"]).toEqual({
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
      "& > :nth-child(n)": { gridColumn: "span 1" },
      "& > :nth-last-child(-n + 1)": { gridColumn: "span 2" }
    });
    expect(tiers["@container (min-width: 624px)"]).toEqual({
      gridTemplateColumns: "repeat(6, minmax(0, 1fr))",
      "& > :nth-child(n)": { gridColumn: "span 2" },
      "& > :nth-last-child(-n + 2)": { gridColumn: "span 3" }
    });
    expect(tiers["@container (min-width: 1048px)"]).toEqual({
      gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
      "& > :nth-child(n)": { gridColumn: "span 1" },
      "& > :nth-last-child(-n + 5)": { gridColumn: "span 1" }
    });
  });

  it("takes four cards from one row straight to two rows of two", () => {
    const tiers = tiersOf(balancedCardRowSx(4, 200, 12));
    expect(Object.values(tiers).map((tier) => tier.gridTemplateColumns)).toEqual([
      "repeat(2, minmax(0, 1fr))",
      "repeat(4, minmax(0, 1fr))"
    ]);
  });

  it("keeps a single card in one column", () => {
    expect(tiersOf(balancedCardRowSx(1, 200, 12))).toEqual({});
  });
});
