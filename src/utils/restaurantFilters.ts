import type { Restaurant, SessionFilters } from '../types';

const CUISINE_KEYWORD_MAP: Record<string, string[]> = {
  pizza: ['pizza', 'פיצה', 'pizzeria'],
  sushi: ['sushi', 'סושי', 'japanese', 'יפני'],
  burger: ['burger', 'המבורגר', 'burgers'],
  asian: ['asian', 'אסייתי', 'chinese', 'thai', 'תאילנדי', 'סיני', 'wok'],
  italian: ['italian', 'איטלקי', 'pasta', 'פסטה'],
  mexican: ['mexican', 'מקסיקני', 'burrito', 'taco'],
  indian: ['indian', 'הודי', 'curry'],
  hummus: ['hummus', 'חומוס', 'falafel', 'פלאפל', 'middle eastern', 'שווארמה', 'shawarma'],
  grill: ['grill', 'גריל', 'steak', 'סטייק', 'meat', 'בשרים', 'bbq'],
  seafood: ['seafood', 'fish', 'דגים', 'פירות ים'],
  vegan: ['vegan', 'טבעוני', 'vegetarian', 'צמחוני', 'plant'],
  breakfast: ['breakfast', 'בוקר', 'brunch', 'ברנץ'],
  dessert: ['dessert', 'קינוח', 'cake', 'עוגה', 'ice cream', 'גלידה', 'chocolate', 'bakery'],
  coffee: ['coffee', 'קפה', 'cafe', 'בית קפה'],
};

function matchesCuisineFilter(restaurant: Restaurant, selectedCuisines: string[]): boolean {
  if (selectedCuisines.length === 0) return true;

  const name = restaurant.name.toLowerCase();
  const cuisine = restaurant.cuisine.toLowerCase();
  const combined = [name, cuisine, ...(restaurant.tags ?? [])].join(" ").toLowerCase();

  return selectedCuisines.some((key) => {
    const keywords = CUISINE_KEYWORD_MAP[key] || [key];
    return keywords.some((kw) => combined.includes(kw.toLowerCase()));
  });
}

export function applyFilters(restaurants: Restaurant[], filters: SessionFilters): Restaurant[] {
  let result = restaurants;

  if (filters.cuisines.length > 0) {
    result = result.filter((r) => matchesCuisineFilter(r, filters.cuisines));
  }

  if (filters.maxPriceLevel < 4) {
    result = result.filter((r) => r.priceLevel <= filters.maxPriceLevel);
  }

  if (filters.kosherOnly) {
    // Avoid matching names like "not kosher".
    result = result.filter((r) => r.isKosher === true);
  }
  // Mood ranks restaurants within the hard constraints.
  const mood = filters.styles[0];
  if (!mood) return result;
  const score = (r: Restaurant) => {
    if (mood === 'fast') return parseInt(r.deliveryTime, 10) || Infinity;
    if (mood === 'premium') return -r.priceLevel;
    return Math.abs(r.priceLevel - 2);
  };
  return [...result].sort((a, b) => score(a) - score(b));
}
