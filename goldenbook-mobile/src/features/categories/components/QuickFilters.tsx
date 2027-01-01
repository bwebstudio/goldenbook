import { ActivityIndicator, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from '@/i18n';
import type { useCategoryFilters } from '../hooks/useCategoryFilters';

function Chip({ label, icon, active, busy = false, onPress }: {
  label: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  active: boolean;
  busy?: boolean;
  onPress: () => void;
}) {
  const color = active ? '#FDFDFB' : '#222D52';
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.75}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityState={{ selected: active, busy }}
      className={`flex-row items-center rounded-full px-4 py-2 border ${active ? 'bg-navy border-navy' : 'border-navy/15'}`}
      style={{ gap: 6 }}
    >
      {busy
        ? <ActivityIndicator size="small" color={color} style={{ width: 14, height: 14 }} />
        : <Ionicons name={icon} size={14} color={color} />}
      <Text className={`text-xs font-bold tracking-wide ${active ? 'text-ivory' : 'text-navy'}`}>{label}</Text>
    </TouchableOpacity>
  );
}

export function QuickFilters({ filters }: { filters: ReturnType<typeof useCategoryFilters> }) {
  const t = useTranslation();
  return (
    <View className="px-6 mb-6">
      <View className="flex-row flex-wrap" style={{ gap: 8 }}>
        {filters.canFilterOpen && (
          <Chip label={t.category.openNow} icon="time-outline" active={filters.openNow} onPress={filters.toggleOpen} />
        )}
        <Chip
          label={t.category.nearMe}
          icon="navigate-outline"
          active={filters.nearMe}
          busy={filters.locating}
          onPress={() => void filters.toggleNear()}
        />
      </View>
      {filters.locationFailed && (
        <Text className="text-navy/60 text-xs mt-3">{t.category.locationFailed}</Text>
      )}
      {filters.openNow && filters.places.length === 0 && (
        <Text className="text-navy/60 text-sm mt-6">{t.category.noneOpen}</Text>
      )}
    </View>
  );
}
