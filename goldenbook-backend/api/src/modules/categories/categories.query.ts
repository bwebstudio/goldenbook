import { db } from '../../db/postgres'
import { cityTimezone, localNowSql, placeOpenSql } from '../../shared/opening-hours'
import { isMajorClosureDay, isSafeOnClosureDay } from '../../shared/holidays'

// ─── Category header ──────────────────────────────────────────────────────────

export interface CategoryHeaderRow {
  id: string
  slug: string
  name: string
  description: string | null
  icon_name: string | null
}

export async function getCategoryBySlug(
  slug: string,
  locale: string,
): Promise<CategoryHeaderRow | null> {
  const { rows } = await db.query<CategoryHeaderRow>(
    `
    SELECT
      c.id,
      c.slug,
      COALESCE(NULLIF(ct.name,''),        NULLIF(ct_lang.name,''),        NULLIF(ct_fb.name,''),        c.slug) AS name,
      COALESCE(NULLIF(ct.description,''), NULLIF(ct_lang.description,''), NULLIF(ct_fb.description,'')) AS description,
      c.icon_name
    FROM categories c
    LEFT JOIN category_translations ct
           ON ct.category_id = c.id AND ct.locale = $2
    LEFT JOIN category_translations ct_lang
           ON ct_lang.category_id = c.id AND ct_lang.locale = split_part($2, '-', 1) AND $2 LIKE '%-%'
    LEFT JOIN category_translations ct_fb
           ON ct_fb.category_id = c.id AND ct_fb.locale = 'en'
    WHERE c.slug = $1
      AND c.is_active = true
    LIMIT 1
    `,
    [slug, locale],
  )
  return rows[0] ?? null
}

// ─── Subcategory as top-level page ───────────────────────────────────────────

export async function getSubcategoryBySlug(
  slug: string,
  locale: string,
): Promise<CategoryHeaderRow | null> {
  const { rows } = await db.query<CategoryHeaderRow>(
    `
    SELECT
      s.id,
      s.slug,
      COALESCE(NULLIF(st.name,''), NULLIF(st_lang.name,''), NULLIF(st_fb.name,''), s.slug) AS name,
      NULL::text                                            AS description,
      NULL::text                                            AS icon_name
    FROM subcategories s
    LEFT JOIN subcategory_translations st
           ON st.subcategory_id = s.id AND st.locale = $2
    LEFT JOIN subcategory_translations st_lang
           ON st_lang.subcategory_id = s.id AND st_lang.locale = split_part($2, '-', 1) AND $2 LIKE '%-%'
    LEFT JOIN subcategory_translations st_fb
           ON st_fb.subcategory_id = s.id AND st_fb.locale = 'en'
    WHERE s.slug = $1
      AND s.is_active = true
    LIMIT 1
    `,
    [slug, locale],
  )
  return rows[0] ?? null
}

export async function getSubcategoryPlaces(
  subcategoryId: string,
  citySlug: string,
  locale: string,
  limit = 50,
): Promise<CategoryPlaceRow[]> {
  const { rows } = await db.query<CategoryPlaceRow>(
    `
    SELECT id, slug, name, summary, hero_bucket, hero_path, city_name, ${filterColumnsSql(citySlug)}
    FROM (
      SELECT DISTINCT ON (p.id)
        p.id,
        p.slug,
        COALESCE(NULLIF(pt.name,''), NULLIF(pt_lang.name,''), NULLIF(pt_fb.name,''), p.name)                                        AS name,
        COALESCE(NULLIF(pt.short_description,''), NULLIF(pt_lang.short_description,''), NULLIF(pt_fb.short_description,''), p.short_description) AS summary,
        hero_img.bucket                                                                              AS hero_bucket,
        hero_img.path                                                                                AS hero_path,
        COALESCE(NULLIF(dt.name,''), NULLIF(dt_lang.name,''), NULLIF(dt_fb.name,''), d.name)                                        AS city_name,
        pc.is_primary,
        pc.sort_order,
        p.featured
      FROM (
        SELECT DISTINCT ON (pc2.place_id) pc2.place_id, pc2.is_primary, pc2.sort_order
        FROM place_categories pc2
        WHERE pc2.subcategory_id = $1
        ORDER BY pc2.place_id, pc2.is_primary DESC, pc2.sort_order ASC
      ) pc
      JOIN places p       ON p.id = pc.place_id AND p.status = 'published'
      JOIN destinations d ON d.id = p.destination_id AND d.slug = $2
      LEFT JOIN destination_translations dt
             ON dt.destination_id = d.id AND dt.locale = $3
      LEFT JOIN destination_translations dt_lang
             ON dt_lang.destination_id = d.id AND dt_lang.locale = split_part($3, '-', 1) AND $3 LIKE '%-%'
      LEFT JOIN destination_translations dt_fb
             ON dt_fb.destination_id = d.id AND dt_fb.locale = 'en'
      LEFT JOIN place_translations pt
             ON pt.place_id = p.id AND pt.locale = $3
      LEFT JOIN place_translations pt_lang
             ON pt_lang.place_id = p.id AND pt_lang.locale = split_part($3, '-', 1) AND $3 LIKE '%-%'
      LEFT JOIN place_translations pt_fb
             ON pt_fb.place_id = p.id AND pt_fb.locale = 'en'
      LEFT JOIN LATERAL (
        SELECT ma.bucket, ma.path
        FROM   place_images pi
        JOIN   media_assets ma ON ma.id = pi.asset_id
        WHERE  pi.place_id = p.id
          AND  pi.image_role IN ('hero', 'cover')
        ORDER  BY (pi.image_role = 'hero') DESC, pi.is_primary DESC, pi.sort_order ASC
        LIMIT  1
      ) hero_img ON true
      ORDER BY p.id
    ) uniq
    ORDER BY is_primary DESC, sort_order ASC, featured DESC
    LIMIT $4
    `,
    [subcategoryId, citySlug, locale, limit],
  )
  return rows
}

