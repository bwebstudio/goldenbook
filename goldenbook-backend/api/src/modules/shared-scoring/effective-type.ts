// What kind of place is this, really?
//
// places.place_type and the editorial primary category are set independently
// and drift apart. The place generator used to fall back to 'restaurant' for
// any Google type it did not know, so on 1 Jan 2027 the Now card suggested an
// antiques dealer and the company that runs the Sintra palaces for lunch.
//
// The category is what an editor chose on purpose; the type is often a
// default nobody touched. So when the two flatly contradict each other, the
// category wins. Compatible pairs are left exactly as they are.

import { EXCLUDED_TAGS_BY_TYPE } from './type-tags'

/** Same table as goldenbook-dashboard/lib/utils/category-check.ts. */
const COMPATIBLE_CATEGORIES: Record<string, readonly string[]> = {
  restaurant: ['gastronomy', 'experiences'],
  cafe:       ['gastronomy', 'experiences'],
  bar:        ['gastronomy', 'experiences'],
  hotel:      ['alojamento', 'experiences'],
  shop:       ['retail', 'experiences'],
  museum:     ['culture', 'natureza-outdoor', 'experiences'],
  landmark:   ['culture', 'natureza-outdoor', 'experiences'],
  beach:      ['natureza-outdoor'],
  venue:      ['culture', 'experiences'],
  transport:  ['mobilidade'],
}

const FOOD_TYPES = new Set(['restaurant', 'cafe', 'bar'])

/** Experiences that are never a restaurant, cafe or bar. */
const ACTIVITY_SUBCATEGORIES = new Set([
  'tours', 'bem-estar', 'desporto', 'desporto-aquatico', 'desporto-caminhadas',
  'desporto-equitacao', 'desporto-golf',
])

export function resolveEffectiveType(
  placeType: string,
  category: string | null | undefined,
  subcategory: string | null | undefined,
): string {
  // An estate agent is not somewhere to go, whatever type it was given.
  if (subcategory === 'imobiliario') return 'other'
  if (!category) return placeType

  if (category === 'experiences' && FOOD_TYPES.has(placeType) && subcategory && ACTIVITY_SUBCATEGORIES.has(subcategory)) {
    return 'activity'
  }

  const compatible = COMPATIBLE_CATEGORIES[placeType]
  // activity / other are broad enough that no category contradicts them.
  if (!compatible || compatible.includes(category)) return placeType

  switch (category) {
    case 'retail':
      return 'shop'
    case 'culture':
      return subcategory === 'museus' || subcategory === 'galerias' ? 'museum' : 'landmark'
    case 'natureza-outdoor':
      return subcategory === 'praias' ? 'beach' : 'landmark'
    case 'experiences':
      return 'activity'
    case 'alojamento':
      // A hotel's restaurant filed under the hotel is still a restaurant.
      return FOOD_TYPES.has(placeType) ? placeType : 'hotel'
    case 'gastronomy':
      if (subcategory === 'bares' || subcategory === 'wine-bars') return 'bar'
      if (subcategory === 'cafes' || subcategory === 'pastelarias') return 'cafe'
      return 'restaurant'
    case 'mobilidade':
      return 'transport'
    default:
      return placeType
  }
}

const FALLBACK_TAG: Record<string, string> = {
  shop: 'shopping', museum: 'culture', landmark: 'culture', activity: 'culture', beach: 'sunset',
}

/**
 * Context tags once the type has been corrected: drops the ones that came
 * with the wrong type (a shop tagged lunch and dinner) and makes sure the
 * place still has at least one that describes it.
 */
export function tagsForCorrectedType(type: string, tags: readonly string[]): string[] {
  const excluded = new Set(EXCLUDED_TAGS_BY_TYPE[type] ?? [])
  const kept = tags.filter((t) => !excluded.has(t))
  const own = FALLBACK_TAG[type]
  if (own && !kept.includes(own)) kept.push(own)
  return kept
}
