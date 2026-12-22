import { Alert, Linking } from 'react-native';
import type { RestaurantSource } from '../types';
import { t } from '../i18n/t';
import { referralTarget, type Placement } from '../services/referrals';
import { restaurantUrl } from './restaurantUrl';

let opening = false;

// A successful handoff is never proof of a sale.
export async function openRestaurantLink(url?: string, source?: RestaurantSource,
  placement: Placement = 'result'): Promise<boolean> {
  if (opening) return false;
  opening = true;
  try {
    const menu = restaurantUrl(url, source);
    if (!menu) throw new Error('Invalid menu');
    const target = await referralTarget(menu, source, placement);
    if (!target) return false;
    try {
      await Linking.openURL(target);
    } catch (error) {
      if (target === menu) throw error;
      await Linking.openURL(menu);
    }
    return true;
  } catch {
    Alert.alert(t('match.linkError'));
    return false;
  } finally {
    opening = false;
  }
}
