// The days most of Portugal is actually shut.
//
// opening_hours holds a weekly pattern and knows nothing about holidays, so
// on 1 January it says a museum is open because it is a Friday. Only the four
// days on which shops, museums and many restaurants close across the country
// are listed: on other public holidays most places we list do open.

/** Easter Sunday (Gregorian, Meeus/Jones/Butcher) as [month, day]. */
export function easterSunday(year: number): [number, number] {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const n = h + l - 7 * m + 114
  return [Math.floor(n / 31), (n % 31) + 1]
}

/** True on 1 January, Easter Sunday, 1 May and 25 December, local to `tz`. */
export function isMajorClosureDay(tz: string, at: Date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: tz,
  }).formatToParts(at)
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value)
  const [year, month, day] = [get('year'), get('month'), get('day')]
  if ((month === 1 && day === 1) || (month === 5 && day === 1) || (month === 12 && day === 25)) return true
  const [em, ed] = easterSunday(year)
  return month === em && day === ed
}

export interface ClosureDayPlace {
  place_type: string
  category_slugs: string[]
}

/** Open to the public even when the country is shut: nature, beaches, hotels. */
export function isSafeOnClosureDay(p: ClosureDayPlace): boolean {
  if (p.place_type === 'hotel' || p.place_type === 'beach') return true
  return p.place_type !== 'museum' && p.category_slugs.includes('natureza-outdoor')
}
