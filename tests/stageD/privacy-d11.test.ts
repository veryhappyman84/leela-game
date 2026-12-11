import { describe, expect, it } from 'vitest';
import { caseForms, nameVariants } from '../../src/ai/names';
import { detectSensitive } from '../../src/ai/pii';
import { pseudonymize } from '../../src/ai/privacy';
import { demoContexts } from './helpers';

describe('D11.3 K10: name variants', () => {
  it('case forms and diminutives', () => {
    expect(caseForms('Анна')).toEqual(expect.arrayContaining(['Анны', 'Анне', 'Анну', 'Анной']));
    expect(caseForms('Борис')).toEqual(expect.arrayContaining(['Бориса', 'Борису', 'Борисом']));
    expect(caseForms('Сергей')).toEqual(expect.arrayContaining(['Сергея', 'Сергею', 'Сергеем']));
    expect(caseForms('Мария')).toEqual(expect.arrayContaining(['Марии', 'Марию', 'Марией']));
    const v = nameVariants('Анна (демо)');
    expect(v).toEqual(expect.arrayContaining(['Анна (демо)', 'Анна', 'Аня', 'Ане', 'Анечка', 'Анечке', 'Нюра']));
    expect(nameVariants('Александр Петров')).toEqual(expect.arrayContaining(['Саша', 'Сашей', 'Петрова', 'Петрову']));
  });

  it('detection finds diminutives and case forms of known names', () => {
    const f = detectSensitive('Вчера Аня сказала Боре, что Анечке нужно время.', ['Анна', 'Борис']);
    expect(f.filter((x) => x.type === 'known_name').map((x) => x.text)).toEqual(['Аня', 'Боре', 'Анечке']);
  });

  it('indirect identifiers: workplace and age', () => {
    const types = (s: string) => detectSensitive(s).map((f) => f.type);
    expect(types('Я работаю в банке «Северный» уже пять лет.')).toContain('organization');
    expect(types('Сын учится в школе № 57.')).toContain('organization');
    expect(types('Мне 42 года, и я устала.')).toContain('age');
    expect(types('Я сегодня устала.')).toEqual([]);
  });

  it('pseudonymize replaces diminutive and case forms of self and other participants', async () => {
    const d = await demoContexts();
    const ctx = structuredClone(d.ai(d.anna.id, 'facilitator'));
    ctx.reflections = [...ctx.reflections, { ...ctx.reflections[0], text: 'Аня сказала Боре, что Анечке страшно.' }];
    const p = pseudonymize(ctx, d.bundle);
    const json = JSON.stringify(p.context);
    expect(json).not.toMatch(/Аня|Боре|Анечке/);
    expect(json).toContain('Участник сказала другой участник, что Участник страшно.');
  });
});
