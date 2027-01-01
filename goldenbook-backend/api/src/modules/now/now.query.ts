// ─── NOW Database Queries ────────────────────────────────────────────────────
//
// Fetches candidate places for the NOW recommendation.
// Distance calculation is OPTIONAL — NOW works without user coordinates.
// When no location is available, ranking relies on editorial priority,
// context tags, time windows, and moment match.

import { db } from '../../db/postgres'
import { EXCLUDE_NON_VISITABLE_SQL, NON_VISITABLE_PLACE_TYPES } from '../shared-scoring/place-types'
import { resolveEffectiveType, tagsForCorrectedType } from '../shared-scoring/effective-type'
import {
  DEFAULT_TIMEZONE, closingTimeSql, localNowSql, placeOpenOrUnknownSql,
} from '../../shared/opening-hours'

// ─── Types ───────────────────────────────────────────────────────────────────

export interface NowScoredPlace {
  id: string
  slug: string
  name: string
  city_slug: string
  city_name: string
  place_type: string
  short_description: string | null
  editorial_summary: string | null
  featured: boolean
  popularity_score: number | null
  hero_bucket: string | null
  hero_path: string | null
  created_at: Date
  latitude: number | null
  longitude: number | null
  distance_meters: number | null
  /**
   * When the slot the place is open in right now ends, as "HH:MM" in the
   * city's timezone. Null when we hold no hours for it.
   *
   * This is the difference between "here is somewhere nice" and "here is
   * somewhere nice that stops serving in 40 minutes". The Now card had the
   * first and 2.272 users saw it while only 225 opened a place; a closing
   * time is the cheapest honest reason to go now instead of later.
   */
  closes_at_today: string | null
  /** Last time a real user opened this place. Null means nobody ever has. */
  last_viewed_at: Date | null
  category_slugs: string[]
  primary_category: string | null
  primary_subcategory: string | null
  // ── Place detail fields ──
  cuisine_types: string[] | null
  classification_subcategory: string | null
  address_line: string | null
  // ── Contact / booking fields ──
  website_url: string | null
  booking_url: string | null
  phone: string | null
  google_maps_url: string | null
  // ── NOW editorial fields ──
  now_enabled: boolean
  now_priority: number
  now_featured: boolean
  context_tag_slugs: string[]
  context_tag_max_weight: number
  now_time_window_match: boolean
}

// ─── Main query ──────────────────────────────────────────────────────────────

/**
 * Fetch NOW candidates for a city, optionally with distance from user location.
 *
 * NOW-enabled places are prioritised in the ORDER BY but non-NOW places
 * are still included as fallback candidates (the scoring engine handles
 * the boost via now_priority / now_tags weights).
 *
 * @param citySlug - Destination slug to filter by
 * @param locale - Locale for translations
 * @param limit - Maximum candidates to fetch (fetch more than needed for scoring)
 * @param timeWindow - Current time-of-day window (for time_window match)
 * @param userLat - User latitude (optional, enables distance calculation)
 * @param userLon - User longitude (optional, enables distance calculation)
 */
