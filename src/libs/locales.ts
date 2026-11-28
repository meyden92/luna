/** The locales LunaShare knows: the locale cookie's values and the Assistant's reply languages. */
export const LOCALES = ['en', 'de'] as const;

export type Locale = (typeof LOCALES)[number];
