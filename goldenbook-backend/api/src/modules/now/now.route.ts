// ─── NOW Routes ──────────────────────────────────────────────────────────────
//
// GET  /concierge/now          — Returns exactly 1 contextual recommendation.
// POST /concierge/now/refresh  — "See another option" (same context, excludes previous).
// POST /concierge/now/dismiss  — "Not relevant" → returns Concierge-ready context.
// POST /concierge/now/click    — Track click on a NOW recommendation.
// GET  /concierge/now/metrics  — Performance metrics (dashboard auth).
// POST /concierge/now/optimize — Trigger weight auto-optimization (super admin).
//
// Features:
//   - Configurable weights (DB + segment + experiment overrides)
//   - Impression tracking (fire-and-forget)
//   - A/B experiments (deterministic variant assignment)
//   - User segment resolution
//   - Debug mode (?debug=true) for score breakdown visibility

import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { db } from '../../db/postgres'
import { resolveWeather } from './now.weather'
import { getNowCandidates, type NowScoredPlace } from './now.query'
// Shared scoring engine (replaces now.moments + now.scoring)
import {
  type NowTimeOfDay,
  type WeatherCondition,
  type ScoredCandidate,
  type ScoringContext,
  type ScoringWeights,
  getNowTimeOfDay,
  getTagLabel,
  rankCandidates,
  scoreCandidate,
  selectTopN,
  applyDiversityRules,
  buildTitle,
  buildSubtitle,
  buildExplanation,
  buildReasonTags,
  recordExposure,
  buildContextSummary,
} from '../shared-scoring'
import {
  getConciergeCity,
  getDefaultConciergeCity,
} from '../concierge/concierge.query'
import { getActiveVisibilityPlaceIdsByCity } from '../visibility/visibility.query'
import {
  type OnboardingProfile,
  parseInterests,
} from '../../shared/ranking/place.ranking'
import { normalizeLocale } from '../../shared/i18n/locale'

// New systems
import { resolveWeights } from './now.weights'
import { trackImpression, trackClick } from './now.tracking'
import { resolveExperiment } from './now.experiments'
import { resolveSegment, getSegmentWeightOverrides, type UserSegment } from './now.segments'
import { getNowPerformanceMetrics, getExperimentMetrics } from './now.metrics'
import { runAutoOptimization } from './now.optimization'
import { authenticateDashboardUser, requireSuperAdmin } from '../../shared/auth/dashboardAuth'
import { CITY_TIMEZONES, cityTimezone } from '../../shared/opening-hours'
import { isMajorClosureDay, isSafeOnClosureDay } from '../../shared/holidays'

// ─── Session history for refresh (anti-repetition) ───────────────────────────

// ─── Business rule: exactly 3 options per time slot ─────────────────────────
// Slots are sold commercially — exceeding 3 breaks the business model.
const MAX_OPTIONS_PER_SLOT = 3

// Candidates fetched before scoring. Larger than any city's catalogue on
// purpose: the query orders by editorial flags and popularity, so a short
// limit sent the same places to the scorer every time and the rest never
// competed.
const CANDIDATE_LIMIT = 200

interface NowSession {
  shownPlaceIds: Set<string>
  /** Ordered list of place IDs shown in the current slot (max 3). Used for cycling. */
  slotHistory: string[]
  /** Current time-of-day slot these history entries belong to */
  slotTimeOfDay: NowTimeOfDay | null
  /** City these history entries belong to */
  slotCity: string | null
  lastContext: {
    timeOfDay: NowTimeOfDay
    weather?: WeatherCondition
    citySlug: string
  } | null
  updatedAt: number
}

const nowSessions = new Map<string, NowSession>()

setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000
  for (const [key, session] of nowSessions) {
    if (session.updatedAt < cutoff) nowSessions.delete(key)
  }
  if (nowSessions.size > 500) {
    const sorted = [...nowSessions.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
    for (let i = 0; i < sorted.length - 500; i++) nowSessions.delete(sorted[i][0])
  }
}, 600_000)

function getSession(sessionId: string): NowSession {
  let session = nowSessions.get(sessionId)
  if (!session) {
    session = {
      shownPlaceIds: new Set(),
      slotHistory: [],
      slotTimeOfDay: null,
      slotCity: null,
      lastContext: null,
      updatedAt: Date.now(),
    }
    nowSessions.set(sessionId, session)
  }
  session.updatedAt = Date.now()
  return session
}

/** Reset slot history when the time window or city changes */
function ensureSlotContext(session: NowSession, timeOfDay: NowTimeOfDay, citySlug: string): void {
  if (session.slotTimeOfDay !== timeOfDay || session.slotCity !== citySlug) {
    session.slotHistory = []
    session.shownPlaceIds.clear()
    session.slotTimeOfDay = timeOfDay
    session.slotCity = citySlug
  }
}

