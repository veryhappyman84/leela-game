/**
 * Stage D11.3 (K10): name variants for pseudonymisation and PII detection.
 * Russian case forms of the given name and common diminutives, so that
 * «Аня», «Анечке», «Сашей» are replaced like «Анна», «Александр».
 * Heuristic: unusual names, nicknames and descriptions are still not caught —
 * the facilitator's preview remains required.
 */

/** Common Russian names → frequent diminutive / short forms (nominative). */
const DIMINUTIVES: Record<string, string[]> = {
  'Александр': ['Саша', 'Саня', 'Шура', 'Сашка', 'Санёк', 'Алекс'],
  'Александра': ['Саша', 'Шура', 'Сашенька', 'Аля'],
  'Алексей': ['Лёша', 'Леша', 'Алёша', 'Алеша', 'Лёха', 'Леха'],
  'Анастасия': ['Настя', 'Настенька', 'Ася'],
  'Анна': ['Аня', 'Анечка', 'Анюта', 'Нюра', 'Аннушка', 'Анька'],
  'Андрей': ['Андрюша', 'Дрон'],
  'Антон': ['Антоша', 'Тоша'],
  'Борис': ['Боря', 'Борька'],
  'Валентина': ['Валя'],
  'Валерия': ['Лера', 'Валера'],
  'Василий': ['Вася'],
  'Вера': ['Верочка'],
  'Виктор': ['Витя'],
  'Виктория': ['Вика'],
  'Владимир': ['Володя', 'Вова', 'Вовка'],
  'Галина': ['Галя'],
  'Григорий': ['Гриша'],
  'Дарья': ['Даша'],
  'Дмитрий': ['Дима', 'Митя'],
  'Евгений': ['Женя'],
  'Евгения': ['Женя'],
  'Екатерина': ['Катя', 'Катюша'],
  'Елена': ['Лена', 'Леночка'],
  'Иван': ['Ваня'],
  'Игорь': ['Игорёк'],
  'Ирина': ['Ира', 'Ирочка'],
  'Кирилл': ['Киря'],
  'Ксения': ['Ксюша'],
  'Лариса': ['Лара'],
  'Любовь': ['Люба'],
  'Людмила': ['Люда', 'Мила'],
  'Максим': ['Макс'],
  'Маргарита': ['Рита'],
  'Мария': ['Маша', 'Машенька', 'Маня'],
  'Михаил': ['Миша'],
  'Надежда': ['Надя'],
  'Наталья': ['Наташа'],
  'Наталия': ['Наташа'],
  'Николай': ['Коля'],
  'Нина': ['Ниночка'],
  'Олег': ['Олежка'],
  'Ольга': ['Оля'],
  'Павел': ['Паша'],
  'Пётр': ['Петя'],
  'Петр': ['Петя'],
  'Полина': ['Поля'],
  'Роман': ['Рома'],
  'Светлана': ['Света'],
  'Сергей': ['Серёжа', 'Сережа'],
  'Софья': ['Соня'],
  'София': ['Соня'],
  'Станислав': ['Стас'],
  'Татьяна': ['Таня'],
  'Тамара': ['Тома'],
  'Юлия': ['Юля'],
  'Юрий': ['Юра'],
  'Яна': ['Яночка'],
};

/** Russian case forms of one name (approximate, by ending). */
export function caseForms(name: string): string[] {
  const n = name.trim();
  if (n.length < 2 || !/^[А-ЯЁ][а-яё-]+$/u.test(n)) return [n];
  const stem = n.slice(0, -1);
  const last = n.slice(-1);
  if (last === 'а') {
    const iGen = /[гкхжчшщ]$/u.test(stem);
    const eInstr = /[жчшщц]$/u.test(stem);
    return [n, `${stem}${iGen ? 'и' : 'ы'}`, `${stem}е`, `${stem}у`, `${stem}${eInstr ? 'ей' : 'ой'}`, `${stem}${eInstr ? 'ею' : 'ою'}`];
  }
  if (last === 'я') {
    return n.endsWith('ия')
      ? [n, `${stem}и`, `${stem}ю`, `${stem}ей`, `${stem}ею`]
      : [n, `${stem}и`, `${stem}е`, `${stem}ю`, `${stem}ей`, `${stem}ею`];
  }
  if (last === 'й') return [n, `${stem}я`, `${stem}ю`, `${stem}ем`, `${stem}е`];
  if (last === 'ь') return [n, `${stem}я`, `${stem}ю`, `${stem}ем`, `${stem}е`, `${stem}и`, `${stem}ью`];
  if (/[жчшщц]$/u.test(n)) return [n, `${n}а`, `${n}у`, `${n}ем`, `${n}е`];
  if (/[бвгдзклмнпрстфх]$/u.test(n)) return [n, `${n}а`, `${n}у`, `${n}ом`, `${n}е`];
  return [n];
}

/** Given a display name ("Анна (демо)", "Анна Петрова"), returns every form to look for. */
export function nameVariants(displayName: string): string[] {
  const full = displayName.trim();
  const words = full.replace(/\([^)]*\)/g, ' ').split(/\s+/).filter((w) => /^[А-ЯЁA-Z]/u.test(w));
  const first = words[0] ?? full.split(/\s+/)[0];
  const forms = new Set<string>([full, full.split(/\s+/)[0]]);
  for (const w of words) for (const f of caseForms(w)) forms.add(f);
  const base = first?.replace(/ё/g, 'е');
  const dims = DIMINUTIVES[first] ?? DIMINUTIVES[base] ?? [];
  for (const d of dims) for (const f of caseForms(d)) forms.add(f);
  return [...forms].filter((f) => f.length >= 2);
}
