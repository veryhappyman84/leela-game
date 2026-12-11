import { useState } from 'react';
import {
  clearAiSettings, DEFAULT_AI_SETTINGS, fetchGatewayStatus, loadAiSettings, saveAiSettings, validateGatewayUrl,
  type AiSettings, type GatewayStatus,
} from '../ai/settings';

const NETWORK_RU: Record<string, string> = { none: 'без сети', local: 'этот компьютер', external: 'внешний сервис' };

/** Stage D11.6: AI provider settings (this device only). */
export function SettingsPage() {
  const [s, setS] = useState<AiSettings>(() => loadAiSettings());
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const urlOk = validateGatewayUrl(s.gatewayUrl) !== null;
  const set = (patch: Partial<AiSettings>) => { setS({ ...s, ...patch }); setMsg(null); };

  return (
    <div className="stack" data-testid="settings-page">
      <h1>Настройки AI</h1>
      <p className="muted">Настройки хранятся только в этом браузере. API-ключи облачных сервисов здесь не вводятся: они задаются
        только в окружении локального сервера. Облачные провайдеры в этом проекте не включены.</p>

      <fieldset>
        <legend>Провайдер</legend>
        <label className="check"><input type="radio" name="provider" checked={s.provider === 'mock'} onChange={() => set({ provider: 'mock' })} />
          Mock — тестовый, без ИИ и без сети (по умолчанию)</label>
        <label className="check"><input type="radio" name="provider" checked={s.provider === 'ollama'} onChange={() => set({ provider: 'ollama' })} />
          Локальная модель (Ollama) через локальный сервер — данные не покидают компьютер</label>
        <label className="check"><input type="checkbox" checked={s.localProvidersEnabled} onChange={(e) => set({ localProvidersEnabled: e.target.checked })} />
          Разрешить локальные модели</label>
      </fieldset>

      <fieldset>
        <legend>Локальный сервер</legend>
        <label>Адрес (только этот компьютер)
          <input value={s.gatewayUrl} onChange={(e) => set({ gatewayUrl: e.target.value })} aria-invalid={!urlOk} placeholder="http://127.0.0.1:8787" />
        </label>
        {!urlOk && <p className="warn small" data-testid="gateway-url-error">Допустимы только 127.0.0.1, localhost или [::1] без пути и параметров.</p>}
        <label>Токен локального сервера (задаётся при запуске сервера; это не ключ облачного API)
          <input type="password" autoComplete="off" value={s.gatewayToken} onChange={(e) => set({ gatewayToken: e.target.value })} />
        </label>
      </fieldset>

      <div className="toolbar">
        <button className="primary" disabled={!urlOk} onClick={() => {
          try { setS(saveAiSettings(s)); setMsg({ ok: true, text: 'Сохранено' }); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
        }}>Сохранить</button>
        <button disabled={!urlOk || busy} data-testid="gateway-check" onClick={async () => {
          setBusy(true);
          try { setStatus(await fetchGatewayStatus(s)); } finally { setBusy(false); }
        }}>Проверить сервер</button>
        <button onClick={() => { clearAiSettings(); setS({ ...DEFAULT_AI_SETTINGS }); setStatus(null); setMsg({ ok: true, text: 'Настройки сброшены' }); }}>Сбросить</button>
      </div>
      {msg && <p role="status" className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}

      {status && (
        <section data-testid="gateway-status">
          <h2>Состояние сервера</h2>
          {!status.reachable ? <p className="warn">{status.error}</p> : (
            <>
              <table>
                <thead><tr><th>Провайдер</th><th>Сеть</th><th>Модель</th><th>Ключ на сервере</th><th>Доступен</th><th>Причина</th></tr></thead>
                <tbody>
                  {status.providers.map((p) => (
                    <tr key={p.kind}>
                      <td>{p.kind}{p.paid ? ' (платный)' : ''}</td>
                      <td>{NETWORK_RU[p.network] ?? p.network}</td>
                      <td>{p.model ?? '—'}</td>
                      <td>{p.kind === 'openai' || p.kind === 'anthropic' ? (p.apiKeyConfigured ? 'задан' : 'нет') : '—'}</td>
                      <td>{p.usable ? 'да' : 'нет'}</td>
                      <td>{p.blockReason ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {status.ollama && <p>Ollama: {status.ollama.available ? 'готова' : `недоступна — ${status.ollama.reason ?? 'причина неизвестна'}`}
                {status.ollama.models?.length ? ` · модели: ${status.ollama.models.join(', ')}` : ''}</p>}
            </>
          )}
        </section>
      )}
      <p className="muted small">Установка локальной модели: LOCAL_AI_SETUP.md. Запуск сервера: docs/SERVER_SETUP.md.</p>
    </div>
  );
}
