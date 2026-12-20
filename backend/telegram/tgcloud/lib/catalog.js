/* Pure catalog rules shared by the Telegram question endpoints.
 * No SDK imports: fixtures can exercise ordering and validation in plain Node.
 * Raw paper dates remain untouched; parsed timestamps are additive sort keys. */

export const DEFAULT_PAGE_SIZE = 10;
export const MAX_PAGE_SIZE = 10;

export function pageSize(value) {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) ? Math.max(1, Math.min(MAX_PAGE_SIZE, number || DEFAULT_PAGE_SIZE)) : DEFAULT_PAGE_SIZE;
}

export function pageNumber(value) {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) && number > 0 ? Math.min(number, 1000000) : 1;
}

export function slugify(value) {
  return String(value == null ? '' : value).normalize('NFKD').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'general';
}

/* Chapter identity is always scoped by exam + subject at the storage/API
 * boundary. The same slug in Physics and Chemistry must never merge. */
export function chapterKey(value) {
  return slugify(value || 'general');
}

export function chapterName(value) {
  const slug = String(value || 'general');
  return slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()) || 'General';
}

const MONTHS = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2,
  apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6,
  aug: 7, august: 7, sep: 8, sept: 8, september: 8,
  oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11
};

function utcTimestamp(year, month, day, hour = 0, minute = 0) {
  const timestamp = Date.UTC(year, month, day, hour, minute);
  const date = new Date(timestamp);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month &&
    date.getUTCDate() === day && date.getUTCHours() === hour && date.getUTCMinutes() === minute
    ? timestamp : null;
}

/* Supports the corpus' "Wed, Apr 8, 2026 9:30 AM" form, day-first dates,
 * ISO dates, and year-only general practice papers. Invalid/unknown values
 * return null and sort last; they are never silently rewritten. */
export function parsePaperDate(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const text = String(value == null ? '' : value).trim();
  if (!text) return null;
  if (/^\d{4}$/.test(text)) return utcTimestamp(Number(text), 0, 1);

  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (iso) return utcTimestamp(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), Number(iso[4] || 0), Number(iso[5] || 0));

  const clean = text.replace(/^[A-Za-z]{3,9},\s*/, '');
  let match = clean.match(/^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,\s*(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*(AM|PM))?/i);
  let monthName, day, year, hour, minute, meridiem;
  if (match) {
    monthName = match[1]; day = Number(match[2]); year = Number(match[3]);
    hour = Number(match[4] || 0); minute = Number(match[5] || 0); meridiem = match[6];
  } else {
    match = clean.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+),?\s*(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*(AM|PM))?/i);
    if (!match) return null;
    day = Number(match[1]); monthName = match[2]; year = Number(match[3]);
    hour = Number(match[4] || 0); minute = Number(match[5] || 0); meridiem = match[6];
  }
  const month = MONTHS[monthName.toLowerCase()];
  if (month == null || hour > 23 || minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (/pm/i.test(meridiem) ? 12 : 0);
  }
  return utcTimestamp(year, month, day, hour, minute);
}

export function paperShift(paper) {
  const text = [paper && paper.title, paper && paper.paper_id, paper && paper.id, paper && paper.date]
    .filter(Boolean).join(' ').toLowerCase();
  if (/re-?examination|re-neet/.test(text)) return { label: 'Re-examination', rank: 60 };
  if (/phase\s*2|paper\s*2|evening|second\s+shift/.test(text)) return { label: /phase\s*2/.test(text) ? 'Phase 2' : /paper\s*2/.test(text) ? 'Paper 2' : 'Evening shift', rank: 50 };
  if (/phase\s*1|paper\s*1|morning|first\s+shift/.test(text)) return { label: /phase\s*1/.test(text) ? 'Phase 1' : /paper\s*1/.test(text) ? 'Paper 1' : 'Morning shift', rank: 40 };
  if (/afternoon/.test(text)) return { label: 'Afternoon shift', rank: 30 };
  if (/screening/.test(text)) return { label: 'Screening', rank: 20 };
  if (/mains/.test(text)) return { label: 'Mains', rank: 20 };
  return { label: 'Standard', rank: 10 };
}

export function paperKind(paper) {
  const text = [paper && paper.title, paper && paper.paper_id, paper && paper.id].filter(Boolean).join(' ').toLowerCase();
  if (/online|computer/.test(text)) return 'online';
  if (/offline|pen/.test(text)) return 'offline';
  if (/practice|general|cuet|ibps|rrb|ssc|upsc/.test(text)) return 'practice';
  return 'other';
}

