import { nameVariants } from './names';
import { canonicalJson } from '../lib/canonical';
import type { SessionBundle } from '../db/repo';
import type { AiContext } from './contextBuilder';

/**
 * Stage D7: privacy helpers.
 * - hiddenTextsFor: texts in the journal that are NOT part of this audience's
 *   AI context (private notes, other participants' data, facilitator-only notes).
 *   The output validator rejects any answer that contains them.
 * - pseudonymize: before data leaves the device, replace participant names
 *   and the session title; the mapping never leaves the device.
 */

const MIN_LEN = 8;

export function hiddenTextsFor(bundle: Pick<SessionBundle, 'participants' | 'reflections' | 'intents'>, ctx: AiContext): string[] {
  const visible = canonicalJson(ctx);
  const candidates: string[] = [];
  for (const r of bundle.reflections) candidates.push(r.text);
  for (const p of bundle.participants) candidates.push(p.initialIntent);
  for (const i of bundle.intents) {
    candidates.push(i.newIntent, i.reason, i.insight, i.facilitatorComment);
    if (i.kind === 'final') candidates.push(i.answerToInitialQuestion, i.openQuestions, i.nextActions);
  }
  const uniq = new Set<string>();
  for (const c of candidates) {
    const t = (c ?? '').trim();
    if (t.length < MIN_LEN) continue;
    if (visible.includes(JSON.stringify(t).slice(1, -1))) continue;
    uniq.add(t);
  }
  return [...uniq];
}

export interface Pseudonymized {
  context: AiContext;
  /** Real names replaced — kept on the device; used by the leak check. */
  replacedNames: string[];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function mapStrings(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === 'string') return f(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, f)]));
  return v;
}

export function pseudonymize(ctx: AiContext, bundle: Pick<SessionBundle, 'participants' | 'session'>): Pseudonymized {
  const selfName = ctx.participant.alias.trim();
  // D11.3: case forms and common diminutives too («Аня», «Анне», «Сашей»).
  const selfSet = new Set(nameVariants(selfName));
  const others = new Set(bundle.participants.filter((p) => p.displayName.trim() !== selfName).flatMap((p) => nameVariants(p.displayName)));
  for (const n of others) selfSet.delete(n); // a form shared with another participant is not "self"
  const names = [...new Set([...selfSet, ...others])].filter((n) => n.length >= 2).sort((a, b) => b.length - a.length);
  const title = bundle.session.title.trim();
  const rx = names.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${names.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'gu') : null;
  const f = (s: string) => {
    let out = title.length >= 2 ? s.split(title).join('Сессия') : s;
    if (rx) out = out.replace(rx, (m) => (selfSet.has(m) ? 'Участник' : 'другой участник'));
    return out;
  };
  const context = mapStrings(ctx, f) as AiContext;
  context.participant = { ...context.participant, alias: 'Участник' };
  context.session = { ...context.session, title: 'Сессия' };
  return { context, replacedNames: names.filter((n) => canonicalJson(ctx).includes(n)) };
}
