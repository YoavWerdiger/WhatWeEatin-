import { Alert, Platform } from 'react-native';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getTrackingPermissionsAsync, requestTrackingPermissionsAsync } from 'expo-tracking-transparency';
import { app, auth } from './firebase';
import { t } from '../i18n/t';
import type { RestaurantSource } from '../types';

export type Placement = 'result' | 'history' | 'reopen';

function ask(): Promise<boolean | null> {
  return new Promise(resolve => {
    Alert.alert(t('referral.title'), t('referral.body'), [
      { text: t('referral.cancel'), style: 'cancel', onPress: () => resolve(null) },
      { text: t('referral.direct'), onPress: () => resolve(false) },
      { text: t('referral.allow'), onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(null) });
  });
}

// null means cancel. The original menu remains usable without tracking.
export async function referralTarget(target: string, provider: RestaurantSource | undefined,
  placement: Placement): Promise<string | null> {
  const host = provider === 'wolt' ? process.env.EXPO_PUBLIC_WOLT_REFERRAL_HOST
    : provider === 'tenbis' ? process.env.EXPO_PUBLIC_TENBIS_REFERRAL_HOST : undefined;
  if (!host || !app || !auth?.currentUser || !['ios','android'].includes(Platform.OS)) return target;
  try {
    if (Platform.OS === 'ios' && (await getTrackingPermissionsAsync()).status === 'denied') return target;
    const allow = await ask();
    if (allow === null) return null;
    if (!allow) return target;
    if (Platform.OS === 'ios' && !(await requestTrackingPermissionsAsync()).granted) return target;
    const issue = httpsCallable<unknown, {link: string | null}>(
      getFunctions(app, 'europe-west1'), 'restaurantReferral', {timeout: 3500},
    );
    const { data } = await issue({provider, target, placement, platform: Platform.OS});
    if (!data.link) return target;
    const url = new URL(data.link);
    if (url.origin === 'https://' + host && !url.username && !url.password) return data.link;
  } catch {
    // The delivery page must still open if attribution is unavailable.
  }
  return target;
}
