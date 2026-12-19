/* Return the verified user's latest saved attempt for each requested question.
 * This lets a closed/reopened Mini App restore its place without trusting a
 * browser-supplied account id.  Answer keys are read from Turso server-side. */

import { db, EndpointError } from 'sdk';
import { and, desc, eq, inArray } from 'sdk/db';
import { telegramAttempts } from '../schema.js';
import { configured, query } from '../lib/turso.js';
import { normalizeAnswer, withQuestionType } from '../lib/answers.js';
import { ensureTelegramProfile, requireTelegramUser } from '../lib/users.js';

function parseData(value) {
  try { return JSON.parse(value); } catch (error) { return null; }
}

export default async function (input, ctx) {
  const { user, chat } = requireTelegramUser(ctx);
  const uids = input && Array.isArray(input.questionUids) ? input.questionUids : [];
  if (!uids.length || uids.length > 50 || uids.some(uid => typeof uid !== 'string' || !uid || uid.length > 300)) {
    throw new EndpointError('Invalid question list.', { code: 'INVALID_QUESTIONS' });
  }
  const questionUids = Array.from(new Set(uids));
  const profile = await ensureTelegramProfile(user, chat);
  const rows = await db.select().from(telegramAttempts)
    .where(and(
      eq(telegramAttempts.accountId, profile.accountId),
      inArray(telegramAttempts.questionUid, questionUids)
    ))
    .orderBy(desc(telegramAttempts.createdAt)).all();

  const latest = new Map();
  rows.forEach(row => {
    if (!latest.has(row.questionUid)) latest.set(row.questionUid, row);
  });

  const keys = new Map();
  if (configured() && latest.size) {
    const placeholders = questionUids.map(() => '?').join(',');
    const result = await query('SELECT uid, data, type FROM questions WHERE uid IN (' + placeholders + ')', questionUids);
    result.rows.forEach(row => {
      const raw = withQuestionType(parseData(row[1]), row[2]);
      if (raw) {
        const normalized = normalizeAnswer(raw);
        keys.set(row[0], {
          correctLabels: normalized.correctLabels,
          answerInferred: normalized.answerInferred,
          answerText: normalized.answerText
        });
      }
    });
  }

  return {
    ok: true,
    attempts: Array.from(latest.entries()).map(([questionUid, row]) => {
      const key = keys.get(questionUid) || { correctLabels: [], answerInferred: false, answerText: '' };
      return {
        questionUid,
        id: row.id,
        answer: row.answer,
        correct: !!row.correct,
        gradeable: row.gradingMode !== 'self',
        gradingMode: row.gradingMode || 'server',
        correctLabels: Array.isArray(row.correctLabels) ? row.correctLabels : key.correctLabels,
        answerInferred: row.answerInferred != null ? !!row.answerInferred : !!key.answerInferred,
        answerText: row.answerText != null ? row.answerText : (key.answerText || ''),
        xpAwarded: Number(row.xpAwarded) || 0,
        mode: row.mode || 'practice',
        createdAt: Number(row.createdAt) || 0
      };
    })
  };
}
