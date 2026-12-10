/**
 * SSRF protection: the server only calls fixed, allow-listed provider endpoints.
 * User input never supplies a URL; an operator may override an endpoint through
 * the environment, but only within the allow list below.
 */

export type ServerProviderKind = 'openai' | 'anthropic' | 'ollama';

export const DEFAULT_ENDPOINTS: Record<ServerProviderKind, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  ollama: 'http://127.0.0.1:11434',
};

const CLOUD_HOSTS: Record<'openai' | 'anthropic', string> = { openai: 'api.openai.com', anthropic: 'api.anthropic.com' };
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export class EndpointError extends Error {}

/** Returns the normalised endpoint or throws EndpointError. */
export function validateEndpoint(kind: ServerProviderKind, raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new EndpointError(`${kind}: endpoint is not a valid URL`); }
  if (u.username || u.password) throw new EndpointError(`${kind}: credentials in URL are not allowed`);
  if (u.search || u.hash) throw new EndpointError(`${kind}: query and fragment are not allowed`);
  if (kind === 'ollama') {
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new EndpointError('ollama: http(s) only');
    if (!LOOPBACK.has(u.hostname)) throw new EndpointError('ollama: only this computer (127.0.0.1, localhost, ::1) is allowed');
  } else {
    if (u.protocol !== 'https:') throw new EndpointError(`${kind}: https only`);
    if (u.hostname !== CLOUD_HOSTS[kind]) throw new EndpointError(`${kind}: host ${u.hostname} is not allowed`);
    if (u.port && u.port !== '443') throw new EndpointError(`${kind}: port not allowed`);
  }
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}
