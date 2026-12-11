import { ProviderError } from '../../src/ai/providers/types';

/** Combines the caller's signal with a timeout; returns the signal and a cleanup. */
export function withTimeout(signal: AbortSignal | undefined, ms: number): { signal: AbortSignal; timedOut: () => boolean; done: () => void } {
  const ctrl = new AbortController();
  let timed = false;
  const t = setTimeout(() => { timed = true; ctrl.abort(); }, ms);
  const onAbort = () => ctrl.abort();
  if (signal) { if (signal.aborted) ctrl.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  return { signal: ctrl.signal, timedOut: () => timed, done: () => { clearTimeout(t); signal?.removeEventListener('abort', onAbort); } };
}

/** Maps an HTTP status to a safe error code; never forwards provider error bodies. */
export function statusError(provider: string, status: number | undefined): ProviderError {
  if (status === 401 || status === 403) return new ProviderError(`${provider}: authentication failed`, 'auth');
  if (status === 429) return new ProviderError(`${provider}: rate limited`, 'rate_limited');
  if (status === 408) return new ProviderError(`${provider}: timeout`, 'timeout');
  return new ProviderError(`${provider}: HTTP ${status ?? 'error'}`, 'http');
}

export function abortError(provider: string, timedOut: boolean): ProviderError {
  return timedOut ? new ProviderError(`${provider}: timeout`, 'timeout') : new ProviderError(`${provider}: request cancelled`, 'aborted');
}

export function systemAndUser(messages: { role: string; content: string }[]): { system: string; user: string } {
  return {
    system: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n'),
    user: messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n\n'),
  };
}
