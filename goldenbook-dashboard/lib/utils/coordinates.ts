// ─── Map coordinates in the place editor ────────────────────────────────────
//
// One text field, in the format Google Maps copies ("41.181067, -8.654710").
// Until January 2027 the editor could not touch coordinates at all, so a
// missing minus sign put places in the Atlantic with no way to fix them.

export interface Coordinates { latitude: number; longitude: number }

/** Rough box around mainland Portugal, Madeira and the Azores. Same as the API. */
const BOUNDS = { minLat: 30, maxLat: 43, minLng: -32, maxLng: -6 };

/** City centres, only to notice a pin that is obviously somewhere else. */
const CITY_CENTRES: Record<string, Coordinates> = {
  lisboa:  { latitude: 38.7223, longitude: -9.1393 },
  porto:   { latitude: 41.1579, longitude: -8.6291 },
  algarve: { latitude: 37.0194, longitude: -7.9304 },
  madeira: { latitude: 32.6669, longitude: -16.9241 },
};

/** Évora and Tomar are listed under Lisboa, so "far" has to be generous. */
const FAR_KM = 150;

export function formatCoordinates(lat: number | null | undefined, lng: number | null | undefined): string {
  return lat == null || lng == null ? "" : `${lat}, ${lng}`;
}

/** null = empty, undefined = not understood or outside Portugal. */
export function parseCoordinates(text: string): Coordinates | null | undefined {
  const value = text.trim();
  if (!value) return null;
  const m = value.match(/^\(?\s*(-?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*\)?$/);
  if (!m) return undefined;
  const latitude = Number(m[1]);
  const longitude = Number(m[2]);
  const inside = latitude >= BOUNDS.minLat && latitude <= BOUNDS.maxLat
    && longitude >= BOUNDS.minLng && longitude <= BOUNDS.maxLng;
  return inside ? { latitude, longitude } : undefined;
}

export function distanceKm(a: Coordinates, b: Coordinates): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.latitude - a.latitude) / 2) ** 2
    + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

/** Kilometres from the city when suspiciously far, otherwise null. */
export function farFromCity(text: string, citySlug: string): number | null {
  const point = parseCoordinates(text);
  const centre = CITY_CENTRES[citySlug];
  if (!point || !centre) return null;
  const km = distanceKm(point, centre);
  return km > FAR_KM ? Math.round(km) : null;
}
