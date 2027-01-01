// Qué pasa cuando alguien toca la notificación.
//
// Dos cosas, y las dos importan:
//
//   1. Llevarle al plan, no a la portada. Una notificación que promete un
//      plan y deja al usuario buscándolo en la pantalla de inicio gasta la
//      confianza que se tardó semanas en ganar.
//   2. Avisar al servidor de que la abrió. Esto no es telemetría opcional:
//      es lo que pone a cero la racha de no abiertas. Sin este acuse, el
//      retroceso automático acabaría apagando a gente que sí las abre.

import { useEffect } from 'react';
import { useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { apiClient } from '@/api/client';
import { track } from '@/analytics/track';
import { getPushToken, PUSH_SUPPORTED } from './usePushRegistration';

// Con la app en primer plano no mostramos el aviso del sistema: la persona ya
// está dentro, y taparle la pantalla con lo que tiene delante es molesto.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: false,
    shouldPlaySound: false,
    shouldSetBadge: false,
    shouldShowBanner: false,
    shouldShowList: true,
  }),
});

// La respuesta que arrancó la app y el listener pueden traer el mismo toque.
let lastHandledId: string | null = null;

async function acknowledge() {
  // En un arranque en frío nadie ha pedido aún el token: hay que pedirlo, no
  // rendirse. Rendirse es lo que dejó 43 envíos con cero aperturas.
  const token = await getPushToken();
  if (!token) return;
  try {
    await apiClient.post('/me/push/opened', { token });
  } catch {
    // Un acuse perdido solo cuesta una notificación de más en la racha.
  }
}

/** Registra el toque. Devuelve el destino, o null si no era un aviso nuestro. */
function registerTap(response: Notifications.NotificationResponse): string | null {
  // Android entrega como "respuesta" otros arranques de la app, aunque sin
  // Firebase no recibe ningún aviso. Solo cuentan los que llevan nuestra url.
  const url = (response.notification.request.content.data as { url?: unknown } | null)?.url;
  if (!PUSH_SUPPORTED || typeof url !== 'string' || !url.startsWith('goldenbook://')) return null;

  const id = response.notification.request.identifier;
  if (id === lastHandledId) return null;
  lastHandledId = id;

  void acknowledge();
  track('now_used', { metadata: { surface: 'push', action: 'opened' } });
  return url;
}

export function useNotificationHandler() {
  const router = useRouter();

  useEffect(() => {
    // Toque que abrió la app estando cerrada: ocurre antes de que exista el
    // listener. No hay que navegar, la app ya arranca en la portada, que es
    // donde está el plan.
    const initial = Notifications.getLastNotificationResponse();
    if (initial) {
      registerTap(initial);
      Notifications.clearLastNotificationResponse();
    }

    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const url = registerTap(response);
      // El backend manda "goldenbook://plan?city=lisboa". Lo resolvemos aquí
      // en vez de confiar en el enlace profundo del sistema.
      if (url?.includes('plan')) router.push('/(tabs)' as never);
    });

    return () => sub.remove();
  }, [router]);
}