// ─── City-level place cooldown (6 hours) ─────────────────────────────────────
// Prevents the same place from appearing in NOW too frequently across all users.
// Uses now_impressions table for persistence across restarts and instances.

const COOLDOWN_HOURS = 6

/**
 * Get place IDs that have been shown in NOW within the last 6 hours for a city.
 * Reads from now_impressions (persisted, survives restarts, works multi-instance).
 */
async function getCooldownPlaceIds(citySlug: string): Promise<Set<string>> {
  try {
    const { rows } = await db.query<{ place_id: string }>(
      `SELECT DISTINCT place_id::text FROM now_impressions
       WHERE city = lower($1) AND created_at > now() - ($2 || ' hours')::interval`,
      [citySlug, COOLDOWN_HOURS],
    )
    return new Set(rows.map((r) => r.place_id))
  } catch {
    // DB error → return empty set (don't block recommendations)
    return new Set()
  }
}

// recordPlaceCooldown is no longer needed — trackImpression already writes to now_impressions

// ─── Schemas ─────────────────────────────────────────────────────────────────

const nowQuerySchema = z.object({
  city:      z.string().min(1).optional(),
  locale:    z.string().min(2).max(5).default('en'),
  lat:       z.coerce.number().min(-90).max(90).optional(),
  lon:       z.coerce.number().min(-180).max(180).optional(),
  interests: z.string().optional(),
  style:     z.string().optional(),
  debug:     z.enum(['true', 'false', '1', '0']).optional(),
})

const refreshBodySchema = z.object({
  city:      z.string().min(1).optional(),
  locale:    z.string().min(2).max(5).default('en'),
  lat:       z.coerce.number().min(-90).max(90).optional(),
  lon:       z.coerce.number().min(-180).max(180).optional(),
  interests: z.array(z.string()).optional(),
  style:     z.string().optional(),
})

const dismissBodySchema = z.object({
  city:      z.string().min(1).optional(),
  locale:    z.string().min(2).max(5).default('en'),
  lat:       z.coerce.number().min(-90).max(90).optional(),
  lon:       z.coerce.number().min(-180).max(180).optional(),
  interests: z.array(z.string()).optional(),
  style:     z.string().optional(),
  limit:     z.coerce.number().int().min(1).max(5).default(3),
})

const clickBodySchema = z.object({
  place_id: z.string().uuid(),
  city:     z.string().optional(),
})

// ─── DTO ─────────────────────────────────────────────────────────────────────

interface NowRecommendationDTO {
  place: {
    id: string
    slug: string
    name: string
    city: string
    heroImage: { bucket: string | null; path: string | null }
    shortDescription: string | null
    category: string
    cuisineType: string | null
    subcategory: string | null
    neighborhood: string | null
    distance: number | null
    /** Minutes on foot at 80 m/min, when we know where the user is. */
    walkMinutes: number | null
    /** "HH:MM" the place stops serving today, when we hold its hours. */
    closesAt: string | null
    // Contact / booking fields — used by mobile reservation button
    bookingUrl: string | null
    websiteUrl: string | null
    phone: string | null
    googleMapsUrl: string | null
  }
  isSponsored: boolean
  title: string       // max 60 chars — short contextual headline
  subtitle: string    // max 100 chars — editorial one-liner
  explanation: string // kept for backward compat
  context: {
    time_of_day: NowTimeOfDay
    current_time: string              // "15:17" — HH:MM in server timezone
    weather: WeatherCondition | null
    weather_icon: string | null       // "sun" | "cloud" | "rain" — normalized for icon lookup
    moment: string | null
    moment_label: string | null
    reason_tags: string[]
  }
  /** Debug info — only present when ?debug=true */
  _debug?: {
    weights_used: ScoringWeights
    score_breakdown: Record<string, unknown>
    total_score: number
    segment: string
    experiment_variant: string | null
    candidates_count: number
    time_window: NowTimeOfDay
    context_tags: string[]
    best_tag: string | null
  }
}

// ─── Weight resolution (combines all systems) ────────────────────────────────

