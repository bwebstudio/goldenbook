// Search matching and ranking. Pure: no database, so the rules are testable.
//
// The previous search was `ILIKE '%q%'` over name and description. That found
// "bar" inside "emBARcarse", missed every restaurant whose text did not say
// "restaurant" (3 of 21 in Lisboa), and had no answer for a typo or for an
// accent left out.
//
// A query is split into words and every meaningful word has to match. For
// each word, in order of strength:
//   - what the place IS (subcategory, type, tags, cuisine), through CONCEPTS
//   - its name: whole word, then start of a word
//   - its area (address, city)
//   - its description, whole words or word starts only
// If nothing matches, the query is tried again allowing small typos.

export interface SearchablePlace {
  id: string
  name: string
  summary: string | null
  address: string | null
  city_slug: string
  city_name: string
  place_type: string
  category: string | null
  subcategories: string[]
  tags: string[]
  cuisines: string[]
  featured: boolean
}

// ─── Text ────────────────────────────────────────────────────────────────────

/** Lowercase, no accents, punctuation to spaces. */
export function normalize(text: string | null | undefined): string {
  return (text ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`´]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const words = (text: string | null | undefined): string[] => {
  const n = normalize(text)
  return n ? n.split(' ') : []
}

/** Words that carry no meaning on their own, in the three app languages. */
const STOPWORDS = new Set([
  'a', 'al', 'an', 'and', 'ao', 'as', 'at', 'best', 'buen', 'buena', 'buenos', 'cerca', 'com', 'con', 'da', 'das',
  'de', 'del', 'do', 'donde', 'dos', 'e', 'el', 'em', 'en', 'for', 'good', 'in', 'la', 'las', 'lo', 'los', 'me',
  'mejor', 'mejores', 'melhor', 'melhores', 'mi', 'na', 'near', 'no', 'nos', 'o', 'of', 'on', 'onde', 'os', 'para',
  'perto', 'por', 'que', 'sitio', 'sitios', 'the', 'to', 'un', 'una', 'um', 'uma', 'where', 'with', 'y',
])

// ─── Concepts ────────────────────────────────────────────────────────────────

interface Concept {
  /** Normalized words in es / pt / en that mean this. */
  terms: string[]
  subcategories?: string[]
  types?: string[]
  categories?: string[]
  tags?: string[]
  cuisines?: string[]
  /**
   * The words are specific enough that finding any of them in the name or the
   * description is a real match: "joyas" in a shop filed under local shops.
   * Not for broad ones, or every text mentioning a restaurant would be one.
   */
  text?: boolean
}

const CONCEPTS: Concept[] = [
  { terms: ['restaurante', 'restaurantes', 'restaurant', 'restaurants', 'comer', 'comida', 'eat', 'food'],
    subcategories: ['restaurantes', 'comida-tipica'], types: ['restaurant'] },
  { terms: ['almuerzo', 'almorzar', 'almoco', 'almocar', 'lunch'], tags: ['lunch'] },
  { terms: ['cena', 'cenar', 'jantar', 'dinner'], tags: ['dinner'] },
  { terms: ['brunch'], tags: ['brunch'], cuisines: ['brunch'], text: true },
  { terms: ['desayuno', 'desayunar', 'breakfast'], tags: ['brunch', 'coffee'] },
  { terms: ['cafe', 'cafes', 'coffee', 'cafeteria', 'cafeterias', 'cafetaria'], subcategories: ['cafes'], types: ['cafe'], tags: ['coffee'] },
  { terms: ['pasteleria', 'pastelerias', 'pastelaria', 'pastelarias', 'bakery', 'panaderia', 'padaria', 'pastry'],
    subcategories: ['pastelarias', 'cafes'], types: ['cafe'] },
  { terms: ['bar', 'bares', 'bars', 'copas', 'copos', 'pub', 'drinks', 'coctel', 'cocteles', 'cocktail', 'cocktails', 'coctelera', 'cocteleria'],
    subcategories: ['bares', 'wine-bars', 'vida-noturna'], types: ['bar'], tags: ['cocktails'] },
  { terms: ['noche', 'nocturna', 'noite', 'noturna', 'nightlife', 'fiesta', 'festa', 'party', 'discoteca', 'club'],
    subcategories: ['vida-noturna', 'bares'], tags: ['late-night'] },
  { terms: ['vino', 'vinos', 'vinho', 'vinhos', 'wine', 'wines', 'bodega', 'bodegas', 'adega', 'adegas', 'winery', 'wineries', 'cata', 'tasting'],
    subcategories: ['adegas', 'wine-bars'], text: true },
  { terms: ['hotel', 'hoteles', 'hotels', 'hoteis', 'alojamiento', 'alojamento', 'dormir', 'stay', 'resort', 'resorts'],
    subcategories: ['hoteis', 'boutique', 'resorts'], types: ['hotel'], categories: ['alojamento'] },
  { terms: ['playa', 'playas', 'praia', 'praias', 'beach', 'beaches'], subcategories: ['praias'], types: ['beach'] },
  { terms: ['mirador', 'miradores', 'miradouro', 'miradouros', 'viewpoint', 'viewpoints', 'vistas', 'views', 'panoramica'],
    subcategories: ['miradouros'], tags: ['viewpoint'] },
  { terms: ['parque', 'parques', 'park', 'parks', 'jardin', 'jardines', 'jardim', 'jardins', 'garden', 'gardens'],
    subcategories: ['parques', 'jardins'] },
  { terms: ['naturaleza', 'natureza', 'nature', 'senderismo', 'caminhada', 'caminhadas', 'hiking', 'outdoor'],
    categories: ['natureza-outdoor'], tags: ['nature'] },
  { terms: ['museo', 'museos', 'museu', 'museus', 'museum', 'museums'], subcategories: ['museus'], types: ['museum'] },
  { terms: ['galeria', 'galerias', 'gallery', 'galleries', 'arte', 'art'], subcategories: ['galerias'] },
  { terms: ['cultura', 'culture', 'monumento', 'monumentos', 'monument', 'monuments', 'historia', 'history', 'palacio', 'palacios', 'palace', 'castillo', 'castelo', 'castle'],
    categories: ['culture'] },
  { terms: ['tienda', 'tiendas', 'compras', 'loja', 'lojas', 'shop', 'shops', 'shopping', 'store', 'stores'],
    categories: ['retail'], types: ['shop'] },
  { terms: ['moda', 'ropa', 'roupa', 'fashion', 'clothes'], subcategories: ['moda'], text: true },
  { terms: ['joyeria', 'joyerias', 'joyas', 'joalharia', 'joalheiro', 'joalheria', 'joia', 'joias', 'joya', 'jewellery', 'jewelry', 'reloj', 'relojes', 'relogios', 'watches'],
    subcategories: ['joalharia', 'relojoaria'], text: true },
  { terms: ['recuerdos', 'souvenir', 'souvenirs', 'regalos', 'lembrancas', 'presentes', 'gifts'], subcategories: ['lembracas', 'artesanato'], text: true },
  { terms: ['spa', 'masaje', 'masajes', 'massagem', 'massage', 'bienestar', 'wellness', 'relax'],
    subcategories: ['bem-estar'], tags: ['wellness'] },
  { terms: ['tour', 'tours', 'excursion', 'excursiones', 'excursao', 'excursoes', 'actividades', 'atividades', 'activities', 'experiencias', 'experiences'],
    categories: ['experiences'] },
  { terms: ['rooftop', 'rooftops', 'azotea', 'azoteas'], tags: ['rooftop'] },
  { terms: ['terraza', 'terrazas', 'terrace', 'esplanada', 'esplanadas'], tags: ['terrace', 'rooftop'] },
  { terms: ['atardecer', 'sunset', 'entardecer'], tags: ['sunset'] },
  { terms: ['romantico', 'romantica', 'romantic', 'pareja', 'casal', 'couple'], tags: ['romantic'] },
  { terms: ['ninos', 'familia', 'family', 'kids', 'criancas', 'children'], tags: ['family'] },
  { terms: ['fado', 'musica', 'music', 'jazz', 'concierto', 'conciertos', 'concerto'], tags: ['live-music'], text: true },
  { terms: ['lluvia', 'chuva', 'rain', 'rainy'], tags: ['rainy-day'] },
  { terms: ['marisco', 'mariscos', 'pescado', 'peixe', 'seafood', 'fish', 'marisqueira'], cuisines: ['seafood'], text: true },
  { terms: ['sushi', 'japones', 'japonesa', 'japanese'], cuisines: ['japanese'], text: true },
  { terms: ['italiano', 'italiana', 'italian', 'pizza', 'pasta'], cuisines: ['italian'] },
  { terms: ['portugues', 'portuguesa', 'portuguese', 'tipico', 'tipica', 'traditional', 'tradicional'],
    subcategories: ['comida-tipica'], cuisines: ['portuguese'] },
  { terms: ['vegetariano', 'vegetariana', 'vegetarian', 'vegano', 'vegana', 'vegan'], cuisines: ['vegetarian', 'vegan'] },
  { terms: ['indio', 'india', 'indiano', 'indian'], cuisines: ['indian'] },
  { terms: ['chino', 'china', 'chines', 'chinese'], cuisines: ['chinese'] },
  { terms: ['carne', 'steak', 'steakhouse', 'parrilla', 'grill'], cuisines: ['steakhouse', 'barbecue'] },
  { terms: ['gourmet', 'michelin'], cuisines: ['fine-dining'], tags: ['fine-dining'] },
]

const CONCEPT_BY_TERM = new Map<string, Concept>()
for (const c of CONCEPTS) for (const t of c.terms) CONCEPT_BY_TERM.set(t, c)

function isConcept(place: SearchablePlace, c: Concept): boolean {
  return Boolean(
    c.types?.includes(place.place_type) ||
    (place.category && c.categories?.includes(place.category)) ||
    c.subcategories?.some((s) => place.subcategories.includes(s)) ||
    c.tags?.some((t) => place.tags.includes(t)) ||
    c.cuisines?.some((x) => place.cuisines.includes(x)),
  )
}

/** A place that IS the thing beats one merely tagged with it. */
function conceptScore(place: SearchablePlace, c: Concept): number {
  if (!isConcept(place, c)) return 0
  const core =
    c.types?.includes(place.place_type) ||
    c.subcategories?.some((s) => place.subcategories.includes(s)) ||
    c.cuisines?.some((x) => place.cuisines.includes(x))
  return core ? 90 : 65
}

// ─── Typos ───────────────────────────────────────────────────────────────────

/** Edit distance counting a swap of neighbours as one, capped at `max` + 1. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev2: number[] = []
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2] + 1)
      cur[j] = d
      if (d < best) best = d
    }
    if (best > max) return max + 1
    prev2 = prev
    prev = cur
  }
  return prev[b.length]
}

/** Typos tolerated for a word of this length. Short words get none. */
const typosAllowed = (len: number) => (len >= 8 ? 2 : len >= 5 ? 1 : 0)

const soundsLike = (a: string, b: string): boolean => {
  const max = typosAllowed(Math.min(a.length, b.length))
  // First letter must agree: "hitel" is hotel, but "motel" is not.
  return max > 0 && a[0] === b[0] && editDistance(a, b, max) <= max
}

function nearestConcept(token: string): Concept | undefined {
  for (const [term, c] of CONCEPT_BY_TERM) if (soundsLike(token, term)) return c
  return undefined
}

// ─── Scoring ─────────────────────────────────────────────────────────────────

/** `start` matches a word it begins, once it is long enough to mean something. */
const startsWord = (list: string[], token: string) => token.length >= 2 && list.some((w) => w.startsWith(token))

interface Indexed { place: SearchablePlace; name: string; nameWords: string[]; area: string[]; summary: string[] }

// Street numbers are not a place to look for: "111" is not an address search.
const areaWords = (text: string | null) => words(text).filter((w) => !/^\d+$/.test(w))

const index = (place: SearchablePlace): Indexed => ({
  place,
  name: normalize(place.name),
  nameWords: words(place.name),
  area: [...areaWords(place.address), ...words(place.city_name), ...words(place.city_slug)],
  summary: words(place.summary),
})

function scoreToken(p: Indexed, token: string, fuzzy: boolean): number {
  const concept = CONCEPT_BY_TERM.get(token) ?? (fuzzy ? nearestConcept(token) : undefined)

  let name = 0
  if (p.nameWords.includes(token)) name = 100
  else if (startsWord(p.nameWords, token)) name = 80
  else if (token.length >= 4 && p.name.includes(token)) name = 40
  else if (fuzzy && p.nameWords.some((w) => soundsLike(token, w))) name = 60

  if (concept) {
    // "hotel" asks for hotels. A bar with Hotel in its name still counts, but
    // below them, and a description that merely mentions the word does not.
    const is = conceptScore(p.place, concept)
    if (is > 0) return is + (name > 0 ? 8 : 0)
    if (name > 0) return name * 0.5
    return concept.text && concept.terms.some((t) => p.nameWords.includes(t) || p.summary.includes(t)) ? 45 : 0
  }

  if (name > 0) return name
  if (p.area.includes(token)) return 45
  if (token.length >= 4 && startsWord(p.area, token)) return 35
  if (fuzzy && p.area.some((w) => soundsLike(token, w))) return 30
  if (p.summary.includes(token)) return 30
  if (token.length >= 4 && startsWord(p.summary, token)) return 20
  return 0
}

function rankPass(places: Indexed[], query: string, tokens: string[], fuzzy: boolean) {
  const out: { place: SearchablePlace; score: number }[] = []
  for (const p of places) {
    let total = 0
    let all = true
    for (const t of tokens) {
      const s = scoreToken(p, t, fuzzy)
      if (s === 0) { all = false; break }
      total += s
    }
    // The whole query as the start of the name always counts, so "a vista" or
    // "o gaveto" work although "a" and "o" carry no meaning on their own.
    const phrase = query.length >= 3 && (p.name === query || p.name.startsWith(query + ' '))
    if (!all && !phrase) continue
    const score = (all ? total / tokens.length : 0) + (phrase ? 60 : 0) + (p.place.featured ? 3 : 0)
    out.push({ place: p.place, score })
  }
  // Stable sort: ties keep the order the catalogue came in.
  return out.sort((a, b) => b.score - a.score)
}

export function queryTokens(query: string): string[] {
  const all = words(query)
  const meaningful = all.filter((w) => !STOPWORDS.has(w))
  return meaningful.length > 0 ? meaningful : all
}

/**
 * Matches in `citySlug` and everywhere else, best first. Typos are only
 * considered when nothing matches exactly in any city: a name spelled right
 * that lives in Porto must not bring up lookalikes in Lisboa.
 */
export function searchPlaces<T extends SearchablePlace>(
  places: readonly T[], citySlug: string, query: string,
): { here: T[]; elsewhere: T[] } {
  const tokens = queryTokens(query)
  if (tokens.length === 0) return { here: [], elsewhere: [] }
  const indexed = places.map(index)
  const q = normalize(query)
  let hits = rankPass(indexed, q, tokens, false)
  if (hits.length === 0) hits = rankPass(indexed, q, tokens, true)
  const found = hits.map((h) => h.place as T)
  return {
    here: found.filter((p) => p.city_slug === citySlug),
    elsewhere: found.filter((p) => p.city_slug !== citySlug),
  }
}

/** True when every word of `query` starts a word in one of `texts`. */
export function matchesText(query: string, ...texts: (string | null | undefined)[]): boolean {
  const tokens = queryTokens(query)
  if (tokens.length === 0) return false
  const list = texts.flatMap(words)
  return tokens.every((t) => list.includes(t) || (t.length >= 3 && startsWord(list, t)))
}
