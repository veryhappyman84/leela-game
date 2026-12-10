import { describe, expect, it } from 'vitest';
import { aiAllowed, inReport, pdfAllowed, visibleTo } from '../src/domain/access';
import { defaultPermissions, type Reflection } from '../src/domain/model';

const ids = ['A', 'B'];
function note(extra: Partial<Reflection>): Reflection {
  return {
    id: 'n', sessionId: 's', participantId: 'A', eventId: null, authorRole: 'player', authorId: 'A', text: 't',
    visibility: 'facilitator', permissions: defaultPermissions(), permissionsUpdatedAt: null, createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

describe('note access control', () => {
  it('visibility levels', () => {
    const fac = { role: 'facilitator' as const };
    const a = { role: 'participant' as const, participantId: 'A' };
    const b = { role: 'participant' as const, participantId: 'B' };
    expect(visibleTo(note({ visibility: 'private' }), a, ids)).toBe(true);
    expect(visibleTo(note({ visibility: 'private' }), fac, ids)).toBe(false);
    expect(visibleTo(note({ visibility: 'facilitator' }), fac, ids)).toBe(true);
    expect(visibleTo(note({ visibility: 'facilitator' }), b, ids)).toBe(false);
    const facNote = note({ authorRole: 'facilitator', authorId: 'f', visibility: 'participant' });
    expect(visibleTo(facNote, a, ids)).toBe(true);
    expect(visibleTo(facNote, b, ids)).toBe(false);
    expect(visibleTo(note({ visibility: 'group' }), b, ids)).toBe(true);
  });

  it('private notes are excluded by default everywhere', () => {
    const n = note({ visibility: 'private' });
    expect(inReport(n, 'participant', 'A', ids)).toBe(false);
    expect(inReport(n, 'facilitator', 'A', ids)).toBe(false);
    expect(aiAllowed(n, 'participant', 'A', ids)).toBe(false);
  });

  it('"include" (author consent) extends a private note to one report only; AI still needs its own consent', () => {
    const n = note({ visibility: 'private', permissions: { ...defaultPermissions(), facilitatorReport: 'include' } });
    expect(inReport(n, 'facilitator', 'A', ids)).toBe(true);
    expect(inReport(n, 'participant', 'A', ids)).toBe(false);
    expect(aiAllowed(n, 'facilitator', 'A', ids)).toBe(false);
    expect(aiAllowed({ ...n, permissions: { ...n.permissions, ai: 'include' } }, 'facilitator', 'A', ids)).toBe(true);
  });

  it('facilitator-only notes never reach the participant report by default', () => {
    const f = note({ authorRole: 'facilitator', authorId: 'f', visibility: 'facilitator' });
    expect(inReport(f, 'facilitator', 'A', ids)).toBe(true);
    expect(inReport(f, 'participant', 'A', ids)).toBe(false);
    expect(inReport({ ...f, visibility: 'participant' }, 'participant', 'A', ids)).toBe(true);
  });

  it('personal reports never contain another participant\'s notes, even group ones', () => {
    const bNote = note({ participantId: 'B', authorId: 'B', visibility: 'group', permissions: { ...defaultPermissions(), participantReport: 'include' } });
    expect(inReport(bNote, 'participant', 'A', ids)).toBe(false);
    expect(inReport(bNote, 'facilitator', 'A', ids)).toBe(false);
  });

  it('exclude wins; pdf permission is independent', () => {
    const n = note({ visibility: 'group', permissions: { ...defaultPermissions(), pdf: 'exclude' } });
    expect(inReport(n, 'participant', 'A', ids)).toBe(true);
    expect(pdfAllowed(n, 'participant', 'A', ids)).toBe(false);
    const x = note({ visibility: 'group', permissions: { ...defaultPermissions(), participantReport: 'exclude' } });
    expect(inReport(x, 'participant', 'A', ids)).toBe(false);
  });
});