// ─── Subcategories ────────────────────────────────────────────────────��───────

export interface SubcategoryRow {
  id: string
  slug: string
  name: string
}

export async function getCategorySubcategories(
  categoryId: string,
  locale: string,
): Promise<SubcategoryRow[]> {
  const { rows } = await db.query<SubcategoryRow>(
    `
    SELECT
      s.id,
      s.slug,
      COALESCE(NULLIF(st.name,''), NULLIF(st_lang.name,''), NULLIF(st_fb.name,''), s.slug) AS name
    FROM subcategories s
    LEFT JOIN subcategory_translations st
           ON st.subcategory_id = s.id AND st.locale = $2
    LEFT JOIN subcategory_translations st_lang
           ON st_lang.subcategory_id = s.id AND st_lang.locale = split_part($2, '-', 1) AND $2 LIKE '%-%'
    LEFT JOIN subcategory_translations st_fb
           ON st_fb.subcategory_id = s.id AND st_fb.locale = 'en'
    WHERE s.category_id = $1
      AND s.is_active = true
    ORDER BY s.sort_order ASC
    `,
    [categoryId, locale],
  )
  return rows
}

// ─── Places in category ───────────────────────────────────────────────────────

export interface CategoryPlaceRow {
  id: string
  slug: string
  name: string
  summary: string | null
  hero_bucket: string | null
  hero_path: string | null
  city_name: string
  latitude: string | null
  longitude: string | null
  place_type: string
  category_slugs: string[]
  /** Slug under the place's primary category. */
  subcategory: string | null
  has_hours: boolean
  open_by_hours: boolean
}

/** What the app's quick filters need, as columns of the outer query. */
function filterColumnsSql(citySlug: string): string {
  const now = localNowSql(cityTimezone(citySlug))
  return `
      (SELECT pl.latitude   FROM places pl WHERE pl.id = uniq.id) AS latitude,
      (SELECT pl.longitude  FROM places pl WHERE pl.id = uniq.id) AS longitude,
      (SELECT pl.place_type FROM places pl WHERE pl.id = uniq.id) AS place_type,
      ARRAY(SELECT c.slug FROM place_categories x JOIN categories c ON c.id = x.category_id
             WHERE x.place_id = uniq.id) AS category_slugs,
      (SELECT s.slug FROM place_categories x JOIN subcategories s ON s.id = x.subcategory_id
        WHERE x.place_id = uniq.id
        ORDER BY x.is_primary DESC NULLS LAST, x.sort_order ASC LIMIT 1) AS subcategory,
      EXISTS (SELECT 1 FROM opening_hours oh WHERE oh.place_id = uniq.id) AS has_hours,
      ${placeOpenSql('uniq.id', now)} AS open_by_hours`
}

/**
 * Open right now, or null when we cannot say: no hours on file, or a national
 * closure day, when the weekly hours are wrong for most places.
 */
export function openNow(
  p: Pick<CategoryPlaceRow, 'has_hours' | 'open_by_hours' | 'place_type' | 'category_slugs'>,
  closureDay: boolean,
): boolean | null {
  if (!p.has_hours || (closureDay && !isSafeOnClosureDay(p))) return null
  return p.open_by_hours
}

