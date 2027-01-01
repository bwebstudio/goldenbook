import { db } from '../../db/postgres'
import { resolveEffectiveType, tagsForCorrectedType } from '../shared-scoring/effective-type'
import { matchesText, normalize, searchPlaces, type SearchablePlace } from './search.rank'

// ─── Places ───────────────────────────────────────────────────────────────────

export interface SearchPlaceRow extends SearchablePlace {
  slug: string
  hero_bucket: string | null
  hero_path: string | null
}

// The whole published catalogue in one locale: a few hundred short rows, so it
// is read once, kept for a minute and matched in memory (search.rank.ts).
// That beats four unindexed ILIKE scans on every keystroke, and an edit in the
// dashboard shows up in search within the minute.
const CATALOGUE_TTL_MS = 60_000
const catalogue = new Map<string, { at: number; rows: Promise<SearchPlaceRow[]> }>()

export function getSearchCatalogue(locale: string): Promise<SearchPlaceRow[]> {
  const hit = catalogue.get(locale)
  if (hit && Date.now() - hit.at < CATALOGUE_TTL_MS) return hit.rows
  const rows = loadCatalogue(locale)
  catalogue.set(locale, { at: Date.now(), rows })
  // A failed read must not be served for the rest of the minute.
  rows.catch(() => { if (catalogue.get(locale)?.rows === rows) catalogue.delete(locale) })
  return rows
}

async function loadCatalogue(locale: string): Promise<SearchPlaceRow[]> {
  const { rows } = await db.query<SearchPlaceRow & { primary_subcategory: string | null }>(
    `
    SELECT
      p.id,
      p.slug,
      COALESCE(NULLIF(pt.name,''), NULLIF(pt_lang.name,''), NULLIF(pt_fb.name,''), p.name) AS name,
      COALESCE(NULLIF(pt.short_description,''), NULLIF(pt_lang.short_description,''), NULLIF(pt_fb.short_description,''), p.short_description) AS summary,
      p.address_line AS address,
      p.place_type,
      p.featured,
      COALESCE(p.cuisine_types, ARRAY[]::text[]) AS cuisines,
      cats.category,
      cats.primary_subcategory,
      COALESCE(cats.subcategories, ARRAY[]::text[]) AS subcategories,
      COALESCE(
        (SELECT array_agg(nct.slug)
           FROM place_now_tags pnt
           JOIN now_context_tags nct ON nct.id = pnt.tag_id
          WHERE pnt.place_id = p.id),
        CASE WHEN jsonb_typeof(p.context_tags_auto) = 'array'
             THEN ARRAY(SELECT jsonb_array_elements_text(p.context_tags_auto))
        END,
        ARRAY[]::text[]
      ) AS tags,
      hero_img.bucket AS hero_bucket,
      hero_img.path   AS hero_path,
      d.slug          AS city_slug,
      COALESCE(NULLIF(dt.name,''), NULLIF(dt_lang.name,''), NULLIF(dt_fb.name,''), d.name) AS city_name
    FROM places p
    JOIN destinations d ON d.id = p.destination_id AND d.is_active = true
    LEFT JOIN destination_translations dt
           ON dt.destination_id = d.id AND dt.locale = $1
    LEFT JOIN destination_translations dt_lang
           ON dt_lang.destination_id = d.id AND dt_lang.locale = split_part($1, '-', 1) AND $1 LIKE '%-%'
    LEFT JOIN destination_translations dt_fb
           ON dt_fb.destination_id = d.id AND dt_fb.locale = 'pt'
    LEFT JOIN place_translations pt
           ON pt.place_id = p.id AND pt.locale = $1
    LEFT JOIN place_translations pt_lang
           ON pt_lang.place_id = p.id AND pt_lang.locale = split_part($1, '-', 1) AND $1 LIKE '%-%'
    LEFT JOIN place_translations pt_fb
           ON pt_fb.place_id = p.id AND pt_fb.locale = 'en'
    LEFT JOIN LATERAL (
      SELECT (array_agg(c.slug ORDER BY pc.is_primary DESC NULLS LAST, pc.sort_order))[1] AS category,
             (array_agg(s.slug ORDER BY pc.is_primary DESC NULLS LAST, pc.sort_order))[1] AS primary_subcategory,
             array_remove(array_agg(s.slug), NULL)                                        AS subcategories
        FROM place_categories pc
        JOIN categories c ON c.id = pc.category_id
        LEFT JOIN subcategories s ON s.id = pc.subcategory_id
       WHERE pc.place_id = p.id
    ) cats ON true
    LEFT JOIN LATERAL (
      SELECT ma.bucket, ma.path
      FROM   place_images pi
      JOIN   media_assets ma ON ma.id = pi.asset_id
      WHERE  pi.place_id = p.id
        AND  pi.image_role IN ('hero', 'cover')
      ORDER  BY (pi.image_role = 'hero') DESC, pi.is_primary DESC, pi.sort_order ASC
      LIMIT  1
    ) hero_img ON true
    WHERE p.status = 'published'
    ORDER BY p.featured DESC, p.published_at DESC NULLS LAST, p.id
    `,
    [locale],
  )
  return rows.map(({ primary_subcategory, ...row }) => {
    const type = resolveEffectiveType(row.place_type, row.category, primary_subcategory)
    return type === row.place_type
      ? row
      : { ...row, place_type: type, tags: tagsForCorrectedType(type, row.tags) }
  })
}

