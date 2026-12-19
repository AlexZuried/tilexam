/* Shared server-side answer normalization and grading for the Mini App.
 * Keep this module free of sdk imports so its fixtures can run in plain Node.
 * Source inference is used only to identify items that need review; inferred
 * and ambiguous questions remain self-assessed instead of being guessed. */

const LETTER_PATTERNS = [
  /correct\s+(?:option|answer|choice)\s*(?:is)?[:\s]*\(?\s*([A-D])\s*\)?/gi,
  /option\s*\(?\s*([A-D])\s*\)?\s*(?:is\s*correct|matches|represents|corresponds)/gi,
  /corresponds\s+to\s+option\s*\(?\s*([A-D])\s*\)?/gi,
  /correct[^.\n]{0,60}?\bin\s*option\s*\(?\s*([A-D])\s*\)?/gi,
  /hence[^.\n]{0,80}?\boption\s*\(?\s*([A-D])\s*\)?/gi
];
const DIGIT_OPTION = /option\s*\(?\s*([1-4])\s*\)?/i;
const NEGATION = /\b(not|wrong|incorrect|eliminat|discard|exclude|false|except)\b/i;
const NUM_PATTERN = /-?\d+(?:\.\d+)?/g;

function lines(value) {
  return Array.isArray(value) ? value.join('\n') : String(value == null ? '' : value);
}

function optionView(raw) {
  const source = raw && raw.question && Array.isArray(raw.question.options) ? raw.question.options : [];
  return source.map((option, index) => ({
    label: String(option && option.label || String.fromCharCode(65 + index)),
    text: lines(option && option.text),
    correct: !!(option && option.correct)
  }));
}

function inferFromSolution(raw, options) {
  const solution = raw && raw.solution;
  const solutionText = solution && Array.isArray(solution.text) ? solution.text.join('\n') : '';
  if (!solutionText) return null;
  const tail = solution.text.slice(-2).join(' ');
  let hit = null;
  for (const pattern of LETTER_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(solutionText)) !== null) {
      const context = solutionText.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60);
      if (NEGATION.test(context)) continue;
      hit = match[1].toUpperCase();
    }
  }
  if (hit) {
    const index = hit.charCodeAt(0) - 65;
    return index >= 0 && index < options.length ? options[index].label : null;
  }
  const digit = DIGIT_OPTION.exec(tail);
  if (digit) {
    const index = parseInt(digit[1], 10) - 1;
    return index >= 0 && index < options.length ? options[index].label : null;
  }
  if ((raw.type || 'mcq') !== 'mcq' || options.length < 2) return null;
  const tailNumbers = tail.replace(/ /g, '').match(NUM_PATTERN) || [];
  const optionTexts = options.map(option => option.text.replace(/ /g, ''));
  for (let i = tailNumbers.length - 1; i >= 0; i--) {
    const number = tailNumbers[i];
    if (number.length < 2 && (number === '1' || number === '2')) continue;
    const hits = optionTexts.map((text, index) => text.includes(number) ? index : -1).filter(index => index >= 0);
    if (hits.length === 1) return options[hits[0]].label;
  }
  return null;
}

export function withQuestionType(raw, type) {
  if (raw && !raw.type && type) return Object.assign({}, raw, { type });
  return raw;
}

export function normalizeAnswer(raw) {
  const question = raw || {};
  const options = optionView(question);
  let correctLabels = options.filter(option => option.correct).map(option => option.label);
  let answerInferred = false;
  const answer = question.solution && question.solution.answer || {};
  if (!correctLabels.length && Array.isArray(answer.correct_options) && answer.correct_options.length) {
    correctLabels = answer.correct_options.map(String);
  }
  const answerText = Array.isArray(answer.text) ? answer.text.join(', ') : lines(answer.text);
  if (!correctLabels.length && answerText.trim()) {
    const exact = answerText.trim();
    if (options.some(option => option.label === exact)) correctLabels = [exact];
  }
  if (!correctLabels.length && options.length >= 2 && ((question.type || 'mcq') === 'mcq')) {
    const inferred = inferFromSolution(question, options);
    if (inferred) {
      correctLabels = [inferred];
      answerInferred = true;
    }
  }
  return {
    correctLabels,
    answerText,
    answerInferred,
    hasAnswer: correctLabels.length > 0 || /-?\d/.test(answerText)
  };
}

export function optionLabels(raw) {
  return optionView(raw).map(option => option.label);
}

export function isValidNumericInput(value) {
  return numericInput({ value }) !== null;
}

function answerValues(answer) {
  if (Array.isArray(answer)) return answer.map(String);
  if (answer && Array.isArray(answer.values)) return answer.values.map(String);
  if (answer && answer.value != null) return [String(answer.value)];
  if (typeof answer === 'string' || typeof answer === 'number') return [String(answer)];
  return [];
}

