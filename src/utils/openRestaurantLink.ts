import { Alert, Linking } from 'react-native';
import type { RestaurantSource } from '../types';
import { t } from '../i18n/t';
import { restaurantUrl } from './restaurantUrl';

// Let the OS choose the associated app or browser. A successful handoff
// says nothing about what the user does on the provider's checkout page.
export async function openRestaurantLink(url?: string, source?: RestaurantSource): Promise<boolean> {
  const target = restaurantUrl(url, source);
  if (target) {
    try {
      await Linking.openURL(target);
      return true;
    } catch {
      // Keep the current screen available for another attempt.
    }
  }
  Alert.alert(t('match.linkError'));
  return false;
}