/** Matches in `citySlug`, and the best few everywhere else. */
export async function findPlaces(
  citySlug: string,
  locale: string,
  query: string,
  limit = 30,
  elsewhereLimit = 5,
): Promise<{ places: SearchPlaceRow[]; elsewhere: SearchPlaceRow[] }> {
  const { here, elsewhere } = searchPlaces(await getSearchCatalogue(locale), citySlug, query)
  return { places: here.slice(0, limit), elsewhere: elsewhere.slice(0, elsewhereLimit) }
}

// ─── Routes ───────────────────────────────────────────────────────────────────

export interface SearchRouteRow {
  id: string
  slug: string
  title: string
  summary: string | null
  hero_bucket: string | null
  hero_path: string | null
}

// Routes live in `curated_routes` (the legacy `routes` table is empty). They
// have no slug: the app addresses them by id, so `slug` is the id, matching
// routes.route.ts. "Active" uses the same window as discover.
export async function findRoutes(
  citySlug: string,
  locale: string,
  query: string,
  limit = 5,
): Promise<SearchRouteRow[]> {
  const { rows } = await db.query<SearchRouteRow>(
    `
    SELECT
      cr.id,
      cr.id::text                                                          AS slug,
      COALESCE(NULLIF(cr.title_translations->>$2, ''), NULLIF(cr.title_translations->>'en', ''), cr.title)       AS title,
      COALESCE(NULLIF(cr.summary_translations->>$2, ''), NULLIF(cr.summary_translations->>'en', ''), cr.summary) AS summary,
      hero.bucket                                                          AS hero_bucket,
      hero.path                                                            AS hero_path
    FROM curated_routes cr
    LEFT JOIN LATERAL (
      SELECT ma.bucket, ma.path
      FROM   curated_route_stops crs
      JOIN   place_images pi ON pi.place_id = crs.place_id AND pi.image_role IN ('hero', 'cover')
      JOIN   media_assets ma ON ma.id = pi.asset_id
      WHERE  crs.route_id = cr.id
      ORDER  BY crs.stop_order ASC, (pi.image_role = 'hero') DESC, pi.is_primary DESC, pi.sort_order ASC
      LIMIT  1
    ) hero ON true
    WHERE cr.city_slug = $1
      AND cr.is_active = true
      AND cr.starts_at <= now()
      AND cr.expires_at > now()
    ORDER BY cr.route_type = 'sponsored' DESC, cr.created_at DESC
    `,
    [citySlug, locale.split('-')[0]],
  )
  // A handful per city at any time, so whole words are matched here.
  return rows.filter((r) => matchesText(query, r.title, r.summary)).slice(0, limit)
}

// ─── Categories ───────────────────────────────────────────────────────────────

export interface SearchCategoryRow {
  id: string
  slug: string
  name: string
  icon_name: string | null
}

export async function findCategories(
  citySlug: string,
  locale: string,
  query: string,
  limit = 5,
): Promise<SearchCategoryRow[]> {
  const { rows } = await db.query<SearchCategoryRow>(
    `
    SELECT DISTINCT ON (c.sort_order, c.id)
      c.id,
      c.slug,
      COALESCE(NULLIF(ct.name,''), NULLIF(ct_lang.name,''), NULLIF(ct_fb.name,''), c.slug) AS name,
      c.icon_name
    FROM categories c
    JOIN place_categories pc ON pc.category_id = c.id
    JOIN places p            ON p.id = pc.place_id AND p.status = 'published'
    JOIN destinations d      ON d.id = p.destination_id AND d.slug = $1
    LEFT JOIN category_translations ct
           ON ct.category_id = c.id AND ct.locale = $2
    LEFT JOIN category_translations ct_lang
           ON ct_lang.category_id = c.id AND ct_lang.locale = split_part($2, '-', 1) AND $2 LIKE '%-%'
    LEFT JOIN category_translations ct_fb
           ON ct_fb.category_id = c.id AND ct_fb.locale = 'en'
    WHERE c.is_active = true
    ORDER BY c.sort_order ASC, c.id ASC
    `,
    [citySlug, locale],
  )
  // Matched here rather than in SQL so "gastronomia" finds "Gastronomía".
  const q = normalize(query)
  return q ? rows.filter((r) => normalize(r.name).includes(q)).slice(0, limit) : []
}