function numericInput(answer) {
  const value = answer && answer.value != null ? answer.value : answer;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value == null ? '' : value).trim();
  /* Do not use parseFloat here: it accepts prefixes such as "12abc". */
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function numericSpecification(normalized) {
  const source = normalized.correctLabels.length ? normalized.correctLabels.join(' ') : normalized.answerText;
  const range = source.match(/(-?\d+(?:\.\d+)?)\s*(?:to|–|—|\.\.)\s*(-?\d+(?:\.\d+)?)/i);
  if (range) {
    const before = source.slice(0, range.index).trim();
    const answerContext = !before || /(?:correct\s+answer|answer|range)\s*(?:is|:)?\s*(?:in\s*)?$/i.test(before);
    if (answerContext) {
      const first = Number(range[1]);
      const second = Number(range[2]);
      return { kind: 'range', min: Math.min(first, second), max: Math.max(first, second) };
    }
  }
  const number = String.raw`-?\d+(?:\.\d+)?`;
  const alternatives = new RegExp(
    '(?:correct\\s+answer|answer)\\s*(?:is|:)?\\s*(' + number + ')' +
    '(?:\\s*(?:or|and|,|\\|)\\s*(' + number + '))+',
    'i'
  );
  const alternativeMatch = source.match(alternatives);
  if (alternativeMatch) {
    const values = (alternativeMatch[0].match(/-?\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);
    return { kind: 'exact', values };
  }
  const values = (source.match(/-?\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);
  /* Multiple unrelated numbers are common in explanations.  They are not a
   * safe answer key, so ask the student to self-assess instead of accepting
   * any number mentioned anywhere in the text. */
  if (values.length !== 1) return { kind: 'unresolved', values: [] };
  return { kind: 'exact', values };
}

function sameLabels(actual, expected) {
  const a = actual.slice().sort();
  const b = expected.slice().sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function validChoiceKey(raw, normalized) {
  const type = raw && raw.type || 'mcq';
  if ((type !== 'mcq' && type !== 'mcqm') || !normalized.correctLabels.length) return false;
  const labels = optionLabels(raw);
  if (!labels.length || new Set(labels).size !== labels.length) return false;
  if (normalized.correctLabels.some(label => labels.indexOf(label) < 0)) return false;
  // A single-choice row with several correct labels is ambiguous source data,
  // not permission to accept any one of them. Leave it for labelled review.
  return type === 'mcqm' || normalized.correctLabels.length === 1;
}

/* Returns gradeable=false when the source has no reliable key.  In that case
 * the endpoint may accept an explicit self-assessment, but never a client
 * supplied correctness value for a machine-gradeable question. */
export function gradingCapability(raw) {
  const normalized = normalizeAnswer(raw);
  const type = raw && raw.type || 'mcq';
  if (normalized.answerInferred) {
    return { mode: 'self', answerType: 'self', answerInferred: true };
  }
  if (type === 'integer') {
    const specification = numericSpecification(normalized);
    return normalized.hasAnswer && specification.kind !== 'unresolved'
      ? { mode: 'server', answerType: 'integer', answerInferred: normalized.answerInferred }
      : { mode: 'self', answerType: 'self', answerInferred: false };
  }
  if (validChoiceKey(raw, normalized)) {
    return { mode: 'server', answerType: 'choice', answerInferred: normalized.answerInferred };
  }
  return { mode: 'self', answerType: 'self', answerInferred: false };
}

export function gradeAnswer(raw, answer) {
  const normalized = normalizeAnswer(raw);
  const base = {
    correctLabels: normalized.correctLabels,
    answerInferred: normalized.answerInferred,
    answerText: normalized.answerText
  };
  if (!normalized.hasAnswer || normalized.answerInferred) {
    return Object.assign(base, { gradeable: false, correct: false });
  }
  const type = raw && raw.type || 'mcq';
  if (type === 'integer') {
    const given = numericInput(answer);
    const specification = numericSpecification(normalized);
    if (specification.kind === 'unresolved') {
      return Object.assign(base, { gradeable: false, correct: false });
    }
    let correct = false;
    if (given != null && specification.kind === 'range') {
      correct = given >= specification.min && given <= specification.max;
    } else if (given != null) {
      correct = specification.values.some(target => Math.abs(target - given) < 1e-6);
    }
    return Object.assign(base, { gradeable: true, correct });
  }
  if (type !== 'mcq' && type !== 'mcqm') {
    return Object.assign(base, { gradeable: false, correct: false });
  }
  if (!validChoiceKey(raw, normalized)) {
    return Object.assign(base, { gradeable: false, correct: false });
  }
  const values = answerValues(answer);
  if (type === 'mcqm') {
    return Object.assign(base, { gradeable: true, correct: sameLabels(values, normalized.correctLabels) });
  }
  return Object.assign(base, { gradeable: true, correct: values.length === 1 && normalized.correctLabels.includes(values[0]) });
}

export const _test = { numericInput, numericSpecification, inferFromSolution };
