import { ru, type Messages } from './ru';

/**
 * Localization architecture. Russian is the only shipped locale; English is
 * added later by creating `en.ts` typed as `Messages` (the compiler then
 * enforces that every key exists) and registering it below.
 */
export type Locale = 'ru';
export type MessageKey = keyof Messages;

const DICTIONARIES: Record<Locale, Messages> = { ru };
export const DEFAULT_LOCALE: Locale = 'ru';
export const SUPPORTED_LOCALES = Object.keys(DICTIONARIES) as Locale[];

export function t(key: MessageKey, params?: Record<string, string | number>, locale: Locale = DEFAULT_LOCALE): string {
  const msg = DICTIONARIES[locale][key] ?? key;
  return params ? msg.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m)) : msg;
}

/** Locale-aware formatting helpers. */
export function formatDateTime(iso: string, locale: Locale = DEFAULT_LOCALE): string {
  return new Date(iso).toLocaleString(locale === 'ru' ? 'ru-RU' : locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';
}

export function formatDurationMs(ms: number | null): string {
  if (ms === null) return '—';
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
