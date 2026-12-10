/**
 * Fictional demo group session used by tests and to generate docs/samples.
 * All names and texts are invented.
 */
import {
  addIntermediateIntent, addReflection, createSession, endSession, pauseSession, recordCell, recordRoll,
  resumeSession, setDiscussionTopics, setFinalIntent, startSession, updateParticipant, voidEvent, type RepoContext,
} from '../src/db/repo';
import { emptyAssessment } from '../src/domain/model';

export async function buildDemoSession(ctx: RepoContext & { tick(ms: number): void }) {
  const min = (n: number) => ctx.tick(n * 60_000);
  const { session, participants: [anna, boris] } = await createSession(ctx, {
    title: 'Демо: групповая игра', mode: 'group',
    participants: [
      { displayName: 'Анна (демо)', initialIntent: 'Понять, куда двигаться в профессии', intentCategory: 'career',
        initialRatings: { ...emptyAssessment(), intentClarity: 3, innerPeace: 4, lifeDirection: 3, readinessForChange: 6 } },
      { displayName: 'Борис (демо)', initialIntent: 'Наладить отношения с братом', intentCategory: 'relationships' },
    ],
  });
  const s = session.id;
  await startSession(ctx, s); min(2);
  await recordRoll(ctx, s, anna.id, 4); min(1);
  await recordRoll(ctx, s, boris.id, 6); min(1);
  const entry = await recordRoll(ctx, s, anna.id, 6); min(4);
  await setDiscussionTopics(ctx, s, anna.id, entry.id, ['career', 'emotions']);
  await addReflection(ctx, { sessionId: s, participantId: anna.id, eventId: entry.id, authorRole: 'player', text: 'Чувствую, что начинаю заново — как будто первый день на новой работе.', visibility: 'group' });
  await addReflection(ctx, { sessionId: s, participantId: anna.id, eventId: entry.id, authorRole: 'player', text: 'Личное: боюсь разочаровать родителей.', visibility: 'private' });
  await addReflection(ctx, { sessionId: s, participantId: anna.id, eventId: entry.id, authorRole: 'facilitator', text: 'Анна долго молчала перед ответом; предложить вернуться к теме страха.', visibility: 'facilitator' });
  await recordRoll(ctx, s, boris.id, 3); min(1);
  await addReflection(ctx, { sessionId: s, participantId: boris.id, eventId: null, authorRole: 'player', text: 'Борис: брат не звонит уже год.', visibility: 'group' });
  const wrong = await recordRoll(ctx, s, anna.id, 5); min(1);
  await voidEvent(ctx, s, wrong.id, 'ошибка ввода: на кубике 3');
  await recordRoll(ctx, s, anna.id, 3); min(6);
  await addIntermediateIntent(ctx, s, anna.id, {
    newIntent: 'Понять, чего я сама хочу от работы, а не чего ждут другие',
    reason: 'увидела, что запрос был про чужие ожидания', insight: 'дело не в выборе профессии, а в праве выбирать',
    facilitatorComment: 'Важный поворот после клетки 9', confirmedByParticipant: true,
  });
  await pauseSession(ctx, s); min(10);
  await resumeSession(ctx, s); min(1);
  await recordCell(ctx, s, anna.id, 50, 'перенос по физическому полю'); min(2);
  const arrow = await recordRoll(ctx, s, anna.id, 4); min(5);
  await setDiscussionTopics(ctx, s, anna.id, arrow.id, ['spirituality']);
  await addReflection(ctx, { sessionId: s, participantId: anna.id, eventId: arrow.id, authorRole: 'facilitator', text: 'Стрела 54→68: обсудили преданность делу как выбор, а не долг.', visibility: 'participant' });
  await setFinalIntent(ctx, s, anna.id, { newIntent: 'Выбрать одно направление и проверить его за месяц', confirmedByParticipant: true });
  await updateParticipant(ctx, anna.id, {
    finalRatings: { ...emptyAssessment(), intentClarity: 7, innerPeace: 6, lifeDirection: 6, innerConfidence: 5 },
    insights: 'Мне важнее право выбирать, чем «правильная» профессия.',
    intendedAction: 'За месяц пройти пробный проект в выбранном направлении.',
    consentAI: false, allowReportExport: true,
  });
  min(3);
  await endSession(ctx, s);
  return { sessionId: s, anna, boris };
}
