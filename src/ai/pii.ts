import type { AiContext } from './contextBuilder';
import { nameVariants } from './names';

/**
 * Stage D10 / K10: detection of potentially sensitive information in the
 * context that would leave the device, and redaction of an EXPORTED COPY.
 *
 * Heuristic only: automatic filtering does not guarantee anonymity. Replacing
 * names is not full anonymisation. The facilitator reviews the preview before
 * any external send; original records are never modified.
 */

export type SensitiveType =
  | 'known_name' | 'possible_name' | 'third_party_reference' | 'phone' | 'email' | 'address'
  | 'birth_date' | 'date' | 'medical' | 'financial' | 'identifier' | 'organization' | 'age';

export interface SensitiveFinding { type: SensitiveType; start: number; end: number; text: string }
export interface ContextFinding extends SensitiveFinding { path: string; value: string }

export const SENSITIVE_LABELS: Record<SensitiveType, string> = {
  known_name: 'имя участника',
  possible_name: 'возможное имя или фамилия',
  third_party_reference: 'третье лицо (родственник, коллега…)',
  phone: 'телефон',
  email: 'email',
  address: 'адрес',
  birth_date: 'дата рождения',
  date: 'дата',
  medical: 'медицинские сведения',
  financial: 'финансовые сведения',
  identifier: 'идентификатор (документ, карта, счёт)',
  organization: 'место работы или учёбы (косвенный идентификатор)',
  age: 'возраст',
};

const RX: { type: SensitiveType; re: RegExp }[] = [
  { type: 'email', re: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g },
  { type: 'phone', re: /(?:\+7|\b8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}\b|\+\d{1,3}[\s-]?\(?\d{2,4}\)?[\s-]?\d{3}[\s-]?\d{2,4}(?:[\s-]?\d{2,4})?/g },
  { type: 'identifier', re: /\b(?:\d[ -]?){16}\b|\b(?:паспорт|снилс|инн|полис|счёт|счет|карта)\s*(?:№|n|номер)?\s*[\d -]{6,}/gi },
  { type: 'birth_date', re: /(?:родил(?:ся|ась)|дата рождения|д\.\s?р\.)[^.;\n]{0,30}?\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|(?:родил(?:ся|ась)|дата рождения)\s+\d{1,2}\s+[а-яё]+(?:\s+\d{4})?/gi },
  { type: 'date', re: /\b\d{1,2}[./]\d{1,2}[./](?:19|20)\d{2}\b/g },
  { type: 'address', re: /(?:\b(?:ул|пр|пер|просп|наб|бул|д|кв|корп)\.\s*[А-ЯЁA-Z0-9][^,;\n]{0,40}|\b(?:улиц[аеуы]|проспект[а-я]*|переул[а-я]*|набережн[а-я]*)\s+[А-ЯЁ][^,;\n]{0,40})/g },
  { type: 'medical', re: /[^.;\n]{0,20}\b(?:диагноз\w*|болезн\w*|болен|больна|заболева\w*|лекарств\w*|таблетк\w*|антидепрессант\w*|депресси\w*|тревожн\w* расстройств\w*|психиатр\w*|терапевт\w*|онколог\w*|беременн\w*|операци[яиюей]|инвалидност\w*|госпитал\w*|врач\w*)\b[^.;\n]{0,20}/gi },
  { type: 'financial', re: /[^.;\n]{0,20}\b(?:долг\w*|кредит\w*|ипотек\w*|зарплат\w*|доход\w*|банкрот\w*|займ\w*|заём|задолженност\w*)\b[^.;\n]{0,20}|\b\d[\d\s]{2,}\s?(?:₽|руб\w*|\$|€|usd|eur)/gi },
  { type: 'organization', re: /(?:работа\w*|учу\w*|уч(?:ится|илась|ился)|служ\w*)\s+(?:в|во|на)\s+(?:компани\w*|фирм\w*|банк\w*|школ\w*|университет\w*|институт\w*|больниц\w*|поликлиник\w*)?\s*[«"]?[А-ЯЁA-Z][^,.;\n]{0,40}|(?:компани\w*|фирм\w*|банк\w*|завод\w*|организаци\w*)\s+[«"][^»"]{1,40}[»"]|(?:школ\w*|гимнази\w*|лице\w*|детск\w* сад\w*)\s*№\s*\d+/gi },
  { type: 'age', re: /\b(?:мне|ему|ей|ему уже|ей уже|мне уже)\s+\d{1,2}\s+(?:год\w*|лет)\b|\b\d{1,2}[- ]?(?:летн\w*)\b/gi },
  { type: 'third_party_reference', re: /\b(?:брат\w*|сестр\w*|мам\w*|папа|папы|папе|мать|матери|отец|отца|отцу|муж\w*|жен[аыуе]|жёна|сын\w*|доч\w*|бабушк\w*|дедушк\w*|начальни\w*|руководител\w*|коллег\w*|друг[а-я]*|подруг\w*|партн[её]р\w*|родител\w*)\b/gi },
];

