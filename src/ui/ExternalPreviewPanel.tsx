import { useMemo, useState } from 'react';
import type { SessionBundle } from '../db/repo';
import type { ReportAudience } from '../domain/model';
import type { ContextDeps } from '../reports/journeyContext';
import { buildExternalPreview, consentStillValid, type SendConsent } from '../ai/preview';
import { SENSITIVE_LABELS, type RedactionDecision } from '../ai/pii';
import { downloadJson } from '../pages/SessionsPage';

const PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic Claude (через локальный сервер)' },
  { id: 'openai', label: 'OpenAI (через локальный сервер)' },
  { id: 'ollama', label: 'Ollama (локально, на этом компьютере)' },
] as const;

/**
 * K10: preview of the exact JSON that would leave the device, with detected
 * sensitive fragments, redaction of the COPY and consent bound to
 * provider + audience + context hash. Sending is not available in this build:
 * external providers are disabled.
 */
export function ExternalPreviewPanel({ bundle, participantId, audience, deps }: { bundle: SessionBundle; participantId: string; audience: ReportAudience; deps: ContextDeps }) {
  const [provider, setProvider] = useState<string>('anthropic');
  const [decisions, setDecisions] = useState<RedactionDecision[]>([]);
  const [consent, setConsent] = useState<SendConsent | null>(null);
  const participant = bundle.participants.find((p) => p.id === participantId)!;
  const preview = useMemo(() => buildExternalPreview(bundle, participantId, audience, deps, decisions), [bundle, participantId, audience, deps, decisions]);
  const now = { provider, audience, contextHash: preview.contextHash, participantId };
  const valid = consentStillValid(consent, now);
  const excluded = new Set(decisions.filter((d) => d.action === 'exclude').map((d) => d.path));
  const toggleExclude = (path: string) => setDecisions((ds) => (excluded.has(path) ? ds.filter((d) => !(d.action === 'exclude' && d.path === path)) : [...ds, { path, action: 'exclude' }]));
  const hideFragment = (path: string, fragment: string) => setDecisions((ds) => [...ds, { path, action: 'replace', fragment, replacement: '[скрыто]' }]);

  return (
    <details className="edits" data-testid="external-preview">
      <summary>Предпросмотр контекста для внешнего AI (приватность)</summary>
      <p className="warn small">Автоматический поиск чувствительных данных не гарантирует анонимность, а замена имён не является полной анонимизацией. Проверьте текст сами. Исходные записи участника не изменяются: правки касаются только копии для отправки.</p>
      <label className="inline">Провайдер{' '}
        <select value={provider} onChange={(e) => setProvider(e.target.value)} aria-label="Провайдер для предпросмотра">
          {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      <p className="small">Найдено в исходном контексте: {preview.originalFindings}; останется в отправляемой копии: <b data-testid="preview-findings-count">{preview.findings.length}</b>. Хеш копии: <code>{preview.contextHash.slice(0, 16)}…</code></p>
      {preview.findings.length > 0 && (
        <ul className="small" data-testid="preview-findings">
          {preview.findings.map((f, i) => (
            <li key={`${f.path}-${f.start}-${i}`}>
              <b>{SENSITIVE_LABELS[f.type]}</b>: «{f.text}» <span className="muted">({f.path})</span>{' '}
              <button type="button" className="small" onClick={() => hideFragment(f.path, f.text)}>Скрыть фрагмент</button>{' '}
              <label className="check"><input type="checkbox" checked={excluded.has(f.path)} onChange={() => toggleExclude(f.path)} /> исключить поле</label>
            </li>
          ))}
        </ul>
      )}
      {decisions.length > 0 && <button type="button" className="small" onClick={() => setDecisions([])}>Сбросить правки копии ({decisions.length})</button>}
      <pre className="json-preview" data-testid="preview-json">{JSON.stringify(preview.context, null, 2)}</pre>
      <div className="toolbar">
        <button type="button" onClick={() => downloadJson(`leela-ai-context-redacted-${audience}.json`, preview.context)}>Скачать отредактированную копию (JSON)</button>
        <label className="check">
          <input type="checkbox" disabled={!participant.consentAI} checked={valid} onChange={(e) => setConsent(e.target.checked ? now : null)} data-testid="preview-consent" />
          Участник согласен отправить именно этот контекст провайдеру «{provider}» для отчёта «{audience === 'facilitator' ? 'проводник' : 'участник'}»
        </label>
      </div>
      {!participant.consentAI && <p className="muted small">Участник не дал общего согласия на внешний AI (раздел «Согласия»).</p>}
      {consent && !valid && <p className="warn small" data-testid="preview-consent-stale">Контекст или провайдер изменились: нужно новое согласие.</p>}
      <button type="button" disabled title="Внешние провайдеры выключены">Отправить (недоступно: внешние провайдеры выключены)</button>
    </details>
  );
}
