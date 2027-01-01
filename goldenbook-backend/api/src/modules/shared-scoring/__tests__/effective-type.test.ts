import { describe, it, expect } from 'vitest'
import { resolveEffectiveType, tagsForCorrectedType } from '../effective-type'

describe('resolveEffectiveType', () => {
  it.each([
    ['restaurant', 'retail', 'lojas-locais', 'shop'],
    ['restaurant', 'culture', 'sitios-historicos', 'landmark'],
    ['restaurant', 'culture', 'galerias', 'museum'],
    ['restaurant', 'experiences', 'tours', 'activity'],
    ['beach', 'experiences', 'experiencias-unicas', 'activity'],
    ['shop', 'retail', 'imobiliario', 'other'],
  ])('%s filed under %s/%s is a %s', (type, cat, sub, want) => {
    expect(resolveEffectiveType(type, cat, sub)).toBe(want)
  })
  it.each([
    ['restaurant', 'gastronomy', 'bares'],
    ['restaurant', 'alojamento', 'hoteis'],
    ['bar', 'experiences', 'vida-noturna'],
    ['hotel', 'experiences', 'experiencias-unicas'],
    ['activity', 'gastronomy', 'adegas'],
    ['restaurant', null, null],
  ])('leaves %s under %s/%s alone', (type, cat, sub) => {
    expect(resolveEffectiveType(type, cat, sub)).toBe(type)
  })
})

describe('tagsForCorrectedType', () => {
  it('drops meal tags from a shop and gives it its own', () => {
    expect(tagsForCorrectedType('shop', ['lunch', 'dinner', 'family'])).toEqual(['family', 'shopping'])
  })
})
