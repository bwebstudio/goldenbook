import { describe, expect, it } from 'vitest'
import { openNow } from '../categories.query'

const dinner = { has_hours: true, open_by_hours: true, place_type: 'restaurant', category_slugs: ['gastronomy'] }

describe('openNow', () => {
  it('follows the hours on a normal day', () => {
    expect(openNow(dinner, false)).toBe(true)
    expect(openNow({ ...dinner, open_by_hours: false }, false)).toBe(false)
  })
  it('is unknown without hours', () => {
    expect(openNow({ ...dinner, has_hours: false, open_by_hours: false }, false)).toBeNull()
  })
  it('on a closure day only trusts nature, beaches and hotels', () => {
    expect(openNow(dinner, true)).toBeNull()
    expect(openNow({ ...dinner, place_type: 'beach', category_slugs: ['natureza-outdoor'] }, true)).toBe(true)
  })
})
