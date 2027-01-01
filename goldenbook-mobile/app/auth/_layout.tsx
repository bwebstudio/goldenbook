import { useCallback, useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Stack, useNavigation, useRouter, useSegments } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useAuthStore } from '@/store/authStore';
import { useTranslation } from '@/i18n';

// Signing in is optional, so this whole flow is a detour: it opens on top of
// whatever the person was doing and leaves them there again, either when they
// sign in or when they close it.
export default function AuthLayout() {
  const navigation = useNavigation();
  const router     = useRouter();
  const insets     = useSafeAreaInsets();
  const segments   = useSegments();
  const t          = useTranslation();
  const signedIn   = useAuthStore((s) => !!s.session);

  const leave = useCallback(() => {
    // `navigation` is this flow's entry in the root stack, so going back
    // drops every auth screen at once.
    if (navigation.canGoBack()) navigation.goBack();
    // Opened from a link, or after an expired session: nothing underneath.
    else router.replace('/(tabs)');
  }, [navigation, router]);

  useEffect(() => {
    if (signedIn) leave();
  }, [signedIn, leave]);

  const isEntry = (segments as string[]).length <= 1;

  return (
    <View style={styles.root}>
      <Stack screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
        <Stack.Screen name="index" options={{ animation: 'fade' }} />
        <Stack.Screen name="login" />
        <Stack.Screen name="register" />
        <Stack.Screen name="reset-password" />
      </Stack>
      {isEntry && (
        <Pressable
          onPress={leave}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={t.common.close}
          style={[styles.close, { top: insets.top + 12 }]}
        >
          <Ionicons name="close" size={24} color="#FDFDFB" />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root:  { flex: 1 },
  close: { position: 'absolute', right: 20 },
});