export function isClosureDayIn(citySlug: string): boolean {
  return isMajorClosureDay(cityTimezone(citySlug))
}

export async function getCategoryPlaces(
  categoryId: string,
  citySlug: string,
  locale: string,
  limit = 50,
  categorySlug?: string,
): Promise<CategoryPlaceRow[]> {
  // Get manually pinned category_feature places first
  let pinnedIds: string[] = []
  try {
    const { rows: pinned } = await db.query<{ place_id: string }>(`
      SELECT pv.place_id FROM place_visibility pv
      JOIN places p ON p.id = pv.place_id AND p.status = 'published'
      JOIN destinations d ON d.id = p.destination_id AND d.slug = $2
      JOIN place_categories pc ON pc.place_id = p.id AND pc.category_id = $1
      WHERE pv.surface = 'category_feature' AND pv.is_active = true
        AND (pv.starts_at IS NULL OR pv.starts_at <= now())
        AND (pv.ends_at IS NULL OR pv.ends_at >= now())
      ORDER BY pv.priority DESC
    `, [categoryId, citySlug])
    pinnedIds = pinned.map(r => r.place_id)
  } catch {}

  const { rows } = await db.query<CategoryPlaceRow>(
    `
    SELECT id, slug, name, summary, hero_bucket, hero_path, city_name, ${filterColumnsSql(citySlug)}
    FROM (
      SELECT DISTINCT ON (p.id)
        p.id,
        p.slug,
        COALESCE(NULLIF(pt.name,''), NULLIF(pt_lang.name,''), NULLIF(pt_fb.name,''), p.name)                                        AS name,
        COALESCE(NULLIF(pt.short_description,''), NULLIF(pt_lang.short_description,''), NULLIF(pt_fb.short_description,''), p.short_description) AS summary,
        hero_img.bucket                                                                              AS hero_bucket,
        hero_img.path                                                                                AS hero_path,
        COALESCE(NULLIF(dt.name,''), NULLIF(dt_lang.name,''), NULLIF(dt_fb.name,''), d.name)                                        AS city_name,
        pc.is_primary,
        pc.sort_order,
        p.featured,
        CASE WHEN p.id = ANY($5) THEN 1 ELSE 0 END AS is_pinned
      FROM (
        SELECT DISTINCT ON (pc2.place_id) pc2.place_id, pc2.is_primary, pc2.sort_order
        FROM place_categories pc2
        WHERE pc2.category_id = $1
        ORDER BY pc2.place_id, pc2.is_primary DESC, pc2.sort_order ASC
      ) pc
      JOIN places p       ON p.id = pc.place_id AND p.status = 'published'
                          AND ($6::text IS NULL OR $6 != 'hotels' OR p.place_type = 'hotel')
      JOIN destinations d ON d.id = p.destination_id AND d.slug = $2
      LEFT JOIN destination_translations dt
             ON dt.destination_id = d.id AND dt.locale = $3
      LEFT JOIN destination_translations dt_lang
             ON dt_lang.destination_id = d.id AND dt_lang.locale = split_part($3, '-', 1) AND $3 LIKE '%-%'
      LEFT JOIN destination_translations dt_fb
             ON dt_fb.destination_id = d.id AND dt_fb.locale = 'en'
      LEFT JOIN place_translations pt
             ON pt.place_id = p.id AND pt.locale = $3
      LEFT JOIN place_translations pt_lang
             ON pt_lang.place_id = p.id AND pt_lang.locale = split_part($3, '-', 1) AND $3 LIKE '%-%'
      LEFT JOIN place_translations pt_fb
             ON pt_fb.place_id = p.id AND pt_fb.locale = 'en'
      LEFT JOIN LATERAL (
        SELECT ma.bucket, ma.path
        FROM   place_images pi
        JOIN   media_assets ma ON ma.id = pi.asset_id
        WHERE  pi.place_id = p.id
          AND  pi.image_role IN ('hero', 'cover')
        ORDER  BY (pi.image_role = 'hero') DESC, pi.is_primary DESC, pi.sort_order ASC
        LIMIT  1
      ) hero_img ON true
      ORDER BY p.id
    ) uniq
    ORDER BY is_pinned DESC, is_primary DESC, sort_order ASC, featured DESC
    LIMIT $4
    `,
    [categoryId, citySlug, locale, limit, pinnedIds, categorySlug ?? null],
  )
  return rows
}
