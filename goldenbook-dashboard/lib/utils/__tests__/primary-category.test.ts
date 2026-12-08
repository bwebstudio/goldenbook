import { describe, it, expect } from "vitest";
import { initialCategoryPair } from "../primary-category";
import { openAllDay } from "../opening-hours";

const OPTIONS = [
  { slug: "alojamento", subcategories: [{ slug: "hoteis" }] },
  { slug: "gastronomy", subcategories: [{ slug: "bares" }, { slug: "restaurantes" }] },
];

describe("initialCategoryPair", () => {
  it("never pairs the primary category with another category's subcategory (ARRIBAS)", () => {
    // Primary alojamento with no subcategory, secondary gastronomy/bares.
    const pair = initialCategoryPair([{ slug: "alojamento" }, { slug: "gastronomy" }], [{ slug: "bares" }], OPTIONS);
    expect(pair).toEqual({ categorySlug: "alojamento", subcategorySlug: "" });
  });

  it("keeps the subcategory that belongs to the primary category", () => {
    const pair = initialCategoryPair(
      [{ slug: "gastronomy" }, { slug: "alojamento" }],
      [{ slug: "hoteis" }, { slug: "restaurantes" }],
      OPTIONS,
    );
    expect(pair).toEqual({ categorySlug: "gastronomy", subcategorySlug: "restaurantes" });
  });

  it("returns empty slugs for a place without categories", () => {
    expect(initialCategoryPair([], [], OPTIONS)).toEqual({ categorySlug: "", subcategorySlug: "" });
  });
});

describe("openAllDay", () => {
  it("opens every day from 00:00 to 23:59", () => {
    const week = openAllDay();
    expect(week).toHaveLength(7);
    for (const d of week) {
      expect(d.closed).toBe(false);
      expect(d.intervals).toEqual([{ opens: "00:00", closes: "23:59" }]);
    }
  });
});
