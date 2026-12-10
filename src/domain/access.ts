import type { NotePermissions, Reflection, ReportAudience } from './model';

/**
 * Note access rules (Stage C privacy decision).
 *
 * Visibility says who may READ a note; permissions say where it may be USED.
 * "default" follows visibility (and never includes private notes); "include"
 * is the author's explicit consent and may go beyond visibility; "exclude" wins.
 * A personal report only ever contains notes about its own participant.
 */

export type Reader = { role: 'facilitator' } | { role: 'participant'; participantId: string };

export function isAuthor(note: Reflection, reader: Reader): boolean {
  if (note.authorRole === 'facilitator') return reader.role === 'facilitator';
  return reader.role === 'participant' && reader.participantId === note.participantId;
}

/** May this reader see the note at all, by visibility alone? */
export function visibleTo(note: Reflection, reader: Reader, sessionParticipantIds: readonly string[]): boolean {
  if (isAuthor(note, reader)) return true;
  switch (note.visibility) {
    case 'private':
      return false;
    case 'facilitator':
      return reader.role === 'facilitator';
    case 'participant':
      return reader.role === 'facilitator' || reader.participantId === note.participantId;
    case 'group':
      return reader.role === 'facilitator' || sessionParticipantIds.includes(reader.participantId);
  }
}

const readerFor = (audience: ReportAudience, participantId: string): Reader =>
  audience === 'facilitator' ? { role: 'facilitator' } : { role: 'participant', participantId };

function allowedBy(value: NotePermissions[keyof NotePermissions], note: Reflection, visible: boolean): boolean {
  if (value === 'exclude') return false;
  if (value === 'include') return true;
  return note.visibility !== 'private' && visible;
}

/** Is the note part of the report for (participant, audience)? */
export function inReport(note: Reflection, audience: ReportAudience, participantId: string, sessionParticipantIds: readonly string[]): boolean {
  if (note.participantId !== participantId) return false;
  const visible = visibleTo(note, readerFor(audience, participantId), sessionParticipantIds);
  const perm = audience === 'participant' ? note.permissions.participantReport : note.permissions.facilitatorReport;
  return allowedBy(perm, note, visible);
}

/** Usable in the AI context for this audience: must be in the report AND allowed for AI. */
export function aiAllowed(note: Reflection, audience: ReportAudience, participantId: string, ids: readonly string[]): boolean {
  return inReport(note, audience, participantId, ids) && allowedBy(note.permissions.ai, note, true);
}

/** Printable in the PDF for this audience: must be in the report AND allowed for PDF. */
export function pdfAllowed(note: Reflection, audience: ReportAudience, participantId: string, ids: readonly string[]): boolean {
  return inReport(note, audience, participantId, ids) && allowedBy(note.permissions.pdf, note, true);
}