/** Unicode word boundary (JS `\b` only knows ASCII letters). */
const UB = '(?:(?<![\\p{L}\\p{N}])(?=[\\p{L}\\p{N}])|(?<=[\\p{L}\\p{N}])(?![\\p{L}\\p{N}]))';
for (const r of RX) r.re = new RegExp(r.re.source.split('\\b').join(UB).split('\\w*').join('\\p{L}*'), r.re.flags.includes('u') ? r.re.flags : `${r.re.flags}u`);

/** Capitalised words that are not names in this app's texts. */
const NOT_NAMES = new Set(['Участник', 'Участника', 'Сессия', 'Сессии', 'Initial', 'Intent', 'Final', 'Intermediate', 'Стрела', 'Змея', 'Лила', 'Личное', 'Ход', 'Клетка', 'Мне', 'Я', 'Как', 'Что', 'Это', 'Но', 'И', 'А']);
const NAME = /(?<=[^.!?\n«"]\s)([А-ЯЁ][а-яё]{2,}(?:\s[А-ЯЁ][а-яё]{2,})?)/g;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function detectSensitive(text: string, knownNames: readonly string[] = []): SensitiveFinding[] {
  const out: SensitiveFinding[] = [];
  const add = (type: SensitiveType, m: RegExpExecArray) => out.push({ type, start: m.index, end: m.index + m[0].length, text: m[0].trim() });
  const names = [...new Set(knownNames.flatMap((n) => nameVariants(n)))].sort((a, b) => b.length - a.length);
  if (names.length) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(${names.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
    for (const m of text.matchAll(re)) add('known_name', m as RegExpExecArray);
  }
  for (const { type, re } of RX) for (const m of text.matchAll(re)) add(type, m as RegExpExecArray);
  for (const m of text.matchAll(NAME)) {
    const w = m[1];
    if (NOT_NAMES.has(w.split(' ')[0])) continue;
    if (out.some((f) => f.start <= m.index! && f.end >= m.index! + w.length)) continue;
    add('possible_name', m as RegExpExecArray);
  }
  // date inside a birth_date finding is the same thing
  return out.filter((f) => !(f.type === 'date' && out.some((g) => g.type === 'birth_date' && g.start <= f.start && g.end >= f.end)))
    .sort((a, b) => a.start - b.start || a.type.localeCompare(b.type));
}

/** Parts of the context written by people (scanned); content cards, ids and rules are not. */
const SCANNED = [/^session\.title$/, /^participant\./, /^intentEvolution\.recordedFacts\.(initialIntent|latestWording|records\.\d+\.(previous|next|reason|insight|facilitatorComment|final\.\w+))$/, /^reflections\.\d+\.text$/];

function walk(v: unknown, path: string, f: (p: string, s: string) => void) {
  if (typeof v === 'string') { f(path, v); return; }
  if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}.${i}`, f)); return; }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k, f);
}

export function scanContext(ctx: AiContext, knownNames: readonly string[] = []): ContextFinding[] {
  const out: ContextFinding[] = [];
  walk(ctx, '', (p, s) => {
    if (!SCANNED.some((r) => r.test(p))) return;
    for (const f of detectSensitive(s, knownNames)) out.push({ ...f, path: p, value: s });
  });
  return out;
}

export interface RedactionDecision {
  path: string;
  /** exclude: replace the whole field; replace: substitute one fragment. */
  action: 'exclude' | 'replace';
  fragment?: string;
  replacement?: string;
}

export const EXCLUDED_MARK = '[исключено проводником]';

/** Returns a redacted COPY of the context; the input (and the journal) is untouched. */
export function redactContext(ctx: AiContext, decisions: readonly RedactionDecision[]): AiContext {
  const copy = structuredClone(ctx) as unknown as Record<string, unknown>;
  for (const d of decisions) {
    const keys = d.path.split('.');
    let node: unknown = copy;
    for (const k of keys.slice(0, -1)) node = (node as Record<string, unknown> | undefined)?.[k];
    const last = keys[keys.length - 1];
    const holder = node as Record<string, unknown> | undefined;
    if (!holder || typeof holder[last] !== 'string') continue;
    if (d.action === 'exclude') holder[last] = EXCLUDED_MARK;
    else if (d.fragment) holder[last] = (holder[last] as string).split(d.fragment).join(d.replacement ?? '[скрыто]');
  }
  return copy as unknown as AiContext;
}