async function resolveEffectiveWeights(
  sessionId: string,
  citySlug: string,
  segment: UserSegment,
): Promise<{ weights: ScoringWeights; experimentVariant: string | null }> {
  // 1. Check A/B experiment
  const experiment = await resolveExperiment(sessionId, citySlug)
  if (experiment?.weights) {
    return {
      weights: experiment.weights,
      experimentVariant: `${experiment.experimentId}:${experiment.variant}`,
    }
  }

  // 2. Resolve base weights (DB with city/segment overrides + auto-optimization delta)
  const base = await resolveWeights(citySlug, segment)

  // 3. Apply segment-specific overrides
  const segOverrides = getSegmentWeightOverrides(segment)
  if (segOverrides) {
    const merged = { ...base, ...segOverrides }
    // Re-normalize
    const sum = Object.values(merged).reduce((s, v) => s + v, 0)
    const weights = Object.fromEntries(
      Object.entries(merged).map(([k, v]) => [k, Math.round((v / sum) * 1000) / 1000]),
    ) as unknown as ScoringWeights
    return {
      weights,
      experimentVariant: experiment ? `${experiment.experimentId}:${experiment.variant}` : null,
    }
  }

  return {
    weights: base,
    experimentVariant: experiment ? `${experiment.experimentId}:${experiment.variant}` : null,
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Normalize weather condition to a simple icon name for the mobile client */
function weatherToIcon(weather: WeatherCondition | null | undefined): string | null {
  if (!weather) return null
  switch (weather) {
    case 'sunny': return 'sun'
    case 'hot':   return 'sun'
    case 'cloudy': return 'cloud'
    case 'cold':  return 'cloud'
    case 'rainy': return 'rain'
    default:      return null
  }
}

/** Format current time as HH:MM in the city's local timezone */
function formatCurrentTime(citySlug?: string): string {
  const tz = (citySlug && CITY_TIMEZONES[citySlug]) || 'Europe/Lisbon'
  const now = new Date()
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: tz,
  }).formatToParts(now)
  const h = parts.find(p => p.type === 'hour')?.value ?? '00'
  const m = parts.find(p => p.type === 'minute')?.value ?? '00'
  return `${h}:${m}`
}

/**
 * Walking minutes from a straight-line distance, at 80 m/min.
 *
 * Deliberately coarse. The point is not routing accuracy, it is turning an
 * abstract "1.2 km" into "15 min a pie", which is the form a person actually
 * decides on. Anything beyond half an hour on foot stops being a nudge and
 * becomes a different kind of trip, so we return null and let the card say
 * nothing rather than something discouraging.
 */
function walkMinutes(distanceMeters: number | null): number | null {
  if (distanceMeters == null || distanceMeters <= 0) return null
  const minutes = Math.round(distanceMeters / 80)
  if (minutes < 1) return 1
  return minutes <= 30 ? minutes : null
}

/** Extract neighborhood/zone from address_line — only returns known neighborhood names */
function extractNeighborhood(addressLine: string | null | undefined): string | null {
  if (!addressLine) return null
  const upper = addressLine.toUpperCase()

  // Known neighborhoods / zones — match against address
  const NEIGHBORHOODS: Record<string, string> = {
    'CHIADO': 'Chiado', 'BAIRRO ALTO': 'Bairro Alto', 'PRÍNCIPE REAL': 'Príncipe Real',
    'PRINCIPE REAL': 'Príncipe Real', 'ALFAMA': 'Alfama', 'BAIXA': 'Baixa',
    'BELÉM': 'Belém', 'BELEM': 'Belém', 'SANTOS': 'Santos', 'LAPA': 'Lapa',
    'ALCÂNTARA': 'Alcântara', 'ALCANTARA': 'Alcântara', 'ESTRELA': 'Estrela',
    'PARQUE DAS NAÇÕES': 'Parque das Nações', 'PARQUE DAS NACOES': 'Parque das Nações',
    'AVENIDA DA LIBERDADE': 'Av. Liberdade', 'AV. LIBERDADE': 'Av. Liberdade',
    'AV. DA LIBERDADE': 'Av. Liberdade',
    'CASCAIS': 'Cascais', 'ESTORIL': 'Estoril', 'SINTRA': 'Sintra',
    'GUINCHO': 'Guincho', 'CARCAVELOS': 'Carcavelos',
    // Porto
    'RIBEIRA': 'Ribeira', 'CEDOFEITA': 'Cedofeita', 'FÓRUM': 'Fórum',
    'BOAVISTA': 'Boavista', 'FOZ': 'Foz', 'MATOSINHOS': 'Matosinhos',
    'GAIA': 'Vila Nova de Gaia', 'VILA NOVA DE GAIA': 'Vila Nova de Gaia',
    'ALIADOS': 'Aliados', 'CLÉRIGOS': 'Clérigos', 'CLERIGOS': 'Clérigos',
    'BOLHÃO': 'Bolhão', 'BOLHAO': 'Bolhão', 'SÉ': 'Sé',
    // Algarve
    'VILAMOURA': 'Vilamoura', 'ALBUFEIRA': 'Albufeira', 'LAGOS': 'Lagos',
    'PORTIMÃO': 'Portimão', 'PORTIMAO': 'Portimão', 'FARO': 'Faro',
    'TAVIRA': 'Tavira', 'LOULÉ': 'Loulé', 'LOULE': 'Loulé',
    'ALMANCIL': 'Almancil', 'CARVOEIRO': 'Carvoeiro', 'QUINTA DO LAGO': 'Quinta do Lago',
    'VALE DO LOBO': 'Vale do Lobo',
    // Madeira
    'FUNCHAL': 'Funchal', 'CÂMARA DE LOBOS': 'Câmara de Lobos', 'CAMARA DE LOBOS': 'Câmara de Lobos',
    'CALHETA': 'Calheta', 'PORTO MONIZ': 'Porto Moniz', 'SANTA CRUZ': 'Santa Cruz',
    'MACHICO': 'Machico', 'PONTA DO SOL': 'Ponta do Sol',
  }

  for (const [key, label] of Object.entries(NEIGHBORHOODS)) {
    if (upper.includes(key)) return label
  }
  return null
}

