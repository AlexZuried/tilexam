/* Safe, shareable Telegram Mini App diagnostics.
 *
 * Never copy a raw SDK error, request body, initData, or URL query into a
 * report. Telegram errors can contain signed credentials; this module keeps
 * only fixed messages, allowlisted codes, and non-sensitive request metadata.
 */
'use strict';

(function () {
  interface Diagnostic {
    endpoint: string;
    status: number | null;
    host: string;
    category: string;
    code: string;
    message: string;
    adminHint: string;
    report: string;
    time: string;
  }

  interface Guidance {
    message: string;
    adminHint: string;
    category?: string;
  }

  const GUIDANCE: { [code: string]: Guidance } = {
    NO_BRIDGE: {
      category: 'BRIDGE_UNAVAILABLE',
      message: 'Telegram Serverless is unavailable. Update Telegram and open this Mini App from the bot menu.',
      adminHint: 'Confirm the page is opened inside a current Telegram client through the bot, not in a plain browser.'
    },
    UNAUTHORIZED: {
      category: 'AUTHENTICATION',
      message: 'Telegram rejected this call. Close the Mini App and reopen it from the bot.',
      adminHint: 'Check that the bot menu and MINI_APP_URL use the same Telegram app origin as the deployed endpoints. Never include initData in a bug report.'
    },
    FORBIDDEN: {
      category: 'PERMISSION_DENIED',
      message: 'This Telegram account does not have permission to view the admin overview.',
      adminHint: 'Check ADMIN_ID on the Serverless backend if this account should be the top admin.'
    },
    IDENTITY_NOT_CONFIGURED: {
      category: 'BACKEND_CONFIGURATION',
      message: 'Profile storage is not configured on the bot backend.',
      adminHint: 'Set ACCOUNT_ID_SECRET on the Serverless backend, then review the SQLite schema and migration status. Do not put the secret in frontend code.'
    },
    IDENTITY_ERROR: {
      category: 'PROFILE_STORAGE',
      message: 'The Telegram profile could not be created or loaded.',
      adminHint: 'Inspect the Serverless profile upsert logs and verify the SQLite profile schema. The endpoint and status above identify the failing request.'
    },
    DB_NOT_CONFIGURED: {
      category: 'BACKEND_CONFIGURATION',
      message: 'The question database is not configured on the bot backend.',
      adminHint: 'Check TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in the server-only backend configuration. Do not add a static-question fallback.'
    },
    INVALID_QUESTIONS: {
      category: 'REQUEST_REJECTED',
      message: 'The saved-attempt request was invalid. Reload the questions and try again.',
      adminHint: 'Check that getAttempts received a bounded list of question UIDs; do not log the signed request body.'
    },
    INVALID_ATTEMPT: {
      category: 'REQUEST_REJECTED',
      message: 'The attempt could not be validated. Reload the question and try again.',
      adminHint: 'Check the attempt ID, question UID, and mode validation in recordAttempt.'
    },
    INVALID_ANSWER: {
      category: 'REQUEST_REJECTED',
      message: 'The answer was not accepted. Check the answer and try again.',
      adminHint: 'Check recordAttempt answer validation. Answer values are intentionally excluded from this diagnostic.'
    },
    ATTEMPT_CONFLICT: {
      category: 'ATTEMPT_CONFLICT',
      message: 'This attempt ID is already associated with another question or account. Reload and try again.',
      adminHint: 'Inspect attempt idempotency handling; do not reuse an attempt ID for a different question or account.'
    },
    PROFILE_NOT_FOUND: {
      category: 'PROFILE_STORAGE',
      message: 'The saved profile could not be found. Refresh the Mini App.',
      adminHint: 'Check getProfile profile creation and the SQLite profile row before retrying attempt restoration.'
    },
    QUESTION_NOT_FOUND: {
      category: 'QUESTION_BANK',
      message: 'That question is no longer available. Load another question.',
      adminHint: 'Check the question UID against the Turso question bank; no question content is included in this report.'
    },
    ANSWER_TYPE_MISMATCH: {
      category: 'REQUEST_REJECTED',
      message: 'The answer format does not match this question. Reload and try again.',
      adminHint: 'Compare the question grading capability with the answer type expected by recordAttempt.'
    },
    GRADING_UNAVAILABLE: {
      category: 'GRADING_CONFIGURATION',
      message: 'This question cannot be graded safely. Use another question or contact the administrator.',
      adminHint: 'Review the question answer key and grading capability; ambiguous keys must remain self-assessed.'
    },
    SELF_ASSESSMENT_REQUIRED: {
      category: 'GRADING_CONFIGURATION',
      message: 'This question requires the explicit self-assessment flow.',
      adminHint: 'Do not infer an answer key on the client. Review the server grading capability for this question.'
    },
    NETWORK_ERROR: {
      category: 'NETWORK',
      message: 'The Telegram backend could not be reached. Check the connection and try again.',
      adminHint: 'Check the host above, Telegram connectivity, and whether the Mini App and API share the same origin.'
    },
    CLIENT_ERROR: {
      category: 'CLIENT_ERROR',
      message: 'The Mini App could not complete the request. Reload and try again.',
      adminHint: 'Reproduce the failure in a current Telegram client and use the endpoint, host, and time above to locate it.'
    },
    ENDPOINT_ERROR: {
      category: 'ENDPOINT_ERROR',
      message: 'The Telegram backend rejected the request.',
      adminHint: 'Inspect the named Serverless endpoint and its logs. Raw SDK errors and initData are deliberately omitted here.'
    },
    ERROR: {
      category: 'ENDPOINT_ERROR',
      message: 'Something went wrong. Please try again.',
      adminHint: 'Inspect the named Serverless endpoint and its logs. Raw SDK errors and initData are deliberately omitted here.'
    }
  };

  const KNOWN_CODES = new Set(Object.keys(GUIDANCE));

  function endpointName(value: any): string {
    const name = String(value || '');
    return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : 'unknown';
  }

  function hostName(value: any): string {
    const host = String(value || '').trim().toLowerCase();
    // Host only: no scheme, path, query, fragment, credentials, or initData.
    return /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/.test(host) ? host : 'unknown';
  }

  function validStatus(value: any): number | null {
    if (value === null || value === undefined || value === '') return null;
    const status = Number(value);
    return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
  }

  function errorStatus(err: any): number | null {
    const parameters = err && err.parameters && typeof err.parameters === 'object' ? err.parameters : {};
    for (const value of [err && err.status, err && err.httpStatus, err && err.statusCode,
      parameters.http_status, parameters.httpStatus, parameters.status]) {
      const status = validStatus(value);
      if (status !== null) return status;
    }
    // Status is extracted for classification only; the raw message is never
    // retained or included in the report.
    const message = String(err && err.message || '');
    const match = /\b(?:HTTP(?:\s+status)?|status(?:\s+code)?)\s*[:=]?\s*(\d{3})\b/i.exec(message);
    return match ? validStatus(match[1]) : null;
  }

  function errorCode(err: any): string {
    const parameters = err && err.parameters && typeof err.parameters === 'object' ? err.parameters : {};
    const candidates = [parameters.code, err && err.code, err && err.type, err && err.errorType];
    for (const candidate of candidates) {
      const code = String(candidate || '').toUpperCase();
      if (KNOWN_CODES.has(code)) return code;
    }
    return 'ERROR';
  }

  function statusGuidance(status: number | null): Guidance | null {
    if (status === 405) return {
      category: 'HOSTING_MISCONFIGURATION',
      message: 'This page host does not accept Telegram API requests. Open the Mini App from the updated bot button.',
      adminHint: 'HTTP 405 means POST /api reached a static or wrong host. Serve the frontend and endpoints together on https://app<app_id>.tgcloud.ai/ using tgcloud static hosting, then set BotFather and MINI_APP_URL to that exact origin. A database migration does not fix HTTP 405.'
    };
    if (status === 404) return {
      category: 'ENDPOINT_NOT_FOUND',
      message: 'The Telegram endpoint was not found on this host.',
      adminHint: 'Deploy the named file in tgcloud/endpoints and confirm the frontend and backend belong to the same Telegram app ID and origin.'
    };
    if (status === 401 || status === 403) return {
      category: 'AUTHENTICATION',
      message: 'Telegram could not verify this Mini App request. Reopen it from the bot.',
      adminHint: 'Verify the bot entry URL, Telegram app ID, and signed initData flow. Do not forward or publish initData.'
    };
    if (status === 408 || status === 429) return {
      category: 'NETWORK',
      message: 'The request timed out or was rate-limited. Wait briefly and try again.',
      adminHint: 'Check Telegram connectivity and request rate. Retry with the same attempt ID so a saved answer is not duplicated.'
    };
    if (status !== null && status >= 500) return {
      category: 'BACKEND_UNAVAILABLE',
      message: 'The Telegram backend is temporarily unavailable. Please try again.',
      adminHint: 'Inspect the named Serverless endpoint, SQLite, and Turso service logs using the time above.'
    };
    if (status !== null && status >= 400) return {
      category: 'REQUEST_REJECTED',
      message: 'The request was rejected. Reload the Mini App and try again.',
      adminHint: 'Inspect the named endpoint validation and Serverless logs; raw request data is intentionally excluded.'
    };
    return null;
  }

  function describe(endpoint: any, err: any, host: any): Diagnostic {
    const name = endpointName(endpoint);
    const status = errorStatus(err);
    const code = errorCode(err);
    const fromStatus = statusGuidance(status);
    const fromCode = GUIDANCE[code] || GUIDANCE.ERROR;
    // EndpointError uses HTTP 400 even for deliberate configuration/validation
    // codes. Keep that specific guidance; reserve status priority for routing,
    // auth/network failures, and server errors where the code is generic.
    const hasSpecificCode = code !== 'ERROR' && code !== 'ENDPOINT_ERROR' && code !== 'CLIENT_ERROR';
    const guidance = hasSpecificCode && status !== 405 && status !== 404 && (status === null || status < 500)
      ? fromCode : fromStatus || fromCode;
    const category = guidance.category || fromCode.category || 'ENDPOINT_ERROR';
    const safeHost = hostName(host);
    const time = new Date().toISOString();
    const report = [
      'Tilexam Mini App admin diagnostic',
      'Time: ' + time,
      'Request: POST /api/' + name,
      'HTTP status: ' + (status === null ? 'unavailable' : String(status)),
      'Host: ' + safeHost,
      'Category: ' + category,
      'Error code: ' + code,
      'Admin action: ' + guidance.adminHint
    ].join('\n');
    return {
      endpoint: name,
      status,
      host: safeHost,
      category,
      code,
      message: guidance.message,
      adminHint: guidance.adminHint,
      report,
      time
    };
  }

  window.MX = window.MX || {};
  window.MX.TgDiagnostics = { describe };
})();
