import { useMemo, useState } from 'react';
import { Alert, Linking } from 'react-native';
import { useLocationStore } from '@/store/locationStore';
import { useTranslation } from '@/i18n';
import { applyFilters } from '../filters';
import type { CategoryPlaceDTO } from '../types';

// The server works out "open now" when it answers, so an old answer (a list
// cached for offline use) must not be used to send anyone to a closed door.
const REFRESH_AFTER_MS = 10 * 60_000;
const TOO_OLD_MS = 30 * 60_000;

interface Options {
  /** When `places` came from the server. */
  updatedAt: number;
  isOffline: boolean;
  refetch: () => unknown;
}

export function useCategoryFilters(places: CategoryPlaceDTO[], { updatedAt, isOffline, refetch }: Options) {
  const t = useTranslation();
  const [openNow, setOpenNow] = useState(false);
  const [nearMe, setNearMe]   = useState(false);
  const coordinates = useLocationStore((s) => s.coordinates);
  const locating    = useLocationStore((s) => s.availability === 'loading');

  const age = Date.now() - updatedAt;
  const canFilterOpen =
    !isOffline && age < TOO_OLD_MS && places.some((p) => p.openNow != null);
  const openActive = openNow && canFilterOpen;
  const near = nearMe ? coordinates : null;

  const toggleOpen = () => {
    if (!openActive && age > REFRESH_AFTER_MS) void refetch();
    setOpenNow(!openActive);
  };

  const toggleNear = async () => {
    if (nearMe) {
      setNearMe(false);
      return;
    }
    const store = useLocationStore.getState();
    if ((await store.requestPermission()) !== 'granted') {
      Alert.alert(t.category.locationOffTitle, t.category.locationOffBody, [
        { text: t.common.cancel, style: 'cancel' },
        { text: t.category.openSettings, onPress: () => void Linking.openSettings() },
      ]);
      return;
    }
    setNearMe(true);
  };

  const filtered = useMemo(
    () => applyFilters(places, { openNow: openActive, near }),
    [places, openActive, near],
  );

  return {
    places: filtered,
    /** Any filter on: the list is an answer, so nothing is singled out. */
    isFiltering: openActive || !!near,
    openNow: openActive,
    nearMe,
    canFilterOpen,
    locating: nearMe && locating,
    locationFailed: nearMe && !locating && !coordinates,
    toggleOpen,
    toggleNear,
  };
}
