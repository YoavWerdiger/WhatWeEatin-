import type { RestaurantSource } from '../types';

// Session documents and persisted history can contain URLs from other devices.
// Keep the original query string intact, including any provider-signed parameters.
export function restaurantUrl(raw?: string, source?: RestaurantSource): string | null {
  if (!raw || !/^https:\/\//i.test(raw) || /[\s\\\x00-\x1f]/.test(raw)) return null;
  try {
    const { hostname, username, password, port, pathname } = new URL(raw);
    if (username || password || port) return null;
    if (source === 'wolt' && /^(www\.)?wolt\.com$/.test(hostname) &&
        /^\/[a-z-]+\/isr\/[^/]+\/restaurant\/[^/]+\/?$/i.test(pathname)) return raw;
    if (source === 'tenbis' && /^(www\.)?10bis\.co\.il$/.test(hostname) &&
        /^\/next\/restaurants\/menu\/delivery\/\d+\/?$/i.test(pathname)) return raw;
  } catch {
    return null;
  }
  return null;
}
