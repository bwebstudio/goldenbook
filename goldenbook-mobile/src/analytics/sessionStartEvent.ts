import { useOnboardingStore } from '@/store/onboardingStore';
import { recordOpen } from './installDay';
import { track } from './track';

/**
 * app_session_start with what the "without an account" report needs. Call it
 * once the stores have hydrated: a finished onboarding on the first recorded
 * open means the app was updated, not installed.
 */
export async function trackSessionStart(
  metadata: Record<string, unknown>,
  account: 'guest' | 'user',
): Promise<void> {
  const info = await recordOpen(useOnboardingStore.getState().completed).catch(() => ({}));
  track('app_session_start', { metadata: { ...metadata, account, ...info } });
}