export async function getNowCandidates(
  citySlug: string,
  locale: string,
  limit: number,
  timeWindow: string,
  userLat?: number,
  userLon?: number,
  cityTimezone?: string,
  // Emergency fallback: when true, drop the tag requirement AND the
  // opening-hours window. Used by the route handler as the last step of
  // progressive relaxation when the strict pool returns zero candidates —
  // we'd rather show a featured place than leave the NOW slot empty.
  emergencyFallback = false,
): Promise<NowScoredPlace[]> {
  const hasCoords = userLat != null && userLon != null
  const tz = cityTimezone ?? DEFAULT_TIMEZONE

  // Build distance expression
  const distanceExpr = hasCoords
    ? `
      CASE
        WHEN p.latitude IS NOT NULL AND p.longitude IS NOT NULL THEN
          6371000 * 2 * ASIN(SQRT(
            POWER(SIN(RADIANS((p.latitude - $3) / 2)), 2) +
            COS(RADIANS($3)) * COS(RADIANS(p.latitude)) *
            POWER(SIN(RADIANS((p.longitude - $4) / 2)), 2)
          ))
        ELSE NULL
      END
    `
    : 'NULL'

  // Category slugs aggregation
  const categorySlugsExpr = `
    COALESCE(
      (SELECT array_agg(DISTINCT c.slug)
       FROM place_categories pc
       JOIN categories c ON c.id = pc.category_id
       WHERE pc.place_id = p.id),
      ARRAY[]::text[]
    )
  `

  // NOW context tags: editorial tags first, fallback to auto-generated
  const nowTagsExpr = `
    COALESCE(
      NULLIF(
        (SELECT array_agg(nct.slug)
         FROM place_now_tags pnt
         JOIN now_context_tags nct ON nct.id = pnt.tag_id
         WHERE pnt.place_id = p.id),
        ARRAY[]::text[]
      ),
      -- Fallback: use context_tags_auto (from Context Engine)
      CASE
        WHEN p.context_tags_auto IS NOT NULL
        THEN ARRAY(SELECT jsonb_array_elements_text(p.context_tags_auto))
        ELSE ARRAY[]::text[]
      END
    )
  `

  // Max tag weight: editorial weight if available, else 1.0
  const nowTagMaxWeightExpr = `
    COALESCE(
      (SELECT MAX(pnt.weight)
       FROM place_now_tags pnt
       WHERE pnt.place_id = p.id),
      1.0
    )
  `

  // Time window match: editorial windows first, fallback to context_windows_auto
  const timeWindowMatchExpr = `
    CASE
      -- Editorial time windows set → use those
      WHEN EXISTS (SELECT 1 FROM place_now_time_windows tw WHERE tw.place_id = p.id)
        THEN EXISTS (SELECT 1 FROM place_now_time_windows tw WHERE tw.place_id = p.id AND tw.time_window = $${hasCoords ? 5 : 3})
      -- Auto-generated windows (Portuguese) → map English timeOfDay to PT window name
      WHEN p.context_windows_auto IS NOT NULL
        THEN p.context_windows_auto ? (
          CASE $${hasCoords ? 5 : 3}
            WHEN 'morning'      THEN 'manhã'
            WHEN 'midday'       THEN 'almoço'
            WHEN 'afternoon'    THEN 'tarde'
            WHEN 'evening'      THEN 'noite'
            WHEN 'night'        THEN 'madrugada'
            WHEN 'late_evening' THEN 'madrugada'
            WHEN 'deep_night'   THEN 'madrugada'
            ELSE $${hasCoords ? 5 : 3}
          END
        )
      -- No windows at all → eligible for everything
      ELSE true
    END
  `

  const params: unknown[] = [citySlug, locale]
  if (hasCoords) {
    params.push(userLat, userLon)
  }
  params.push(timeWindow)
  const limitIdx = params.length + 1
  params.push(limit)

  const { rows } = await db.query<NowScoredPlace>(
    `
    SELECT
      p.id,
      p.slug,
      COALESCE(NULLIF(pt.name,''), NULLIF(pt_lang.name,''), NULLIF(pt_fb.name,''), p.name) AS name,
      d.slug AS city_slug,
      COALESCE(NULLIF(dt.name,''), NULLIF(dt_lang.name,''), NULLIF(dt_fb.name,''), d.name) AS city_name,
      p.place_type,
      COALESCE(NULLIF(pt.short_description,''), NULLIF(pt_lang.short_description,''), NULLIF(pt_fb.short_description,''), p.short_description) AS short_description,
      COALESCE(NULLIF(pt.editorial_summary,''), NULLIF(pt_lang.editorial_summary,''), NULLIF(pt_fb.editorial_summary,''), p.editorial_summary) AS editorial_summary,
      p.featured,
      ps.popularity_score,
      hero_img.bucket AS hero_bucket,
      hero_img.path AS hero_path,
      p.created_at,
      p.latitude,
      p.longitude,
      (${distanceExpr}) AS distance_meters,
      -- Closing time of the slot the place is open in right now. Drives the
      -- "open until" line on the Now card.
      -- Overnight slots report their early-morning close (02:00).
      ${closingTimeSql('p.id', localNowSql(tz))} AS closes_at_today,
      pe.last_viewed_at,
      (${categorySlugsExpr}) AS category_slugs,
      prim.category AS primary_category,
      prim.subcategory AS primary_subcategory,
      -- Place detail fields for eyebrow display
      p.cuisine_types,
      (p.classification_auto->>'subcategory') AS classification_subcategory,
      p.address_line,
      -- Contact / booking fields
      p.website_url,
      p.booking_url,
      p.phone,
      p.google_maps_url,
      -- NOW editorial fields
      COALESCE(p.now_enabled, false) AS now_enabled,
      COALESCE(p.now_priority, 0) AS now_priority,
      COALESCE(p.now_featured, false) AS now_featured,
      (${nowTagsExpr}) AS context_tag_slugs,
      (${nowTagMaxWeightExpr}) AS context_tag_max_weight,
      (${timeWindowMatchExpr}) AS now_time_window_match
    FROM places p
    -- Rotation input: how long this place has gone unseen.
    LEFT JOIN place_exposure pe ON pe.place_id = p.id
    JOIN destinations d ON d.id = p.destination_id
    LEFT JOIN destination_translations dt
           ON dt.destination_id = d.id AND dt.locale = $2
    LEFT JOIN destination_translations dt_lang
           ON dt_lang.destination_id = d.id AND dt_lang.locale = split_part($2, '-', 1) AND $2 LIKE '%-%'
    LEFT JOIN destination_translations dt_fb
           ON dt_fb.destination_id = d.id AND dt_fb.locale = 'en'
    LEFT JOIN place_translations pt
           ON pt.place_id = p.id AND pt.locale = $2
    LEFT JOIN place_translations pt_lang
           ON pt_lang.place_id = p.id AND pt_lang.locale = split_part($2, '-', 1) AND $2 LIKE '%-%'
    LEFT JOIN place_translations pt_fb
           ON pt_fb.place_id = p.id AND pt_fb.locale = 'en'
    LEFT JOIN LATERAL (
      SELECT ma.bucket, ma.path
      FROM place_images pi
      JOIN media_assets ma ON ma.id = pi.asset_id
      WHERE pi.place_id = p.id
        AND pi.image_role IN ('hero', 'cover')
      ORDER BY (pi.image_role = 'hero') DESC, pi.is_primary DESC, pi.sort_order ASC
      LIMIT 1
    ) hero_img ON true
    LEFT JOIN place_stats ps ON ps.place_id = p.id
    LEFT JOIN LATERAL (
      SELECT c.slug AS category, s.slug AS subcategory
      FROM place_categories pc
      JOIN categories c ON c.id = pc.category_id
      LEFT JOIN subcategories s ON s.id = pc.subcategory_id
      WHERE pc.place_id = p.id
      ORDER BY pc.is_primary DESC NULLS LAST, pc.sort_order ASC
      LIMIT 1
    ) prim ON true
    WHERE d.slug = lower($1)
      AND p.status = 'published'
      AND p.is_active = true
      AND p.is_temporarily_closed = false
      -- Eligibility: candidate must have either an editorial tag in
      -- place_now_tags OR auto-generated context tags. Mirrors the SELECT
      -- fallback above so a place with context_tags_auto is no longer
      -- silently dropped just because editors have not manually tagged it.
      -- Without this OR the pool collapses to whatever the editorial team
      -- has tagged manually (which in production at one point was a single
      -- place per city), leaving NOW with one repeating result.
      -- emergencyFallback=true drops the tag requirement entirely.
      ${emergencyFallback ? '' : `AND (
        EXISTS (SELECT 1 FROM place_now_tags pnt WHERE pnt.place_id = p.id)
        OR (
          p.context_tags_auto IS NOT NULL
          AND jsonb_typeof(p.context_tags_auto) = 'array'
          AND jsonb_array_length(p.context_tags_auto) > 0
        )
      )`}
      -- Opening hours filter: exclude places that are closed RIGHT NOW
      -- If the place has opening_hours rows, check if current day+time falls within an open slot.
      -- If no opening_hours exist, don't exclude (we don't know their schedule).
      -- emergencyFallback=true skips this too — we'd rather suggest a closed-now place
      -- than leave the slot empty.
      -- Overnight slots (22:00-02:00, "until midnight") count, including
      -- the after-midnight half that lives on yesterday's row.
      ${emergencyFallback ? '' : `AND ${placeOpenOrUnknownSql('p.id', localNowSql(tz))}`}
      -- Exclude service businesses (misclassified as activity/other)
      AND ${EXCLUDE_NON_VISITABLE_SQL}
      AND COALESCE(p.short_description, '') NOT ILIKE '%real estate%'
      AND COALESCE(p.short_description, '') NOT ILIKE '%relocation%'
      AND COALESCE(p.short_description, '') NOT ILIKE '%property management%'
      AND COALESCE(p.short_description, '') NOT ILIKE '%law firm%'
      AND COALESCE(p.short_description, '') NOT ILIKE '%consultancy%'
      -- NOW date window filter (if set)
      AND (p.now_start_at IS NULL OR p.now_start_at <= now())
      AND (p.now_end_at IS NULL OR p.now_end_at >= now())
    ORDER BY
      -- NOW-enabled + featured places first, then by priority
      p.now_featured DESC NULLS LAST,
      p.now_enabled DESC NULLS LAST,
      p.now_priority DESC NULLS LAST,
      ${hasCoords ? '(CASE WHEN p.latitude IS NOT NULL THEN (' + distanceExpr + ') ELSE 999999 END) ASC,' : ''}
      p.featured DESC,
      ps.popularity_score DESC NULLS LAST,
      p.created_at DESC
    LIMIT $${limitIdx}
    `,
    params,
  )

  return correctPlaceTypes(rows)
}

