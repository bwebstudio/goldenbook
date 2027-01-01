import { describe, it, expect } from 'vitest'
import { editDistance, matchesText, normalize, searchPlaces, type SearchablePlace } from '../search.rank'

const place = (id: string, over: Partial<SearchablePlace>): SearchablePlace => ({
  id, name: id, summary: null, address: null, city_slug: 'lisboa', city_name: 'Lisboa',
  place_type: 'restaurant', category: 'gastronomy', subcategories: ['restaurantes'],
  tags: [], cuisines: [], featured: false, ...over,
})

const places = [
  place('psml', { name: 'PARQUES DE SINTRA', summary: 'Embarcarse en un viaje', place_type: 'landmark', category: 'culture', subcategories: ['sitios-historicos'], address: 'Sintra' }),
  place('hotelbar', { name: 'Albatroz Hotel Bar', place_type: 'bar', subcategories: ['bares'] }),
  place('hotel', { name: 'Palácio Estoril', place_type: 'hotel', category: 'alojamento', subcategories: ['hoteis'] }),
  place('feitoria', { name: 'Feitoria', summary: 'En el hotel Altis', cuisines: ['fine-dining'] }),
  place('brunch', { name: 'Nicolau', place_type: 'cafe', subcategories: ['cafes'], tags: ['brunch'] }),
  place('sushi', { name: 'Kanazawa', cuisines: ['japanese'] }),
  place('antiques', { name: 'Isabel Antiguidades', summary: 'Un restaurante acogedor', place_type: 'shop', category: 'retail', subcategories: ['lojas-locais'] }),
  place('gaveto', { name: 'O Gaveto', city_slug: 'porto', city_name: 'Porto' }),
]
const ids = (q: string) => searchPlaces(places, 'lisboa', q).here.map((p) => p.id)

describe('searchPlaces', () => {
  it('finds restaurants by what they are, singular or plural', () => {
    expect(ids('restaurantes').sort()).toEqual(['feitoria', 'sushi'])
    expect(ids('restaurante').sort()).toEqual(['feitoria', 'sushi'])
  })
  it('does not match in the middle of a description word', () => {
    expect(ids('bar')).toEqual(['hotelbar'])
  })
  it('puts hotels above a bar with Hotel in its name, and ignores mentions', () => {
    expect(ids('hotel')).toEqual(['hotel', 'hotelbar'])
  })
  it('finds tags and cuisines', () => {
    expect(ids('brunch')).toEqual(['brunch'])
    expect(ids('sushi')).toEqual(['sushi'])
  })
  it('tolerates typos and missing accents', () => {
    expect(ids('hitel')[0]).toBe('hotel')
    expect(ids('feitorai')).toEqual(['feitoria'])
    expect(ids('palacio estoril')).toEqual(['hotel'])
  })
  it('understands filler words and combines an area with a type', () => {
    expect(ids('donde comer').sort()).toEqual(['feitoria', 'sushi'])
    expect(ids('sintra')).toEqual(['psml'])
    expect(ids('hotel en lisboa')[0]).toBe('hotel')
  })
  it('does not offer lookalikes when the name exists in another city', () => {
    const r = searchPlaces(places, 'lisboa', 'gaveto')
    expect(r.here).toEqual([])
    expect(r.elsewhere.map((p) => p.id)).toEqual(['gaveto'])
  })
  it('matches a name that starts with a filler word', () => {
    expect(searchPlaces(places, 'porto', 'o gaveto').here.map((p) => p.id)).toEqual(['gaveto'])
  })
  it('reads specific words in the text, whatever language was typed', () => {
    const shop = place('jeweller', { name: 'Elements', summary: 'Pasión por las joyas', place_type: 'shop', category: 'retail', subcategories: ['lojas-locais'] })
    expect(searchPlaces([shop], 'lisboa', 'jewellery').here).toHaveLength(1)
  })
  it('ignores street numbers', () => {
    const p = place('x', { name: 'Uva', address: 'Rua Direita 111' })
    expect(searchPlaces([p], 'lisboa', '111').here).toEqual([])
    expect(searchPlaces([p], 'lisboa', 'rua direita').here).toHaveLength(1)
  })
  it('returns nothing for noise', () => {
    for (const q of ['111', 'day', 'euphoria', '???']) expect(ids(q)).toEqual([])
  })
})

describe('helpers', () => {
  it('normalizes', () => expect(normalize(' Câmara  de LOBOS! ')).toBe('camara de lobos'))
  it('counts a swap as one edit', () => expect(editDistance('hotle', 'hotel', 2)).toBe(1))
  it('matches whole words or word starts', () => {
    expect(matchesText('bar', 'Embarcarse')).toBe(false)
    expect(matchesText('atard', 'Un atardecer')).toBe(true)
  })
})