export function paperView(row) {
  const source = row || {};
  const paper = {
    exam: source.exam, year: String(source.year == null ? '' : source.year),
    paper_id: source.paper_id == null ? (source.paperId == null ? source.id : source.paperId) : source.paper_id,
    title: source.title || source.paper_id || source.paperId || source.id,
    date: source.date || ''
  };
  const rawDateTs = source.date_ts == null ? source.dateTs : source.date_ts;
  const dateTs = rawDateTs == null ? parsePaperDate(paper.date) : Number(rawDateTs);
  const shift = typeof source.shift === 'string' && source.shift
    ? { label: source.shift, rank: Number(source.shiftRank == null ? source.shift_rank : source.shiftRank) || 0 }
    : source.shift && typeof source.shift === 'object' ? source.shift : paperShift(paper);
  const rawCount = source.question_count == null
    ? (source.questionCount == null ? source.questions : source.questionCount) : source.question_count;
  const subjects = source.subject_counts === undefined ? source.subjectCounts : source.subject_counts;
  return {
    exam: paper.exam, year: paper.year, paperId: paper.paper_id, title: paper.title,
    date: paper.date, dateTs: Number.isFinite(dateTs) ? dateTs : null,
    shift: shift.label, shiftRank: shift.rank,
    type: source.paper_type || source.type || paperKind(paper),
    questionCount: Number(rawCount) || 0,
    subjectCounts: subjects && typeof subjects === 'object' ? subjects : null
  };
}

export function comparePapersNewest(a, b) {
  const left = paperView(a), right = paperView(b);
  const dateDelta = (right.dateTs == null ? -Infinity : right.dateTs) - (left.dateTs == null ? -Infinity : left.dateTs);
  if (dateDelta) return dateDelta;
  if (right.shiftRank !== left.shiftRank) return right.shiftRank - left.shiftRank;
  const yearDelta = (Number(right.year) || 0) - (Number(left.year) || 0);
  if (yearDelta) return yearDelta;
  const leftId = String(left.paperId), rightId = String(right.paperId);
  return leftId === rightId ? 0 : leftId < rightId ? 1 : -1;
}

export function questionNumber(value) {
  const number = Number.parseFloat(String(value == null ? '' : value).trim());
  return Number.isFinite(number) ? number : Number.MAX_SAFE_INTEGER;
}

export function compareQuestionsNewest(a, b, papers) {
  const paperOrder = comparePapersNewest(papers.get(a.paper_id) || { paper_id: a.paper_id, exam: a.exam, year: a.year }, papers.get(b.paper_id) || { paper_id: b.paper_id, exam: b.exam, year: b.year });
  if (paperOrder) return paperOrder;
  const numberOrder = questionNumber(a.number) - questionNumber(b.number);
  if (numberOrder) return numberOrder;
  const leftUid = String(a.uid), rightUid = String(b.uid);
  return leftUid === rightUid ? 0 : leftUid < rightUid ? -1 : 1;
}

function cleanString(value, max = 120) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value).trim();
  return text.length <= max && !/[\u0000-\u001f]/.test(text) ? text : '';
}

export function normalizeSelection(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const mode = source.mode === 'chapter' ? 'chapter' : source.mode === 'paper' ? 'paper' : '';
  const selection = {
    mode,
    exam: cleanString(source.exam, 80),
    subject: cleanString(source.subject, 80),
    chapter: chapterKey(cleanString(source.chapter, 120) || 'general'),
    paperId: cleanString(source.paperId || source.paper_id, 240),
    year: cleanString(source.year, 16),
    type: cleanString(source.type, 24).toLowerCase(),
    questionType: cleanString(source.questionType, 24).toLowerCase(),
    page: pageNumber(source.page),
    limit: pageSize(source.limit == null ? source.pageSize : source.limit)
  };
  if (!mode || !selection.exam) return null;
  if (mode === 'chapter' && (!selection.subject || !cleanString(source.chapter, 120))) return null;
  if (mode === 'paper' && !selection.paperId) return null;
  if (selection.type && !['online', 'offline', 'practice', 'other'].includes(selection.type)) return null;
  if (selection.year && !/^\d{4}$/.test(selection.year)) return null;
  if (selection.questionType && !/^[a-z0-9_-]{1,24}$/.test(selection.questionType)) return null;
  return selection;
}

/* Only fields represented elsewhere are omitted. Unknown/source-specific
 * fields survive verbatim, and legacy raw rows remain readable forever. */
export function slimPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const payload = Object.assign({}, raw);
  delete payload.marks;       // versioned frontend marking-schemes.json
  delete payload.chapter;     // scoped catalog_chapters row
  delete payload.type;        // catalog_questions.type column
  return payload;
}

export const _test = { utcTimestamp, numericNumber: questionNumber, questionNumber };