function buildNowDTO(
  result: ScoredCandidate,
  timeOfDay: NowTimeOfDay,
  weather: WeatherCondition | undefined,
  locale: string,
  citySlug?: string,
  cityName?: string,
): NowRecommendationDTO {
  const { place, bestTag, isSponsored } = result
  const city = cityName ?? place.city_name
  const explanation = buildExplanation(bestTag, timeOfDay, weather, place.distance_meters, locale, place.place_type)

  // Extract detail fields (available on NowScoredPlace but not on UnifiedCandidate)
  const raw = place as any
  const cuisineTypes: string[] | null = raw.cuisine_types ?? null
  // The editor's subcategory first: the automatic one is derived from the type
  // and knows nothing finer than "restaurantes" or "lojas-locais".
  const subcategory: string | null = raw.primary_subcategory ?? raw.classification_subcategory ?? null
  const addressLine: string | null = raw.address_line ?? null

  return {
    place: {
      id: place.id,
      slug: place.slug,
      name: place.name,
      city,
      heroImage: { bucket: place.hero_bucket, path: place.hero_path },
      shortDescription: place.short_description ?? place.editorial_summary ?? null,
      category: place.place_type,
      cuisineType: cuisineTypes?.[0] ?? null,
      subcategory,
      neighborhood: extractNeighborhood(addressLine),
      distance: place.distance_meters ? Math.round(place.distance_meters) : null,
      walkMinutes: walkMinutes(place.distance_meters),
      // Also read off `raw`: the unified candidate path doesn't carry it.
      // On a national closure day the weekly hours are not to be trusted.
      closesAt: isMajorClosureDay(cityTimezone(place.city_slug)) ? null : raw.closes_at_today ?? null,
      bookingUrl: place.booking_url ?? place.website_url ?? null,
      websiteUrl: place.website_url ?? null,
      phone: place.phone ?? null,
      googleMapsUrl: place.google_maps_url ?? null,
    },
    isSponsored,
    title: buildTitle(bestTag, timeOfDay, city, locale, place.place_type),
    subtitle: buildSubtitle(bestTag, timeOfDay, locale, place.place_type),
    explanation,
    context: {
      time_of_day: timeOfDay,
      current_time: formatCurrentTime(citySlug),
      weather: weather ?? null,
      weather_icon: weatherToIcon(weather),
      // Backwards compat: 'moment' maps from bestTag, 'tag' is the new field
      moment: bestTag,
      moment_label: bestTag ? getTagLabel(bestTag, locale) : null,
      reason_tags: buildReasonTags(bestTag, timeOfDay, weather, place.distance_meters),
    },
  }
}

