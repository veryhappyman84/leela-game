/**
 * Safe server log: structured metadata only. Request/response content, contexts,
 * names, notes and keys are never logged — only ids of fixed vocabularies and numbers.
 */
export interface LogEvent {
  event: string;
  route?: string;
  status?: number;
  provider?: string;
  task?: string;
  code?: string;
  ms?: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
}

export type Logger = (e: LogEvent) => void;

const ALLOWED = new Set(['event', 'route', 'status', 'provider', 'task', 'code', 'ms', 'inputTokens', 'outputTokens']);

export function safeLogger(sink: (line: string) => void = (l) => console.log(l)): Logger {
  return (e) => {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(e)) if (ALLOWED.has(k) && (typeof v === 'number' || (typeof v === 'string' && v.length <= 64) || v === null)) clean[k] = v;
    sink(JSON.stringify(clean));
  };
}
