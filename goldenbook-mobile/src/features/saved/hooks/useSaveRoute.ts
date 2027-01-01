import { useCallback, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSettingsStore } from '@/store/settingsStore';
import { useAuthStore } from '@/store/authStore';
import { useNetworkStore } from '@/store/networkStore';
import { useMutationQueueStore } from '@/store/mutationQueueStore';
import { savedApi } from '../api';
import { usePrefetchRouteOffline } from '@/features/routes/hooks/usePrefetchRouteOffline';
import { useSaved, SAVED_QUERY_KEY } from './useSaved';
import type { SavedResponse, SavedRouteDTO } from '@/types/api';

interface UseSaveRouteOptions {
  snapshot?: Partial<SavedRouteDTO> & { id: string };
}

export function useSaveRoute(routeId: string, options: UseSaveRouteOptions = {}) {
  const queryClient = useQueryClient();
  const locale = useSettingsStore((s) => s.locale);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const { data: saved, isLoading: savedLoading } = useSaved();
  const prefetchOffline = usePrefetchRouteOffline();

  const isSaved = !!routeId && (saved?.savedRoutes.some((r) => r.id === routeId) ?? false);

  const isSavedRef = useRef(isSaved);
  isSavedRef.current = isSaved;

  const mutation = useMutation({
    mutationFn: async () => {
      if (!routeId) throw new Error('routeId is required');
      const currentlySaved = isSavedRef.current;
      const kind = currentlySaved ? 'unsaveRoute' : 'saveRoute';
      const isOnline = useNetworkStore.getState().isOnline;

      const snapshot = options.snapshot
        ? {
            slug: options.snapshot.slug,
            title: options.snapshot.title,
            summary: options.snapshot.summary,
            image: options.snapshot.image ?? null,
          }
        : undefined;

      // Without an account the queue is the saved list (see useSaved).
      if (!isOnline || !userId) {
        useMutationQueueStore.getState().enqueueSave(kind, routeId, snapshot);
        return;
      }

      try {
        return currentlySaved
          ? await savedApi.unsaveRoute(routeId)
          : await savedApi.saveRoute(routeId);
      } catch (err: any) {
        if (!err?.response) {
          useMutationQueueStore.getState().enqueueSave(kind, routeId, snapshot);
          return;
        }
        throw err;
      }
    },

    onMutate: async () => {
      if (!userId) return {};
      const key = SAVED_QUERY_KEY(userId, locale);
      await queryClient.cancelQueries({ queryKey: ['saved'] });
      const prev = queryClient.getQueryData<SavedResponse>(key);

      const base: SavedResponse = prev ?? { savedPlaces: [], savedRoutes: [] };
      const currentlySaved = isSavedRef.current;

      const next: SavedResponse = currentlySaved
        ? {
            ...base,
            savedRoutes: base.savedRoutes.filter((r) => r.id !== routeId),
          }
        : {
            ...base,
            savedRoutes: [
              {
                id: routeId,
                slug: options.snapshot?.slug ?? '',
                title: options.snapshot?.title ?? '',
                summary: options.snapshot?.summary ?? null,
                savedAt: new Date().toISOString(),
                image: options.snapshot?.image ?? null,
              },
              ...base.savedRoutes,
            ],
          };
      queryClient.setQueryData<SavedResponse>(key, next);
      return { prev };
    },

    onError: (err, _vars, ctx) => {
      console.warn('[useSaveRoute] mutation failed:', err);
      if (ctx && 'prev' in ctx && ctx.prev) {
        queryClient.setQueryData(SAVED_QUERY_KEY(userId, locale), ctx.prev);
      }
    },

    onSettled: () => {
      if (!userId) return;
      if (useNetworkStore.getState().isOnline) {
        queryClient.invalidateQueries({ queryKey: ['saved'] });
      }
    },
  });

  const toggle = useCallback(() => {
    if (!routeId || mutation.isPending) return;
    // Al guardar (no al quitar) dejamos el detalle en la cache persistida, para
    // que la ruta se pueda seguir sin cobertura. Va sin await: guardar no debe
    // esperar a una descarga anticipada que puede fallar sin consecuencias.
    if (!isSavedRef.current) void prefetchOffline(options.snapshot?.slug);
    mutation.mutate();
  }, [routeId, mutation, prefetchOffline, options.snapshot?.slug]);

  return {
    isSaved,
    toggle,
    isPending: mutation.isPending,
    isReady: !savedLoading,
  };
}