async function resolveNow(
  cityParam: string | undefined,
  locale: string,
  lat: number | undefined,
  lon: number | undefined,
  excludeIds: Set<string>,
  weights: ScoringWeights,
  userInterests?: string[],
  userStyle?: string,
): Promise<{
  city: { slug: string; name: string }
  timeOfDay: NowTimeOfDay
  weather: WeatherCondition | undefined
  ranked: ScoredCandidate[]
  candidates: NowScoredPlace[]
  fellBack: boolean
}> {
  let city: { slug: string; name: string }
  if (cityParam) {
    city = (await getConciergeCity(cityParam, locale)) ?? (await getDefaultConciergeCity(locale))
  } else {
    city = await getDefaultConciergeCity(locale)
  }

  const timeOfDay = getNowTimeOfDay(new Date(), city.slug)

  // Weather resolution — works with or without coordinates (falls back to city-based)
  const weatherResult = await resolveWeather(lat, lon, city.slug)
  const weather = weatherResult?.condition

  let paidPlaceIds = new Set<string>()
  try {
    const ids = await getActiveVisibilityPlaceIdsByCity('now', city.slug, 20)
    paidPlaceIds = new Set(ids)
  } catch (err) {
    console.warn('[NOW] Failed to load paid placements — continuing without', { err, city: city.slug })
  }

  // Coordinates are OPTIONAL — NOW works without them
  let candidates = await getNowCandidates(city.slug, locale, CANDIDATE_LIMIT, timeOfDay, lat, lon, CITY_TIMEZONES[city.slug])

  // 1 January, Easter Sunday, 1 May, 25 December: the weekly hours say "open"
  // about places that are shut. Suggest nature, beaches and hotels instead,
  // as long as there are some that fit this time of day. Paid placements stay.
  if (isMajorClosureDay(cityTimezone(city.slug))) {
    const safe = candidates.filter((c) => paidPlaceIds.has(c.id) || isSafeOnClosureDay(c))
    const usable = rankCandidates(safe, {
      timeOfDay, weather, paidPlaceIds, excludeIds: new Set(), weights, surface: 'now',
    })
    if (usable.length > 0) candidates = safe
  }

  // Merge city-level cooldown into exclude set (6-hour same-place prevention)
  const cooldownIds = await getCooldownPlaceIds(city.slug)
  const allExcludeIds = new Set([...excludeIds, ...cooldownIds])

  const ctx: ScoringContext = {
    timeOfDay, weather, paidPlaceIds, excludeIds: allExcludeIds, weights, surface: 'now',
    userInterests, userStyle,
  }

  // Score → diversity → select top 3
  let scored = rankCandidates(candidates, ctx)
  scored = applyDiversityRules(scored)
  let ranked = selectTopN(scored, 3)

  // Safety net 1: if cooldown excluded ALL candidates, retry without cooldown.
  if (ranked.length === 0 && cooldownIds.size > 0) {
    const retryCtx: ScoringContext = {
      timeOfDay, weather, paidPlaceIds, excludeIds, weights, surface: 'now',
      userInterests, userStyle,
    }
    let retryScored = rankCandidates(candidates, retryCtx)
    retryScored = applyDiversityRules(retryScored)
    ranked = selectTopN(retryScored, 3)
  }

  // Safety net 2: if the strict pool is still empty (e.g. no tagged places
  // for this city OR all of them are closed right now), fall back to the
  // emergency query that drops the tag requirement AND the opening-hours
  // filter. We'd rather suggest a featured place than leave the NOW slot
  // empty — that was the production "5 Oceanos" / "no suggestions" bug.
  let fellBack = false
  if (ranked.length === 0) {
    const emergencyCandidates = await getNowCandidates(
      city.slug, locale, CANDIDATE_LIMIT, timeOfDay, lat, lon, CITY_TIMEZONES[city.slug],
      true,
    )
    if (emergencyCandidates.length > 0) {
      fellBack = true
      candidates = emergencyCandidates
      const emergencyCtx: ScoringContext = {
        timeOfDay, weather, paidPlaceIds, excludeIds: new Set(),
        weights, surface: 'now', userInterests, userStyle,
      }
      const emergencyScored = rankCandidates(emergencyCandidates, emergencyCtx)
      // Skip diversity rules on emergency path — pool may be tiny.
      ranked = selectTopN(emergencyScored, 3)
    }
  }

  return { city, timeOfDay, weather, ranked, candidates, fellBack }
}

/**
 * Score a specific place by ID from the candidate pool (no top-3 random selection).
 * Used for cycling — we know exactly which place we want.
 */
async function scorePlaceById(
  placeId: string,
  cityParam: string | undefined,
  locale: string,
  lat: number | undefined,
  lon: number | undefined,
  weights: ScoringWeights,
): Promise<{ result: ScoredCandidate; weather: WeatherCondition | undefined; timeOfDay: NowTimeOfDay; city: { slug: string; name: string } } | null> {
  let city: { slug: string; name: string }
  if (cityParam) {
    city = (await getConciergeCity(cityParam, locale)) ?? (await getDefaultConciergeCity(locale))
  } else {
    city = await getDefaultConciergeCity(locale)
  }

  const timeOfDay = getNowTimeOfDay(new Date(), city.slug)
  const weatherResult = await resolveWeather(lat, lon, city.slug)
  const weather = weatherResult?.condition

  let paidPlaceIds = new Set<string>()
  try {
    const ids = await getActiveVisibilityPlaceIdsByCity('now', city.slug, 20)
    paidPlaceIds = new Set(ids)
  } catch (err) {
    console.warn('[NOW/refresh] Failed to load paid placements', { err, city: city.slug })
  }

  const candidates = await getNowCandidates(city.slug, locale, CANDIDATE_LIMIT, timeOfDay, lat, lon, CITY_TIMEZONES[city.slug])
  const target = candidates.find((c) => c.id === placeId)
  if (!target) return null

  const ctx: ScoringContext = {
    timeOfDay, weather, paidPlaceIds, excludeIds: new Set(), weights, surface: 'now',
  }
  const result = scoreCandidate(target, ctx)

  return { result, weather, timeOfDay, city }
}

// ─── Routes ──────────────────────────────────────────────────────────────────

