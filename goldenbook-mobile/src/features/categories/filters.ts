import type { CategoryPlaceDTO } from './types';

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface FilteredPlace extends CategoryPlaceDTO {
  /** Straight line from the person, when "near me" is on. */
  distanceKm?: number;
}

export function kmBetween(a: Coordinates, b: Coordinates): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const h =
    Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) *
      Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * "Open now" keeps only places we know are open. "Near me" sorts by distance;
 * a place without coordinates goes last instead of disappearing.
 */
export function applyFilters(
  places: CategoryPlaceDTO[],
  { openNow, near }: { openNow: boolean; near: Coordinates | null },
): FilteredPlace[] {
  const kept = openNow ? places.filter((p) => p.openNow === true) : places;
  if (!near) return kept;
  return kept
    .map((p) =>
      p.latitude == null || p.longitude == null
        ? p
        : { ...p, distanceKm: kmBetween(near, { latitude: p.latitude, longitude: p.longitude }) },
    )
    .sort((a: FilteredPlace, b: FilteredPlace) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
}

export function formatKm(km: number, locale: string): string {
  if (km < 1) return `${Math.max(50, Math.round((km * 1000) / 50) * 50)} m`;
  return `${km.toLocaleString(locale, { maximumFractionDigits: km < 10 ? 1 : 0 })} km`;
}
