import type { ReflectionVisibility, SessionStatus, TransitionType } from '../domain/model';
import type { z } from 'zod';
import { t } from '../i18n';

/** UI labels, all sourced from the i18n dictionary (Russian for now). */

export const STATUS_RU = Object.fromEntries(
  (['draft', 'active', 'paused', 'completed', 'ended_early'] as const).map((k) => [k, t(`sstatus.${k}`)]),
) as Record<z.infer<typeof SessionStatus>, string>;

export const TRANSITION_RU = Object.fromEntries(
  (['blocked_entry', 'entry', 'move', 'arrow', 'snake', 'overshoot', 'manual_position'] as const).map((k) => [k, t(`transition.${k}`)]),
) as Record<z.infer<typeof TransitionType>, string>;

export const PLAYER_STATUS_RU = {
  waiting: t('pstatus.waiting'), playing: t('pstatus.playing'), completed: t('pstatus.completed'),
} as const;

export const VISIBILITY_RU = Object.fromEntries(
  (['private', 'facilitator', 'participant', 'group'] as const).map((k) => [k, t(`visibility.${k}`)]),
) as Record<ReflectionVisibility, string>;

export function fmtTime(iso: string) {
  return new Date(iso).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'medium' });
}
