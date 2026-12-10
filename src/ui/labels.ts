import type { SessionStatus, TransitionType } from '../domain/model';
import type { z } from 'zod';

export const STATUS_RU: Record<z.infer<typeof SessionStatus>, string> = {
  draft: 'Не начата',
  active: 'Идёт',
  paused: 'Пауза',
  completed: 'Завершена',
  ended_early: 'Завершена досрочно (неполная)',
};

export const TRANSITION_RU: Record<z.infer<typeof TransitionType>, string> = {
  blocked_entry: 'Нет входа (нужна 6)',
  entry: 'Вход (рождение 1)',
  move: 'Ход',
  arrow: 'Стрела ↑',
  snake: 'Змея ↓',
  overshoot: 'Перебор — без движения',
  manual_position: 'Фактическая клетка (вручную)',
};

export const PLAYER_STATUS_RU = { waiting: 'Ждёт входа', playing: 'В игре', completed: 'Дошёл до 68' } as const;

export const VISIBILITY_RU = { private: 'Только автору', facilitator: 'Проводнику', group: 'Группе' } as const;

export function fmtTime(iso: string) {
  return new Date(iso).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'medium' });
}
