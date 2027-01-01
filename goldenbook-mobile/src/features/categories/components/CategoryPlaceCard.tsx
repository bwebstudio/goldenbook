import { TouchableOpacity, View, Text, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { ProgressiveImage } from '@/components/ui/ProgressiveImage';
import { getStorageUrl } from '@/utils/storage';
import { formatKm, type FilteredPlace } from '../filters';
import { useSettingsStore } from '@/store/settingsStore';
import { openPlace } from '@/features/place-detail/openPlace';
import { displayPlaceName } from '@/utils/placeName';

interface CategoryPlaceCardProps {
  place: FilteredPlace;
}

export function CategoryPlaceCard({ place }: CategoryPlaceCardProps) {
  const router = useRouter();
  const locale = useSettingsStore((s) => s.locale);
  // Category grid card (aspect 4:3) — card variant.
  const imageUri = getStorageUrl(place.heroImage.bucket, place.heroImage.path, 'card');

  return (
    <TouchableOpacity
      onPress={() => openPlace(router, place.slug, { source: 'category', placeId: place.id })}
      activeOpacity={0.85}
      style={styles.card}
      className="flex-1 rounded-xl overflow-hidden bg-ivory"
    >
      <ProgressiveImage uri={imageUri} aspectRatio={4 / 3} borderRadius={12} />

      <View className="p-3">
        <Text
          className="text-[9px] font-bold uppercase tracking-widest text-primary/70 mb-1"
          numberOfLines={1}
        >
          {place.distanceKm != null ? formatKm(place.distanceKm, locale) : place.cityName}
        </Text>
        <Text
          className="text-navy font-bold text-sm leading-snug uppercase"
          style={{ fontFamily: 'PlayfairDisplay_700Bold' }}
          numberOfLines={2}
        >
          {displayPlaceName(place.name)}
        </Text>
        {place.summary ? (
          <Text className="text-navy/50 text-xs mt-1 leading-relaxed" numberOfLines={2}>
            {place.summary}
          </Text>
        ) : null}
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {
    shadowColor: '#222D52',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.07,
    shadowRadius: 8,
    elevation: 2,
  },
});