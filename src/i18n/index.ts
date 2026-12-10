import { ru, type Messages } from './ru';
import { en } from './en';

/**
 * Localization architecture. Russian is the interface language; English (`en.ts`,
 * typed as `Messages`, so the compiler enforces every key) is prepared but not
 * yet switched on in the UI. Report body labels not yet moved to keys stay Russian.
 */
export type Locale = 'ru' | 'en';
export type MessageKey = keyof Messages;

const DICTIONARIES: Record<Locale, Messages> = { ru, en };
export const DEFAULT_LOCALE: Locale = 'ru';
export const SUPPORTED_LOCALES = Object.keys(DICTIONARIES) as Locale[];

export function t(key: MessageKey, params?: Record<string, string | number>, locale: Locale = DEFAULT_LOCALE): string {
  const msg = DICTIONARIES[locale][key] ?? key;
  return params ? msg.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m)) : msg;
}

/** Locale-aware formatting helpers. */
export function formatDateTime(iso: string, locale: Locale = DEFAULT_LOCALE): string {
  return new Date(iso).toLocaleString(locale === 'ru' ? 'ru-RU' : 'en-GB', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';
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
