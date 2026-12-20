/* Record one Mini App answer. The question is read back from Turso and graded
 * on the server; client-supplied correctness, XP, role and user id are ignored.
 * Random attempt ids make retries idempotent. Batch submissions share the same
 * validation module in lib/attempt-validation.js. */

import { EndpointError } from 'sdk';
import { configured } from '../lib/turso.js';
import { rawQuestionsByUids } from '../lib/question-store.js';
import { ensureTelegramProfile, replayAttempt, requireTelegramUser, appendAttempt } from '../lib/users.js';
import { validateAttemptInput, gradeValidAttempt, savedAttemptResponse } from '../lib/attempt-validation.js';

function fail(message, code) {
  throw new EndpointError(message, { code });
}

export default async function (input, ctx) {
  const { user, chat } = requireTelegramUser(ctx);
  const valid = validateAttemptInput(input);
  const profile = await ensureTelegramProfile(user, chat);
  const replay = await replayAttempt(profile, user, valid);
  if (replay) return savedAttemptResponse(replay, null);
  if (!configured()) fail('Question database is not configured.', 'DB_NOT_CONFIGURED');
  const questions = await rawQuestionsByUids([valid.questionUid]);
  const raw = questions.get(valid.questionUid);
  if (!raw) fail('Question not found.', 'QUESTION_NOT_FOUND');
  const grade = gradeValidAttempt(valid, raw);
  const saved = await appendAttempt(profile, user, valid, grade);
  return savedAttemptResponse(saved, grade);
}
