/* Telegram identity and profile repository.
 *
 * Authentication comes only from platform-verified ctx.initData.  Private
 * Telegram ID/chat ID columns stay in Serverless SQLite; public responses
 * contain a numeric accountId and safe profile fields only. Turso remains the
 * question bank, not the canonical profile store.
 */

import { db, EndpointError } from 'sdk';
import { desc, eq } from 'sdk/db';
import { telegramAttempts, telegramProfiles } from '../schema.js';
import { ACCOUNT_ID_SECRET, isAdmin, QUESTION_STORAGE } from './turso-config.js';
import { validMarks } from './marking.js';
import {
  XP_PER_CORRECT_ANSWER,
  accountIdCandidate,
  assertIdentitySecret,
  levelForXp,
  nextLevelXp,
  normalizeChatId,
  normalizeTelegramId,
  utcDay,
  xpForLevel
} from './identity.js';

export function displayNameOf(tgUser) {
  if (!tgUser) return '';
  return [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ')
    || tgUser.username || 'Telegram learner';
}

/* Keep the username exactly as Telegram reports it (apart from surrounding
 * whitespace).  The UI adds the @ presentation prefix when appropriate. */
export function usernameOf(tgUser) {
  return tgUser && tgUser.username ? String(tgUser.username).trim() : '';
}

export function requireTelegramUser(ctx) {
  const initData = ctx && ctx.initData;
  const user = initData && initData.user;
  if (!user || user.id == null) {
    throw new EndpointError('Telegram identity missing - open the Mini App from the bot.', { code: 'UNAUTHORIZED' });
  }
  return { user, chat: initData.chat || null, initData };
}

export function identityConfigured() {
  try {
    assertIdentitySecret(ACCOUNT_ID_SECRET);
    return true;
  } catch (error) {
    return false;
  }
}

function identityError(error) {
  if (!identityConfigured()) {
    return new EndpointError('Account IDs are not configured. Set ACCOUNT_ID_SECRET on the Serverless backend and run the schema migration.', { code: 'IDENTITY_NOT_CONFIGURED' });
  }
  return new EndpointError('Could not create the Telegram profile. Check the Serverless logs and schema migration.', { code: 'IDENTITY_ERROR' });
}

async function profileByTelegramId(tgId) {
  return db.select().from(telegramProfiles).where(eq(telegramProfiles.tgId, tgId)).get();
}

async function profileByAccountId(accountId) {
  return db.select().from(telegramProfiles).where(eq(telegramProfiles.accountId, accountId)).get();
}

/* Create or refresh the canonical profile.  Only mutable Telegram profile
 * fields are updated on subsequent visits; XP, roles and member numbers are
 * never accepted from the client. */
export async function ensureTelegramProfile(tgUser, chat) {
  if (!tgUser || tgUser.id == null) {
    throw new EndpointError('Telegram identity missing - open the Mini App from the bot.', { code: 'UNAUTHORIZED' });
  }
  let tgId;
  let chatId;
  try {
    tgId = normalizeTelegramId(tgUser.id);
    chatId = normalizeChatId(chat && chat.id);
    // Validate the server-only key before doing any database work.
    accountIdCandidate(tgId, ACCOUNT_ID_SECRET, 0);
  } catch (error) {
    throw identityError(error);
  }

  const now = Math.floor(Date.now() / 1000);
  const existing = await profileByTelegramId(tgId);
  const mutable = {
    username: usernameOf(tgUser),
    displayName: displayNameOf(tgUser),
    chatId: chatId || (existing && existing.chatId) || null,
    updatedAt: now,
    lastSeenAt: now
  };

  if (existing) {
    await db.update(telegramProfiles).set(mutable)
      .where(eq(telegramProfiles.accountId, existing.accountId)).run();
    return Object.assign({}, existing, mutable);
  }

  /* HMAC chooses candidates, while the stored row is the authority for lookup.
   * A candidate collision simply tries the next keyed candidate; IDs never
   * come from an incrementing counter. */
  let lastError = null;
  for (let attempt = 0; attempt < 100; attempt++) {
    const accountId = accountIdCandidate(tgId, ACCOUNT_ID_SECRET, attempt);
    if (await profileByAccountId(accountId)) continue;
    const values = Object.assign({
      accountId,
      tgId,
      role: 'student',
      memberNumber: null,
      memberNumberStatus: 'none',
      memberNumberRequestedAt: null,
      memberNumberReviewedAt: null,
      memberNumberReviewedBy: null,
      xp: 0,
      level: 1,
      attemptCount: 0,
      correctCount: 0,
      currentStreak: 0,
      longestStreak: 0,
      lastActiveDay: null,
      createdAt: now
    }, mutable);
    try {
      const returned = await db.insert(telegramProfiles).values(values)
        .onConflictDoUpdate({ target: telegramProfiles.tgId, set: mutable })
        .returning().run();
      if (Array.isArray(returned) && returned.length) return returned[0];
      if (returned && !Array.isArray(returned) && returned.accountId) return returned;
      const raced = await profileByTelegramId(tgId);
      if (raced) return raced;
    } catch (error) {
      lastError = error;
      const raced = await profileByTelegramId(tgId);
      if (raced) return raced;
      // Retry only when another row now owns this candidate. Missing tables,
      // permission failures and other database faults must not cause 100 writes.
      if (await profileByAccountId(accountId)) continue;
      throw identityError(error);
    }
  }
  throw identityError(lastError);
}

/* Question delivery remains available during a rolling deployment if the new
 * profile migration/secret has not been installed yet.  Profile endpoints use
 * the strict function above and surface the configuration error instead. */
export async function ensureTelegramProfileBestEffort(tgUser, chat) {
  try {
    return await ensureTelegramProfile(tgUser, chat);
  } catch (error) {
    console.warn('Tilexam: Telegram profile bootstrap unavailable:', error && error.message);
    return null;
  }
}

export function progressView(row) {
  const xp = Math.max(0, Number(row && row.xp) || 0);
  const attempts = Math.max(0, Number(row && row.attemptCount) || 0);
  const correct = Math.max(0, Number(row && row.correctCount) || 0);
  const level = levelForXp(xp);
  const floor = xpForLevel(level);
  const next = nextLevelXp(level);
  return {
    attempts,
    correct,
    accuracy: attempts ? Math.round(correct * 100 / attempts) : 0,
    xp,
    xpPerCorrectAnswer: XP_PER_CORRECT_ANSWER,
    level,
    currentStreak: Math.max(0, Number(row && row.currentStreak) || 0),
    longestStreak: Math.max(0, Number(row && row.longestStreak) || 0),
    levelFloorXp: floor,
    nextLevelXp: next,
    xpIntoLevel: Math.max(0, xp - floor),
    xpForNextLevel: Math.max(0, next - xp),
    levelProgress: Math.max(0, Math.min(100, Math.round((xp - floor) * 100 / Math.max(1, next - floor))))
  };
}

/* Explicit allow-list: never spread a database row into an endpoint response. */
export function publicProfile(row, tgUser) {
  const admin = isAdmin(tgUser);
  return {
    accountId: Number(row.accountId),
    username: row.username || '',
    displayName: row.displayName || 'Telegram learner',
    role: admin ? 'admin' : (row.role || 'student'),
    isAdmin: admin,
    memberNumber: row.memberNumberStatus === 'approved' ? row.memberNumber : null,
    memberNumberStatus: row.memberNumberStatus || 'none',
    createdAt: Number(row.createdAt) || 0,
    lastSeenAt: Number(row.lastSeenAt) || 0
  };
}

export function adminProfileView(row) {
  return {
    accountId: Number(row.accountId),
    username: row.username || '',
    displayName: row.displayName || 'Telegram learner',
    role: row.role || 'student',
    memberNumber: row.memberNumberStatus === 'approved' ? row.memberNumber : null,
    memberNumberStatus: row.memberNumberStatus || 'none',
    xp: Number(row.xp) || 0,
    level: levelForXp(row.xp),
    attemptCount: Number(row.attemptCount) || 0,
    correctCount: Number(row.correctCount) || 0,
    createdAt: Number(row.createdAt) || 0
  };
}

export async function profilePayload(row, tgUser) {
  const recentRows = await db.select(attemptProjection(false)).from(telegramAttempts)
    .where(eq(telegramAttempts.accountId, row.accountId))
    .orderBy(desc(telegramAttempts.createdAt)).limit(8).all();
  return {
    ok: true,
    profile: publicProfile(row, tgUser),
    progress: progressView(row),
    recentAttempts: recentRows.map(attempt => ({
      id: attempt.id,
      questionUid: attempt.questionUid,
      correct: !!attempt.correct,
      gradeable: attempt.gradingMode !== 'self',
      gradingMode: attempt.gradingMode || 'server',
      xpAwarded: Number(attempt.xpAwarded) || 0,
      mode: attempt.mode || 'practice',
      createdAt: Number(attempt.createdAt) || 0
    }))
  };
}

async function freshProfile(accountId) {
  const row = await profileByAccountId(accountId);
  if (!row) throw new EndpointError('Profile not found.', { code: 'PROFILE_NOT_FOUND' });
  return row;
}

function streakAfter(previous, now) {
  const today = utcDay(now);
  const yesterday = utcDay(now - 86400);
  const previousDay = previous && previous.lastActiveDay;
  const previousStreak = Math.max(0, Number(previous && previous.currentStreak) || 0);
  const currentStreak = previousDay === today
    ? Math.max(1, previousStreak)
    : previousDay === yesterday ? previousStreak + 1 : 1;
  return {
    today,
    currentStreak,
    longestStreak: Math.max(currentStreak, Number(previous && previous.longestStreak) || 0)
  };
}

/* No-projection SDK selects generate SELECT *. Keep the nullable normalized
 * snapshots out of legacy SQL so a rolling deploy works before migration. */
export function attemptProjection(includeMarking = QUESTION_STORAGE === 'normalized') {
  const projection = {
    id: telegramAttempts.id,
    accountId: telegramAttempts.accountId,
    questionUid: telegramAttempts.questionUid,
    answer: telegramAttempts.answer,
    correct: telegramAttempts.correct,
    gradingMode: telegramAttempts.gradingMode,
    correctLabels: telegramAttempts.correctLabels,
    answerInferred: telegramAttempts.answerInferred,
    answerText: telegramAttempts.answerText,
    xpAwarded: telegramAttempts.xpAwarded,
    mode: telegramAttempts.mode,
    createdAt: telegramAttempts.createdAt
  };
  if (includeMarking) {
    projection.marks = telegramAttempts.marks;
    projection.score = telegramAttempts.score;
  }
  return projection;
}

function attemptView(row) {
  const view = {
    id: row.id,
    correct: !!row.correct,
    gradeable: row.gradingMode !== 'self',
    gradingMode: row.gradingMode || 'server',
    correctLabels: Array.isArray(row.correctLabels) ? row.correctLabels : [],
    answerInferred: !!row.answerInferred,
    answerText: row.answerText || '',
    xpAwarded: Number(row.xpAwarded) || 0
  };
  const marks = validMarks(row.marks);
  if (marks) view.marks = marks;
  if (row.score != null && Number.isFinite(Number(row.score))) view.score = Number(row.score);
  return view;
}

/* Return an existing attempt before any current-corpus grading is attempted.
 * This makes retries independent of later question edits or deletion. */
export async function replayAttempt(profile, tgUser, input, options = {}) {
  const attemptId = String(input.attemptId || '');
  const existing = await db.select(attemptProjection()).from(telegramAttempts)
    .where(eq(telegramAttempts.id, attemptId)).get();
  if (!existing) return null;
  if (Number(existing.accountId) !== Number(profile.accountId) || existing.questionUid !== input.questionUid) {
    throw new EndpointError('This attempt id is already in use for another account or question.', { code: 'ATTEMPT_CONFLICT' });
  }
  const current = await freshProfile(profile.accountId);
  return {
    duplicate: true,
    attempt: attemptView(existing),
    profile: options.deferProfile ? null : await profilePayload(current, tgUser),
    profileRow: current
  };
}

/* Append an attempt exactly once and update aggregate counters. Only a correct
 * machine-graded answer earns 10 XP; incorrect and self-assessed attempts earn
 * zero. The endpoint supplies the server-computed grade, never the browser. */
export async function appendAttempt(profile, tgUser, input, grade, options = {}) {
  const attemptId = String(input.attemptId || '');
  const now = Math.floor(Date.now() / 1000);
  const replay = options.replayChecked ? null : await replayAttempt(profile, tgUser, input, options);
  if (replay) return replay;

  const gradingMode = grade.gradeable ? 'server' : 'self';
  const xpAwarded = grade.gradeable && grade.correct ? XP_PER_CORRECT_ANSWER : 0;
  const attemptValues = {
    id: attemptId,
    accountId: profile.accountId,
    questionUid: input.questionUid,
    answer: input.answer,
    correct: !!grade.correct,
    gradingMode,
    correctLabels: grade.correctLabels || [],
    answerInferred: !!grade.answerInferred,
    answerText: grade.answerText || '',
    xpAwarded,
    mode: input.mode,
    createdAt: now
  };
  /* Nullable additive columns are written only after normalized cutover. This
   * keeps the legacy code path compatible with a not-yet-migrated database. */
  if (QUESTION_STORAGE === 'normalized') {
    attemptValues.marks = validMarks(grade.marks) || [1, 0];
    attemptValues.score = Number.isFinite(Number(grade.score)) ? Number(grade.score) : 0;
  }
  const inserted = await db.insert(telegramAttempts).values(attemptValues)
    .onConflictDoNothing({ target: telegramAttempts.id })
    .returning({ id: telegramAttempts.id }).run();

  if (Array.isArray(inserted) && inserted.length === 0) {
    const raced = await replayAttempt(profile, tgUser, input, options);
    if (raced) return raced;
    throw new EndpointError('The saved attempt could not be verified after a conflict.', { code: 'ATTEMPT_CONFLICT' });
  }

  /* SQL increments avoid lost counter updates from simultaneous attempts. */
  await db.run(
    'UPDATE telegram_profiles SET attempt_count = attempt_count + 1, ' +
    'correct_count = correct_count + :correctDelta, xp = xp + :xpDelta, ' +
    'updated_at = :now, last_seen_at = :now WHERE account_id = :accountId',
    {
      ':correctDelta': grade.correct ? 1 : 0,
      ':xpDelta': xpAwarded,
      ':now': now,
      ':accountId': profile.accountId
    }
  );
  const updated = await freshProfile(profile.accountId);
  const streak = streakAfter(updated, now);
  const level = levelForXp(updated.xp);
  await db.update(telegramProfiles).set({
    level,
    currentStreak: streak.currentStreak,
    longestStreak: streak.longestStreak,
    lastActiveDay: streak.today,
    updatedAt: now
  }).where(eq(telegramProfiles.accountId, profile.accountId)).run();
  const current = Object.assign({}, updated, {
    level,
    currentStreak: streak.currentStreak,
    longestStreak: streak.longestStreak,
    lastActiveDay: streak.today,
    updatedAt: now
  });
  return {
    duplicate: false,
    attempt: attemptView(attemptValues),
    profile: options.deferProfile ? null : await profilePayload(current, tgUser),
    profileRow: current
  };
}