/**
 * Replace a place_type that contradicts the editorial category, along with the
 * context tags that came with it, and drop what turns out not to be visitable.
 * See shared-scoring/effective-type.ts.
 */
export function correctPlaceTypes<T extends Pick<NowScoredPlace,
  'place_type' | 'primary_category' | 'primary_subcategory' | 'context_tag_slugs'>>(rows: T[]): T[] {
  return rows
    .map((row) => {
      const type = resolveEffectiveType(row.place_type, row.primary_category, row.primary_subcategory)
      if (type === row.place_type) return row
      return { ...row, place_type: type, context_tag_slugs: tagsForCorrectedType(type, row.context_tag_slugs) }
    })
    .filter((row) => !(NON_VISITABLE_PLACE_TYPES as readonly string[]).includes(row.place_type))
}

/**
 * Fetch a specific place by ID with distance calculation.
 * Used for the "not relevant" → Concierge handoff.
 */
export async function getNowPlaceById(
  placeId: string,
  locale: string,
  userLat?: number,
  userLon?: number,
  cityTimezone?: string,
): Promise<NowScoredPlace | null> {
  const hasCoords = userLat != null && userLon != null
  const tz = cityTimezone ?? DEFAULT_TIMEZONE

  const distanceExpr = hasCoords
    ? `
      CASE
        WHEN p.latitude IS NOT NULL AND p.longitude IS NOT NULL THEN
          6371000 * 2 * ASIN(SQRT(
            POWER(SIN(RADIANS((p.latitude - $3) / 2)), 2) +
            COS(RADIANS($3)) * COS(RADIANS(p.latitude)) *
            POWER(SIN(RADIANS((p.longitude - $4) / 2)), 2)
          ))
        ELSE NULL
      END
    `
    : 'NULL'

  const categorySlugsExpr = `
    COALESCE(
      (SELECT array_agg(DISTINCT c.slug)
       FROM place_categories pc
       JOIN categories c ON c.id = pc.category_id
       WHERE pc.place_id = p.id),
      ARRAY[]::text[]
    )
  `

  const params: unknown[] = [placeId, locale]
  if (hasCoords) params.push(userLat, userLon)

  const { rows } = await db.query<NowScoredPlace>(
    `
    SELECT
      p.id, p.slug,
      COALESCE(NULLIF(pt.name,''), NULLIF(pt_lang.name,''), NULLIF(pt_fb.name,''), p.name) AS name,
      d.slug AS city_slug,
      COALESCE(NULLIF(dt.name,''), NULLIF(dt_lang.name,''), NULLIF(dt_fb.name,''), d.name) AS city_name,
      p.place_type,
      COALESCE(NULLIF(pt.short_description,''), NULLIF(pt_lang.short_description,''), NULLIF(pt_fb.short_description,''), p.short_description) AS short_description,
      COALESCE(NULLIF(pt.editorial_summary,''), NULLIF(pt_lang.editorial_summary,''), NULLIF(pt_fb.editorial_summary,''), p.editorial_summary) AS editorial_summary,
      p.featured,
      ps.popularity_score,
      hero_img.bucket AS hero_bucket,
      hero_img.path AS hero_path,
      p.created_at,
      p.latitude, p.longitude,
      (${distanceExpr}) AS distance_meters,
      -- Closing time of the slot the place is open in right now. Drives the
      -- "open until" line on the Now card.
      -- Overnight slots report their early-morning close (02:00).
      ${closingTimeSql('p.id', localNowSql(tz))} AS closes_at_today,
      pe.last_viewed_at,
      (${categorySlugsExpr}) AS category_slugs,
      COALESCE(p.now_enabled, false) AS now_enabled,
      COALESCE(p.now_priority, 0) AS now_priority,
      COALESCE(p.now_featured, false) AS now_featured,
      ARRAY[]::text[] AS now_tag_slugs,
      1.0::real AS now_tag_max_weight,
      true AS now_time_window_match
    FROM places p
    -- Rotation input: how long this place has gone unseen.
    LEFT JOIN place_exposure pe ON pe.place_id = p.id
    JOIN destinations d ON d.id = p.destination_id
    LEFT JOIN place_translations pt ON pt.place_id = p.id AND pt.locale = $2
    LEFT JOIN place_translations pt_lang
           ON pt_lang.place_id = p.id AND pt_lang.locale = split_part($2, '-', 1) AND $2 LIKE '%-%'
    LEFT JOIN place_translations pt_fb ON pt_fb.place_id = p.id AND pt_fb.locale = 'en'
    LEFT JOIN destination_translations dt ON dt.destination_id = d.id AND dt.locale = $2
    LEFT JOIN destination_translations dt_lang
           ON dt_lang.destination_id = d.id AND dt_lang.locale = split_part($2, '-', 1) AND $2 LIKE '%-%'
    LEFT JOIN destination_translations dt_fb ON dt_fb.destination_id = d.id AND dt_fb.locale = 'en'
    LEFT JOIN LATERAL (
      SELECT ma.bucket, ma.path
      FROM place_images pi JOIN media_assets ma ON ma.id = pi.asset_id
      WHERE pi.place_id = p.id AND pi.image_role IN ('hero', 'cover')
      ORDER BY (pi.image_role = 'hero') DESC, pi.is_primary DESC
      LIMIT 1
    ) hero_img ON true
    LEFT JOIN place_stats ps ON ps.place_id = p.id
    WHERE p.id = $1
    `,
    params,
  )

  return rows[0] ?? null
}
