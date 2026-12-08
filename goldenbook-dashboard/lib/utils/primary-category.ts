// ─── The place's primary category pair, as the editor starts with it ─────────
//
// The place detail lists categories and subcategories as two flat lists (the
// API puts the primary first). A place can also have secondary categories,
// for example ARRIBAS SINTRA HOTEL: alojamento (primary) and gastronomy/bares.
// Taking categories[0] and subcategories[0] independently could pair
// "alojamento" with "bares", a subcategory of another category, and the API
// refused every save of that place. The subcategory is now taken only from
// the ones that belong to the chosen category.

interface CategoryOption {
  slug: string;
  subcategories: { slug: string }[];
}

export function initialCategoryPair(
  placeCategories: readonly { slug: string }[],
  placeSubcategories: readonly { slug: string }[],
  options: readonly CategoryOption[],
): { categorySlug: string; subcategorySlug: string } {
  const categorySlug = placeCategories[0]?.slug ?? "";
  const allowed = options.find((c) => c.slug === categorySlug)?.subcategories ?? [];
  const sub = placeSubcategories.find((s) => allowed.some((a) => a.slug === s.slug));
  return { categorySlug, subcategorySlug: sub?.slug ?? "" };
}
