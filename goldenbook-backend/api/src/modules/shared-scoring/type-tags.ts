// Context tags that make no sense for a given place type. Shared by the
// write side (auto-classify) and the read side (effective-type).

const MEALS_AND_DRINKS = ['lunch', 'dinner', 'fine-dining', 'cocktails', 'wine', 'brunch', 'coffee']

export const EXCLUDED_TAGS_BY_TYPE: Record<string, string[]> = {
  museum: MEALS_AND_DRINKS,
  landmark: MEALS_AND_DRINKS,
  activity: ['lunch', 'dinner', 'fine-dining', 'brunch'],
  shop: ['lunch', 'dinner', 'fine-dining', 'cocktails', 'wine', 'brunch', 'late-night'],
  beach: ['fine-dining', 'cocktails', 'rainy-day', 'rooftop', 'late-night'],
  transport: [
    ...MEALS_AND_DRINKS, 'romantic', 'celebration', 'terrace', 'rooftop', 'viewpoint', 'sunset',
    'late-night', 'live-music', 'local-secret', 'wellness', 'family',
  ],
}
