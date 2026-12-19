/* Record one Mini App answer.  The question is read back from Turso and
 * graded on the server; client-supplied correctness, XP, role and user id are
 * ignored.  Random attempt ids make retries idempotent. */

import { EndpointError } from 'sdk';
import { configured, query } from '../lib/turso.js';
import { gradeAnswer, gradingCapability, isValidNumericInput, optionLabels, withQuestionType } from '../lib/answers.js';
import {
  appendAttempt,
  ensureTelegramProfile,
  replayAttempt,
  requireTelegramUser
} from '../lib/users.js';

const MODES = new Set(['practice', 'daily', 'mock', 'bookmarks']);

function fail(message, code) {
  throw new EndpointError(message, { code });
}

function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid attempt payload.', 'INVALID_ATTEMPT');
  const attemptId = String(input.attemptId || '');
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(attemptId)) fail('Invalid attempt id.', 'INVALID_ATTEMPT');
  const questionUid = String(input.questionUid || '');
  if (!questionUid || questionUid.length > 300 || /[\u0000-\u001f]/.test(questionUid)) {
    fail('Invalid question id.', 'INVALID_ATTEMPT');
  }
  const mode = String(input.mode || 'practice');
  if (!MODES.has(mode)) fail('Invalid practice mode.', 'INVALID_ATTEMPT');
  const answer = input.answer;
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) fail('Invalid answer.', 'INVALID_ANSWER');
  if (JSON.stringify(answer).length > 2000) fail('Answer is too large.', 'INVALID_ANSWER');

  if (answer.type === 'self') {
    if (typeof answer.selfCorrect !== 'boolean') fail('Self-assessment must be boolean.', 'INVALID_ANSWER');
    let response = null;
    if (answer.response != null) {
      if (answer.response.type === 'choice' && Array.isArray(answer.response.values)) {
        const values = answer.response.values.map(String);
        if (values.length > 20 || values.some(value => !value || value.length > 32)) fail('Invalid saved response.', 'INVALID_ANSWER');
        response = { type: 'choice', values: Array.from(new Set(values)) };
      } else if (answer.response.type === 'integer') {
        const value = String(answer.response.value == null ? '' : answer.response.value).trim();
        if (value.length > 64) fail('Invalid saved response.', 'INVALID_ANSWER');
        response = { type: 'integer', value };
      } else fail('Invalid saved response.', 'INVALID_ANSWER');
    }
    return { attemptId, questionUid, mode, answer: { type: 'self', selfCorrect: answer.selfCorrect, response } };
  }
  if (answer.type === 'choice') {
    if (!Array.isArray(answer.values) || !answer.values.length || answer.values.length > 20) {
      fail('Choose at least one option.', 'INVALID_ANSWER');
    }
    const values = answer.values.map(String);
    if (values.some(value => !value || value.length > 32) || new Set(values).size !== values.length) {
      fail('Invalid option selection.', 'INVALID_ANSWER');
    }
    return { attemptId, questionUid, mode, answer: { type: 'choice', values } };
  }
  if (answer.type === 'integer') {
    const value = String(answer.value == null ? '' : answer.value).trim();
    if (!value || value.length > 64) fail('Enter a numeric answer.', 'INVALID_ANSWER');
    return { attemptId, questionUid, mode, answer: { type: 'integer', value } };
  }
  fail('Unsupported answer type.', 'INVALID_ANSWER');
}

function validateChoiceLabels(raw, values, allowEmpty) {
  const labels = optionLabels(raw);
  if ((!allowEmpty && !values.length) || !labels.length || values.some(value => labels.indexOf(value) < 0)) {
    fail('Choose a valid option from this question.', 'INVALID_ANSWER');
  }
  if ((raw.type || 'mcq') === 'mcq' && values.length > 1) {
    fail('This question accepts one option.', 'INVALID_ANSWER');
  }
}

function questionFromRow(row) {
  if (!row || !row.rows || !row.rows.length) return null;
  try {
    return withQuestionType(JSON.parse(row.rows[0][0]), row.rows[0][1]);
  } catch (error) {
    return null;
  }
}

function savedResponse(saved, grade) {
  const attempt = saved.attempt;
  return {
    ok: true,
    duplicate: !!saved.duplicate,
    attempt,
    correctLabels: attempt.correctLabels || (grade && grade.correctLabels) || [],
    answerInferred: attempt.answerInferred != null ? !!attempt.answerInferred : !!(grade && grade.answerInferred),
    answerText: attempt.answerText != null ? attempt.answerText : ((grade && grade.answerText) || ''),
    gradeable: attempt.gradeable != null ? !!attempt.gradeable : !!(grade && grade.gradeable),
    profile: saved.profile.profile,
    progress: saved.profile.progress,
    recentAttempts: saved.profile.recentAttempts
  };
}

export default async function (input, ctx) {
  const { user, chat } = requireTelegramUser(ctx);
  const valid = validateInput(input);
  const profile = await ensureTelegramProfile(user, chat);
  const replay = await replayAttempt(profile, user, valid);
  if (replay) return savedResponse(replay, null);
  if (!configured()) fail('Question database is not configured.', 'DB_NOT_CONFIGURED');
  const result = await query('SELECT data, type FROM questions WHERE uid = ?', [valid.questionUid]);
  const raw = questionFromRow(result);
  if (!raw) fail('Question not found.', 'QUESTION_NOT_FOUND');

  const capability = gradingCapability(raw);
  if (valid.answer.type === 'choice') validateChoiceLabels(raw, valid.answer.values, false);
  if (valid.answer.type === 'self' && valid.answer.response && valid.answer.response.type === 'choice') {
    validateChoiceLabels(raw, valid.answer.response.values, true);
  }
  if (capability.mode === 'server' && capability.answerType === 'integer' && !isValidNumericInput(valid.answer.value)) {
    fail('Enter a valid numeric answer.', 'INVALID_ANSWER');
  }
  const grade = gradeAnswer(raw, valid.answer);
  if (capability.mode === 'server') {
    if (valid.answer.type !== capability.answerType) {
      fail(capability.answerType === 'integer'
        ? 'This question requires a numeric answer.'
        : 'This question requires an option selection.', 'ANSWER_TYPE_MISMATCH');
    }
    if (!grade.gradeable) fail('This question could not be graded safely.', 'GRADING_UNAVAILABLE');
  } else {
    if (valid.answer.type !== 'self') fail('This question requires self-assessment.', 'SELF_ASSESSMENT_REQUIRED');
    /* Self-assessment is explicitly labelled, earns zero XP, and is never
     * represented as a server-verified grade. */
    grade.correct = valid.answer.selfCorrect;
  }

  const saved = await appendAttempt(profile, user, valid, grade);
  return savedResponse(saved, grade);
}
