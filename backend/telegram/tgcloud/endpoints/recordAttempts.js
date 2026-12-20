/* Batch grade at most one visible page (10 answers). All inputs and grades are
 * validated before new writes; new question keys are fetched in ONE Turso
 * request. Every attempt remains idempotent and server-graded. Profile/recent
 * activity is assembled once after the batch instead of once per answer. */

import { EndpointError } from 'sdk';
import { configured } from '../lib/turso.js';
import { rawQuestionsByUids } from '../lib/question-store.js';
import {
  appendAttempt, ensureTelegramProfile, profilePayload,
  replayAttempt, requireTelegramUser
} from '../lib/users.js';
import { validateAttemptInput, gradeValidAttempt, savedAttemptResponse } from '../lib/attempt-validation.js';

export default async function (input, ctx) {
  const { user, chat } = requireTelegramUser(ctx);
  const source = input && Array.isArray(input.attempts) ? input.attempts : [];
  if (!source.length || source.length > 10) {
    throw new EndpointError('Submit between 1 and 10 answers.', { code: 'INVALID_BATCH' });
  }
  const valid = source.map(validateAttemptInput);
  if (new Set(valid.map(attempt => attempt.attemptId)).size !== valid.length) {
    throw new EndpointError('Attempt ids must be unique within a batch.', { code: 'INVALID_BATCH' });
  }
  let currentProfile = await ensureTelegramProfile(user, chat);
  const completed = new Map();
  const pending = [];
  for (const attempt of valid) {
    const replay = await replayAttempt(currentProfile, user, attempt, { deferProfile: true });
    if (replay) {
      completed.set(attempt.attemptId, { saved: replay, grade: null });
      currentProfile = replay.profileRow || currentProfile;
    } else pending.push(attempt);
  }

  let readRoundTrips = 0;
  if (pending.length) {
    if (!configured()) throw new EndpointError('Question database is not configured.', { code: 'DB_NOT_CONFIGURED' });
    const rawQuestions = await rawQuestionsByUids(pending.map(attempt => attempt.questionUid));
    readRoundTrips = 1;
    // Grade the entire batch before the first new attempt write.
    for (const attempt of pending) {
      const raw = rawQuestions.get(attempt.questionUid);
      if (!raw) throw new EndpointError('Question not found: ' + attempt.questionUid, { code: 'QUESTION_NOT_FOUND' });
      completed.set(attempt.attemptId, { attempt, raw, grade: gradeValidAttempt(attempt, raw) });
    }
    for (const attempt of pending) {
      const item = completed.get(attempt.attemptId);
      const saved = await appendAttempt(currentProfile, user, attempt, item.grade, {
        deferProfile: true, replayChecked: true
      });
      item.saved = saved;
      currentProfile = saved.profileRow || currentProfile;
    }
  }

  const attempts = valid.map(attempt => {
    const item = completed.get(attempt.attemptId);
    const response = savedAttemptResponse(item.saved, item.grade);
    delete response.profile;
    delete response.progress;
    delete response.recentAttempts;
    return response;
  });
  const profile = await profilePayload(currentProfile, user);
  return {
    ok: true, attempts, profile: profile.profile, progress: profile.progress,
    recentAttempts: profile.recentAttempts, readRoundTrips,
    returnedQuestions: pending.length
  };
}