export async function nowRoutes(app: FastifyInstance) {

  // ── GET /concierge/now ─────────────────────────────────────────────────────

  app.get('/concierge/now', async (request, reply) => {
    const { city: cityParam, locale: rawLocale, lat, lon, interests: rawInterests, style, debug } =
      nowQuerySchema.parse(request.query)
    const locale = normalizeLocale(rawLocale)

    const isDebug = debug === 'true' || debug === '1'

    const profile: OnboardingProfile = {
      interests: parseInterests(rawInterests),
      style: style ?? undefined,
    }

    const sessionId = (request.headers['x-session-id'] as string) ?? 'anonymous'
    const userId = (request.headers['x-user-id'] as string) ?? null
    const session = getSession(`now:${sessionId}`)

    // Resolve user segment
    const segment = await resolveSegment(userId, profile)

    // Resolve city first (needed for experiment lookup)
    let city: { slug: string; name: string }
    if (cityParam) {
      const resolved = await getConciergeCity(cityParam, locale)
      if (!resolved) {
        request.log.warn({ requestedCity: cityParam }, '[NOW] City slug not found in destinations — falling back to default')
      }
      city = resolved ?? (await getDefaultConciergeCity(locale))
    } else {
      city = await getDefaultConciergeCity(locale)
    }

    // Resolve effective weights (DB + segment + experiment)
    const { weights, experimentVariant } = await resolveEffectiveWeights(
      sessionId, city.slug, segment,
    )

    const timeOfDay = getNowTimeOfDay(new Date(), city.slug)

    // Reset slot history if time window or city changed
    ensureSlotContext(session, timeOfDay, city.slug)

    const { weather, ranked, candidates, fellBack } = await resolveNow(
      cityParam, locale, lat, lon, session.shownPlaceIds, weights,
      profile.interests, profile.style,
    )

    session.lastContext = { timeOfDay, weather, citySlug: city.slug }

    // ── Low-pool diagnostic ──────────────────────────────────────────────
    // Surface signal even when we DID return a result, so we can spot the
    // "5 Oceanos only" pattern in production logs before users complain.
    if (candidates.length < 3 || fellBack) {
      const placeTypeCounts: Record<string, number> = {}
      for (const c of candidates) {
        placeTypeCounts[c.place_type] = (placeTypeCounts[c.place_type] ?? 0) + 1
      }
      const taggedCandidates = candidates.filter((c) => c.context_tag_slugs.length > 0)
      request.log.warn({
        resolvedCity: city.slug,
        requestedCity: cityParam,
        timeOfDay,
        totalCandidates: candidates.length,
        rankedCount: ranked.length,
        placeTypeCounts,
        withEditorialOrAutoTags: taggedCandidates.length,
        sessionExcluded: session.shownPlaceIds.size,
        fellBack,
      }, '[NOW] Low candidate pool — diagnostic breakdown')
    }

    if (ranked.length === 0) {
      // True last resort: not even the emergency fallback found anything for
      // this city. Almost always means the destination has zero published
      // places with a hero image. Surface the existing empty-state copy so
      // the client renders its editorial fallback card.
      const localeFamily = locale.split('-')[0]
      return reply.send({
        place: null,
        explanation: localeFamily === 'pt'
          ? 'Ainda não temos sugestões para este momento. Explore o Concierge!'
          : localeFamily === 'es'
            ? 'Aún no tenemos sugerencias para este momento. Prueba el Concierge.'
            : 'No suggestions for this moment yet. Try the Concierge!',
        context: {
          time_of_day: timeOfDay,
          current_time: formatCurrentTime(city.slug),
          weather: weather ?? null,
          weather_icon: weatherToIcon(weather),
          moment: null,
          moment_label: null,
          reason_tags: [],
        },
      })
    }

    const top = ranked[0]
    session.shownPlaceIds.add(top.place.id)
    if (!session.slotHistory.includes(top.place.id)) {
      session.slotHistory.push(top.place.id)
    }

    // Track impression (fire-and-forget)
    trackImpression({
      sessionId,
      userId,
      placeId: top.place.id,
      city: city.slug,
      context: {
        time_of_day: timeOfDay,
        weather: weather ?? null,
        moment: top.bestTag,
        segment,
        experiment_variant: experimentVariant,
      },
      weightsUsed: weights,
    })

    // Frequency capping: record exposure
    recordExposure(sessionId, top.place.id)

    const dto = buildNowDTO(top, timeOfDay, weather, locale, city.slug, city.name)

    // Attach debug info if requested
    if (isDebug) {
      dto._debug = {
        weights_used: weights,
        score_breakdown: top.breakdown as unknown as Record<string, unknown>,
        total_score: Math.round(top.totalScore * 100) / 100,
        segment,
        experiment_variant: experimentVariant,
        candidates_count: ranked.length,
        time_window: timeOfDay,
        context_tags: top.place.context_tag_slugs,
        best_tag: top.bestTag,
      }
    }

    return reply.send(dto)
  })

  // ── POST /concierge/now/refresh ────────────────────────────────────────────

  app.post('/concierge/now/refresh', async (request, reply) => {
    const { city: cityParam, locale: rawLocale, lat, lon, interests, style } =
      refreshBodySchema.parse(request.body)
    const locale = normalizeLocale(rawLocale)

    const profile: OnboardingProfile = {
      interests: interests?.length ? interests : undefined,
      style: style ?? undefined,
    }

    const sessionId = (request.headers['x-session-id'] as string) ?? 'anonymous'
    const userId = (request.headers['x-user-id'] as string) ?? null
    const session = getSession(`now:${sessionId}`)

    const segment = await resolveSegment(userId, profile)

    let city: { slug: string; name: string }
    if (cityParam) {
      city = (await getConciergeCity(cityParam, locale)) ?? (await getDefaultConciergeCity(locale))
    } else {
      city = await getDefaultConciergeCity(locale)
    }

    const timeOfDay = getNowTimeOfDay(new Date(), city.slug)

    // Reset slot history if time window or city changed
    ensureSlotContext(session, timeOfDay, city.slug)

    const { weights, experimentVariant } = await resolveEffectiveWeights(
      sessionId, city.slug, segment,
    )

    // ── If we already have MAX_OPTIONS_PER_SLOT in history, cycle through them ──
    if (session.slotHistory.length >= MAX_OPTIONS_PER_SLOT) {
      const lastShownId = [...session.shownPlaceIds].pop()
      const lastIndex = lastShownId ? session.slotHistory.indexOf(lastShownId) : -1
      const nextIndex = (lastIndex + 1) % session.slotHistory.length
      const nextPlaceId = session.slotHistory[nextIndex]

      // Score the specific place directly (no random top-3 selection)
      const scored = await scorePlaceById(nextPlaceId, cityParam, locale, lat, lon, weights)

      if (scored) {
        session.shownPlaceIds.clear()
        session.shownPlaceIds.add(nextPlaceId)

        trackImpression({
          sessionId, userId, placeId: nextPlaceId, city: city.slug,
          context: { time_of_day: timeOfDay, weather: scored.weather ?? null, moment: scored.result.bestTag, segment, experiment_variant: experimentVariant },
          weightsUsed: weights,
        })

        return reply.send(buildNowDTO(scored.result, timeOfDay, scored.weather, locale, city.slug, city.name))
      }
      // Place no longer valid (time window changed, unpublished, etc.) — fall through
    }

    // ── Normal flow: show next unseen option (up to MAX_OPTIONS_PER_SLOT) ──
    const { weather, ranked } = await resolveNow(
      cityParam, locale, lat, lon, session.shownPlaceIds, weights,
      profile.interests, profile.style,
    )

    session.lastContext = { timeOfDay, weather, citySlug: city.slug }

    if (ranked.length === 0) {
      // All candidates exhausted but haven't filled 3 slots — cycle what we have
      if (session.slotHistory.length > 0) {
        const lastShownId = [...session.shownPlaceIds].pop()
        const lastIndex = lastShownId ? session.slotHistory.indexOf(lastShownId) : -1
        const nextIndex = (lastIndex + 1) % session.slotHistory.length
        const nextPlaceId = session.slotHistory[nextIndex]

        const scored = await scorePlaceById(nextPlaceId, cityParam, locale, lat, lon, weights)

        if (scored) {
          session.shownPlaceIds.clear()
          session.shownPlaceIds.add(nextPlaceId)

          trackImpression({
            sessionId, userId, placeId: nextPlaceId, city: city.slug,
            context: { time_of_day: timeOfDay, weather: scored.weather ?? null, moment: scored.result.bestTag, segment, experiment_variant: experimentVariant },
            weightsUsed: weights,
          })

          return reply.send(buildNowDTO(scored.result, timeOfDay, scored.weather, locale, city.slug, city.name))
        }
      }

      // Truly no candidates at all
      const localeFamily = locale.split('-')[0]
      return reply.send({
        place: null,
        explanation: localeFamily === 'pt'
          ? 'Sem mais opções por agora. Experimente o Concierge!'
          : localeFamily === 'es'
            ? 'No hay más opciones por ahora. Prueba el Concierge.'
            : 'No more options right now. Try the Concierge!',
        context: {
          time_of_day: timeOfDay,
          current_time: formatCurrentTime(city.slug),
          weather: weather ?? null,
          weather_icon: weatherToIcon(weather),
          moment: null,
          moment_label: null,
          reason_tags: [],
        },
      })
    }

    const top = ranked[0]
    session.shownPlaceIds.add(top.place.id)
    if (!session.slotHistory.includes(top.place.id)) {
      session.slotHistory.push(top.place.id)
    }

    trackImpression({
      sessionId, userId, placeId: top.place.id, city: city.slug,
      context: { time_of_day: timeOfDay, weather: weather ?? null, moment: top.bestTag, segment, experiment_variant: experimentVariant },
      weightsUsed: weights,
    })

    return reply.send(buildNowDTO(top, timeOfDay, weather, locale, city.slug, city.name))
  })

  // ── POST /concierge/now/dismiss ───────────────────────────────────────��────

  app.post('/concierge/now/dismiss', async (request, reply) => {
    const { city: cityParam, locale: rawLocale, lat, lon, interests, style, limit } =
      dismissBodySchema.parse(request.body)
    const locale = normalizeLocale(rawLocale)

    const profile: OnboardingProfile = {
      interests: interests?.length ? interests : undefined,
      style: style ?? undefined,
    }

    const sessionId = (request.headers['x-session-id'] as string) ?? 'anonymous'
    const userId = (request.headers['x-user-id'] as string) ?? null
    const session = getSession(`now:${sessionId}`)
    const segment = await resolveSegment(userId, profile)

    let city: { slug: string; name: string }
    if (cityParam) {
      city = (await getConciergeCity(cityParam, locale)) ?? (await getDefaultConciergeCity(locale))
    } else {
      city = await getDefaultConciergeCity(locale)
    }

    const { weights } = await resolveEffectiveWeights(sessionId, city.slug, segment)

    const { timeOfDay, weather, ranked } = await resolveNow(
      cityParam, locale, lat, lon, session.shownPlaceIds, weights,
      profile.interests, profile.style,
    )

    const alternatives = ranked.slice(0, limit)
    const inferredMoment = alternatives.length > 0 ? alternatives[0].bestTag : null

    // Track concierge opened from NOW (fire-and-forget)
    trackImpression({
      sessionId,
      userId,
      placeId: alternatives[0]?.place.id ?? 'none',
      city: city.slug,
      context: {
        time_of_day: timeOfDay,
        weather: weather ?? null,
        moment: inferredMoment,
        segment,
        experiment_variant: null,
      },
      weightsUsed: null,
    })

    return reply.send({
      city,
      source: 'now' as const,
      context: {
        time_of_day: timeOfDay,
        weather: weather ?? null,
        weather_icon: weatherToIcon(weather),
        moment: inferredMoment,
        moment_label: inferredMoment ? getTagLabel(inferredMoment, locale) : null,
      },
      context_summary: buildContextSummary(inferredMoment, timeOfDay, locale),
      recommendations: alternatives.map((r) => ({
        id: r.place.id,
        slug: r.place.slug,
        name: r.place.name,
        city: r.place.city_name,
        heroImage: { bucket: r.place.hero_bucket, path: r.place.hero_path },
        shortDescription: r.place.short_description ?? r.place.editorial_summary ?? null,
        category: r.place.place_type,
        distance: r.place.distance_meters ? Math.round(r.place.distance_meters) : null,
        bookingUrl: r.place.booking_url ?? r.place.website_url ?? null,
      })),
    })
  })

  // ── POST /concierge/now/click ───────────────────────────────────────��──────
  //
  // Track a click on a NOW recommendation. Called by the mobile client.

  app.post('/concierge/now/click', async (request, reply) => {
    const { place_id, city } = clickBodySchema.parse(request.body)
    const sessionId = (request.headers['x-session-id'] as string) ?? null
    const userId = (request.headers['x-user-id'] as string) ?? null

    await trackClick({ sessionId, userId, placeId: place_id, city: city ?? null })

    return reply.status(204).send()
  })

  // ── GET /concierge/now/metrics ─────────────────────────────────────────────
  //
  // Admin endpoint for NOW performance metrics. Dashboard auth required.

  app.get('/concierge/now/metrics', { preHandler: [authenticateDashboardUser] }, async (request, reply) => {
    const schema = z.object({
      city: z.string().optional(),
      days: z.coerce.number().int().min(1).max(90).default(7),
      experiment_id: z.string().uuid().optional(),
    })
    const { city, days, experiment_id } = schema.parse(request.query)

    if (experiment_id) {
      const metrics = await getExperimentMetrics(experiment_id, days)
      return reply.send(metrics ?? { error: 'Experiment not found' })
    }

    const metrics = await getNowPerformanceMetrics(city, days)
    return reply.send(metrics)
  })

  // ── POST /concierge/now/optimize ───────────────────────────────────────────
  //
  // Manually trigger auto-optimization. Writes scoring_weight_adjustments, so
  // it is restricted to super admins.

  app.post('/concierge/now/optimize', { preHandler: [requireSuperAdmin] }, async (request, reply) => {
    const schema = z.object({
      city: z.string().optional(),
      days: z.coerce.number().int().min(1).max(30).default(7),
    })
    const { city, days } = schema.parse(request.body)

    const delta = await runAutoOptimization(city, days)

    if (!delta) {
      return reply.send({ status: 'no_change', reason: 'Insufficient data or no adjustment needed' })
    }

    return reply.send({ status: 'adjusted', delta })
  })
}
