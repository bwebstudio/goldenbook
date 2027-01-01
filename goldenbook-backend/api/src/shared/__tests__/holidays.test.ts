import { describe, it, expect } from 'vitest'
import { easterSunday, isMajorClosureDay, isSafeOnClosureDay } from '../holidays'

describe('closure days', () => {
  it('computes Easter', () => {
    expect(easterSunday(2026)).toEqual([4, 5])
    expect(easterSunday(2027)).toEqual([3, 28])
    expect(easterSunday(2028)).toEqual([4, 16])
  })
  it('knows the four days, in local time', () => {
    const tz = 'Europe/Lisbon'
    for (const d of ['2027-01-01', '2027-03-28', '2027-05-01', '2027-12-25']) {
      expect(isMajorClosureDay(tz, new Date(`${d}T12:00:00Z`))).toBe(true)
    }
    expect(isMajorClosureDay(tz, new Date('2027-06-10T12:00:00Z'))).toBe(false)
    // 23:30 UTC on 30 April is already 1 May in Lisbon.
    expect(isMajorClosureDay(tz, new Date('2027-04-30T23:30:00Z'))).toBe(true)
  })
  it('keeps nature, beaches and hotels', () => {
    expect(isSafeOnClosureDay({ place_type: 'landmark', category_slugs: ['natureza-outdoor'] })).toBe(true)
    expect(isSafeOnClosureDay({ place_type: 'landmark', category_slugs: ['culture'] })).toBe(false)
    expect(isSafeOnClosureDay({ place_type: 'restaurant', category_slugs: ['gastronomy'] })).toBe(false)
  })
})
