// ─── Primary category: set it without breaking the place's other categories ──
//
// place_categories holds one primary row and any number of secondary rows,
// with a unique index on (place_id, category_id, COALESCE(subcategory_id, 0)).
//
// The save used to "replace" the primary with DELETE primary + INSERT new.
// When the new primary pair was already one of the place's SECONDARY rows
// (ARRIBAS SINTRA HOTEL: primary alojamento, secondary gastronomy/bares), the
// INSERT hit that unique index, the whole save transaction rolled back, and
// the editor's text was silently lost. Every save of those places failed.
//
// Now:
//   - unchanged primary  -> nothing is written
//   - pair already a secondary row -> that row is promoted (the old primary is
//     removed, as before), so no duplicate is ever inserted
//   - otherwise -> old primary removed, new primary inserted

export interface CategoryRowState {
  category_id:    string
  subcategory_id: string | null
  is_primary:     boolean
}

export type PrimaryCategoryPlan =
  | { kind: 'unchanged' }
  | { kind: 'promote' }
  | { kind: 'insert' }

/** Decide what a primary-category save has to do. Pure, for unit tests. */
export function planPrimaryCategory(
  current: readonly CategoryRowState[],
  categoryId: string,
  subcategoryId: string | null,
): PrimaryCategoryPlan {
  const same = (r: CategoryRowState) =>
    r.category_id === categoryId && (r.subcategory_id ?? null) === (subcategoryId ?? null)
  if (current.some((r) => r.is_primary && same(r))) return { kind: 'unchanged' }
  if (current.some((r) => !r.is_primary && same(r))) return { kind: 'promote' }
  return { kind: 'insert' }
}

type Queryable = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>
}

/** Make (categoryId, subcategoryId) the place's primary category. Run inside the save transaction. */
export async function setPrimaryCategory(
  client: Queryable,
  placeId: string,
  categoryId: string,
  subcategoryId: string | null,
): Promise<PrimaryCategoryPlan> {
  const { rows } = await client.query(
    `SELECT category_id, subcategory_id, is_primary FROM place_categories WHERE place_id = $1`,
    [placeId],
  )
  const plan = planPrimaryCategory(rows as CategoryRowState[], categoryId, subcategoryId)
  if (plan.kind === 'unchanged') return plan

  await client.query(
    `DELETE FROM place_categories WHERE place_id = $1 AND is_primary = true`,
    [placeId],
  )

  if (plan.kind === 'promote') {
    await client.query(
      `
      UPDATE place_categories
         SET is_primary = true, sort_order = 0
       WHERE place_id = $1
         AND category_id = $2
         AND subcategory_id IS NOT DISTINCT FROM $3::uuid
      `,
      [placeId, categoryId, subcategoryId],
    )
    return plan
  }

  await client.query(
    `
    INSERT INTO place_categories (place_id, category_id, subcategory_id, is_primary, sort_order)
    VALUES ($1, $2, $3, true, 0)
    `,
    [placeId, categoryId, subcategoryId],
  )
  return plan
}
