import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { suitableForPlan, type PlanCandidate } from '../plan.query'
import { buildPlan } from '../plan.service'

const TZ = 'Europe/Lisbon'

function place(id: string, over: Partial<PlanCandidate> = {}): PlanCandidate {
  return {
    id, slug: id, name: id, short_description: null,
    place_type: 'restaurant', primary_category: 'gastronomy', primary_subcategory: null,
    hero_bucket: null, hero_path: null, latitude: 38.7139, longitude: -9.1394,
    distance_meters: 0, closes_at_today: '23:30', popularity_score: 0, now_priority: 0,
    last_viewed_at: null, ...over,
  }
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id)

describe('suitableForPlan', () => {
  const shop = place('shop', { place_type: 'shop', primary_category: 'retail' })
  const dinner = place('dinner')

  it('leaves shops out of an evening, not out of an afternoon', () => {
    expect(ids(suitableForPlan([shop, dinner], 18, false))).toEqual(['dinner'])
    expect(ids(suitableForPlan([shop, dinner], 15, false))).toEqual(['shop', 'dinner'])
  })

  it('recognises a shop that was typed as something else', () => {
    const optician = place('optician', { primary_category: 'retail' })
    expect(suitableForPlan([optician], 18, false)).toEqual([])
  })

  it('leaves boat trips out of an evening and hotels out of any plan', () => {
    const boat = place('boat', { place_type: 'activity', primary_category: 'experiences' })
    const hotel = place('hotel', { place_type: 'hotel', primary_category: 'alojamento' })
    expect(ids(suitableForPlan([boat, hotel, dinner], 18, false))).toEqual(['dinner'])
    expect(ids(suitableForPlan([boat, hotel, dinner], 11, false))).toEqual(['boat', 'dinner'])
  })

  it('never includes errands', () => {
    const agency = place('agency', { place_type: 'activity', primary_category: 'experiences', primary_subcategory: 'imobiliario' })
    expect(suitableForPlan([agency], 12, false)).toEqual([])
  })

  it('does not trust restaurant hours on a closure day', () => {
    expect(suitableForPlan([dinner], 18, true)).toEqual([])
  })
})

describe('buildPlan variety', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2027-01-13T18:00:00Z')) })
  afterEach(() => { vi.useRealTimers() })

  it('accepts a restaurant and a bar, both gastronomy', () => {
    const plan = buildPlan([place('dinner'), place('drinks', { place_type: 'bar' })], 38.7139, -9.1394, TZ, 'lisboa')
    expect(plan?.stops).toHaveLength(2)
  })

  it('counts two pastry shops as the same stop, whatever their type', () => {
    const a = place('a', { primary_subcategory: 'cafes' })
    const b = place('b', { place_type: 'bar', primary_subcategory: 'pastelarias' })
    expect(buildPlan([a, b], 38.7139, -9.1394, TZ, 'lisboa')).toBeNull()
  })

  it('pairs dinner with a pub that was typed as a restaurant', () => {
    const pub = place('pub', { primary_subcategory: 'bares' })
    expect(buildPlan([place('dinner'), pub], 38.7139, -9.1394, TZ, 'lisboa')?.stops).toHaveLength(2)
  })

  it('still refuses two restaurants', () => {
    expect(buildPlan([place('one'), place('two')], 38.7139, -9.1394, TZ, 'lisboa')).toBeNull()
  })
})
