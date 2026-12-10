import { useState } from 'react';
import { t, type MessageKey } from '../i18n';
import { TOPIC_KEYS, type TopicKey } from '../content/schema';
import {
  SELF_ASSESSMENT_KEYS, type NotePermissions, type PermissionValue, type Reflection, type SelfAssessment,
} from '../domain/model';
import { VISIBILITY_RU } from './labels';

/** Seven optional 1–10 selects; empty = null. */
export function AssessmentEditor({ value, onSave, label }: {
  value: SelfAssessment; label: string; onSave: (v: SelfAssessment) => Promise<boolean>;
}) {
  const [v, setV] = useState<SelfAssessment>(value);
  const [saved, setSaved] = useState(false);
  return (
    <fieldset className="assessment" aria-label={label}>
      <legend>{label}</legend>
      <p className="muted small">{t('assessment.disclaimer')}</p>
      <div className="assessment-grid">
        {SELF_ASSESSMENT_KEYS.map((k) => (
          <label key={k}>
            {t(`assessment.${k}` as MessageKey)}
            <select value={v[k] ?? ''} aria-label={`${label}: ${t(`assessment.${k}` as MessageKey)}`}
              onChange={(e) => { setSaved(false); setV({ ...v, [k]: e.target.value ? Number(e.target.value) : null }); }}>
              <option value="">— нет ответа —</option>
              {Array.from({ length: 10 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
            </select>
          </label>
        ))}
      </div>
      <button type="button" onClick={async () => setSaved(await onSave(v))}>Сохранить самооценку</button>
      {saved && <span className="ok" role="status"> Сохранено</span>}
    </fieldset>
  );
}

/** Discussion topics of a move: suggestion is pre-checked but not saved until confirmed. */
export function TopicPicker({ current, suggested, onConfirm }: {
  current: TopicKey[] | null; suggested: TopicKey | null; onConfirm: (t: TopicKey[]) => Promise<boolean>;
}) {
  const [sel, setSel] = useState<TopicKey[]>(current ?? (suggested ? [suggested] : []));
  return (
    <div className="topic-picker" role="group" aria-label="Темы обсуждения хода">
      {TOPIC_KEYS.map((k) => (
        <label key={k} className="chip">
          <input type="checkbox" checked={sel.includes(k)}
            onChange={(e) => setSel(e.target.checked ? [...sel, k] : sel.filter((x) => x !== k))} />
          {t(`topic.${k}` as MessageKey)}{!current && k === suggested ? ' (предложено)' : ''}
        </label>
      ))}
      <button type="button" className="small" onClick={() => onConfirm(sel)}>Подтвердить темы</button>
    </div>
  );
}

const PERM_KEYS: (keyof NotePermissions)[] = ['participantReport', 'facilitatorReport', 'ai', 'pdf'];

/** Permission editor. "include" widens access → requires the author's explicit consent checkbox. */
export function PermissionEditor({ note, onSave }: {
  note: Reflection; onSave: (p: NotePermissions, consent: boolean) => Promise<boolean>;
}) {
  const [p, setP] = useState<NotePermissions>(note.permissions);
  const [consent, setConsent] = useState(false);
  const widens = Object.values(p).includes('include');
  return (
    <div className="perm-editor">
      <div className="perm-grid">
        {PERM_KEYS.map((k) => (
          <label key={k}>
            {t(`perm.${k}` as MessageKey)}
            <select value={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.value as PermissionValue })}>
              {(['default', 'include', 'exclude'] as const).map((v) => <option key={v} value={v}>{t(`perm.${v}`)}</option>)}
            </select>
          </label>
        ))}
      </div>
      {widens && (
        <label className="check">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          Автор заметки ({note.authorRole === 'player' ? 'участник' : 'проводник'}) явно согласен расширить доступ
        </label>
      )}
      <button type="button" className="small" disabled={widens && !consent} onClick={() => onSave(p, consent)}>Сохранить доступ</button>
    </div>
  );
}

export function VisibilitySelect({ value, onChange }: { value: Reflection['visibility']; onChange: (v: Reflection['visibility']) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as Reflection['visibility'])} aria-label="Видимость">
      {Object.entries(VISIBILITY_RU).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
    </select>
  );
}

export function IntentForm({ kind, onSave }: {
  kind: 'intermediate' | 'final';
  onSave: (v: { newIntent: string; reason: string; insight: string; facilitatorComment: string; confirmedByParticipant: boolean }) => Promise<boolean>;
}) {
  const [v, setV] = useState({ newIntent: '', reason: '', insight: '', facilitatorComment: '', confirmedByParticipant: false });
  const set = (patch: Partial<typeof v>) => setV({ ...v, ...patch });
  const title = kind === 'final' ? 'Финальная формулировка запроса' : 'Новая формулировка запроса';
  return (
    <div className="intent-form">
      <label>{title}<textarea rows={2} value={v.newIntent} onChange={(e) => set({ newIntent: e.target.value })} aria-label={title} /></label>
      {kind === 'intermediate' && (
        <>
          <label>Причина изменения (если участник назвал)<input value={v.reason} onChange={(e) => set({ reason: e.target.value })} /></label>
          <label>Осознание участника<input value={v.insight} onChange={(e) => set({ insight: e.target.value })} /></label>
        </>
      )}
      <label>Комментарий проводника (только в отчёте проводника)<input value={v.facilitatorComment} onChange={(e) => set({ facilitatorComment: e.target.value })} /></label>
      <label className="check">
        <input type="checkbox" checked={v.confirmedByParticipant} onChange={(e) => set({ confirmedByParticipant: e.target.checked })} />
        Участник подтвердил эту формулировку
      </label>
      <button type="button" disabled={!v.newIntent.trim() || !v.confirmedByParticipant}
        onClick={async () => { if (await onSave(v)) setV({ newIntent: '', reason: '', insight: '', facilitatorComment: '', confirmedByParticipant: false }); }}>
        {kind === 'final' ? 'Записать финальный запрос' : 'Записать уточнение запроса'}
      </button>
    </div>
  );
}
