#!/usr/bin/env node
/* Manual READ-ONLY Turso consumption audit. Uses existing Actions secrets by
 * name, prints no credentials/question text/user rows, and issues only SELECT
 * or EXPLAIN QUERY PLAN SELECT statements. No importer/migration is imported. */

const RAW_URL = String(process.env.TURSO_DATABASE_URL || '').trim();
const TOKEN = String(process.env.TURSO_AUTH_TOKEN || '').trim();
const DB_URL = RAW_URL.replace(/^libsql:\/\//i, 'https://').replace(/^turso:\/\//i, 'https://').replace(/\/+$/, '');
if (!DB_URL || !TOKEN) {
  console.error('Turso audit requires the existing TURSO_DATABASE_URL and TURSO_AUTH_TOKEN Actions secrets.');
  process.exit(1);
}

function redact(value) {
  return String(value || 'unknown').split(TOKEN).join('[redacted]').split(RAW_URL).join('[redacted]').split(DB_URL).join('[redacted]').slice(0, 500);
}
function encodeArg(value) {
  if (value == null) return { type: 'null', value: null };
  if (typeof value === 'number') return Number.isInteger(value)
    ? { type: 'integer', value: String(value) } : { type: 'float', value: String(value) };
  return { type: 'text', value: String(value) };
}
function decodeCell(cell) {
  if (!cell || cell.type === 'null') return null;
  if (cell.type === 'integer' || cell.type === 'float') return cell.value == null ? null : Number(cell.value);
  return cell.value == null ? null : String(cell.value);
}
async function pipeline(statements) {
  for (const statement of statements) {
    if (!/^(?:SELECT\b|EXPLAIN\s+QUERY\s+PLAN\s+SELECT\b)/i.test(statement.sql.trim())) {
      throw new Error('Audit blocked a non-read statement.');
    }
  }
  let response;
  try {
    response = await fetch(DB_URL + '/v2/pipeline', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests: statements.map(stmt => ({
        type: 'execute', stmt: { sql: stmt.sql, args: (stmt.args || []).map(encodeArg) }
      })).concat([{ type: 'close' }]) })
    });
  } catch (error) {
    throw new Error('Turso network request failed: ' + redact(error && error.message));
  }
  if (!response.ok) throw new Error('Turso audit returned HTTP ' + response.status + '; response body suppressed.');
  const payload = await response.json();
  return statements.map((statement, index) => {
    const item = payload.results && payload.results[index];
    if (!item || item.type === 'error') throw new Error('Read statement ' + (index + 1) + ' failed; details suppressed.');
    const result = item.response && item.response.result || {};
    return {
      cols: (result.cols || []).map(column => column.name),
      rows: (result.rows || []).map(row => row.map(decodeCell)),
      metrics: Object.fromEntries(['rows_read', 'rows_written', 'query_duration_ms'].filter(key => Number.isFinite(Number(result[key]))).map(key => [key, Number(result[key])]))
    };
  });
}
const q = (sql, args = []) => ({ sql, args });
const quote = name => '"' + String(name).replaceAll('"', '""') + '"';
const validIdentifier = name => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
const number = value => Number(value) || 0;
const bytes = value => number(value).toLocaleString('en-US') + ' bytes';

async function main() {
  console.log('Tilexam read-only Turso audit');
  console.log('Credential values, question text, solutions, and user rows are suppressed.');
  const [schemaResult] = await pipeline([q("SELECT type, name, sql FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%' ORDER BY type, name")]);
  const tables = schemaResult.rows.filter(row => row[0] === 'table' && validIdentifier(row[1])).map(row => row[1]);
  const indexes = schemaResult.rows.filter(row => row[0] === 'index').map(row => row[1]);
  console.log('\nSchema (' + tables.length + ' tables, ' + indexes.length + ' indexes):');
  for (const row of schemaResult.rows) console.log('  ' + row[0] + ' ' + row[1] + ': ' + String(row[2] || '').replace(/\s+/g, ' ').slice(0, 1000));

  const statements = tables.map(table => q('SELECT COUNT(*) FROM ' + quote(table)));
  const countResults = statements.length ? await pipeline(statements) : [];
  const counts = new Map(tables.map((table, index) => [table, number(countResults[index].rows[0] && countResults[index].rows[0][0])]));
  console.log('\nTable counts (no user rows sampled):');
  for (const table of tables) console.log('  ' + table + ': ' + counts.get(table).toLocaleString('en-US'));

  const measurements = [];
  if (counts.has('questions')) measurements.push(q('SELECT COUNT(*), COALESCE(SUM(LENGTH(data)),0), COALESCE(SUM(LENGTH(uid)+LENGTH(exam)+LENGTH(year)+LENGTH(paper_id)+LENGTH(subject)+LENGTH(COALESCE(number,\'\'))+LENGTH(COALESCE(chapter,\'\'))+LENGTH(COALESCE(type,\'\'))+LENGTH(COALESCE(difficulty,\'\'))),0) FROM questions'));
  if (counts.has('catalog_questions')) measurements.push(q('SELECT COUNT(*), COALESCE(SUM(LENGTH(payload)),0), COALESCE(SUM(LENGTH(uid)+LENGTH(exam)+LENGTH(year)+LENGTH(paper_id)+LENGTH(subject)+LENGTH(COALESCE(number,\'\'))+LENGTH(COALESCE(number_sort,0))+LENGTH(chapter_key)+LENGTH(COALESCE(type,\'\'))+LENGTH(COALESCE(difficulty,\'\'))),0) FROM catalog_questions'));
  if (counts.has('papers')) measurements.push(q('SELECT COUNT(*), COALESCE(SUM(LENGTH(COALESCE(title,\'\'))+LENGTH(COALESCE(date,\'\'))+LENGTH(COALESCE(languages,\'\'))+LENGTH(COALESCE(subject_counts,\'\'))+LENGTH(COALESCE(pdf_url,\'\'))+LENGTH(COALESCE(url,\'\'))),0), 0 FROM papers'));
  if (counts.has('catalog_papers')) measurements.push(q('SELECT COUNT(*), COALESCE(SUM(LENGTH(COALESCE(title,\'\'))+LENGTH(COALESCE(date,\'\'))+LENGTH(COALESCE(shift,\'\'))+LENGTH(COALESCE(paper_type,\'\'))+LENGTH(COALESCE(languages,\'\'))+LENGTH(COALESCE(subject_counts,\'\'))+LENGTH(COALESCE(pdf_url,\'\'))+LENGTH(COALESCE(url,\'\'))),0), 0 FROM catalog_papers'));
  if (counts.has('catalog_chapters')) measurements.push(q('SELECT COUNT(*), COALESCE(SUM(LENGTH(chapter_name)+LENGTH(unit)),0), 0 FROM catalog_chapters'));
  const measured = measurements.length ? await pipeline(measurements) : [];
  console.log('\nLogical SQL text bytes (not physical database size or a billing quote):');
  const names = ['questions', 'catalog_questions', 'papers', 'catalog_papers', 'catalog_chapters'].filter(name => counts.has(name));
  names.forEach((name, index) => {
    const row = measured[index].rows[0] || [0, 0, 0];
    console.log('  ' + name + ': rows=' + number(row[0]).toLocaleString('en-US') + ', payload=' + bytes(row[1]) + ', other_measured_columns=' + bytes(row[2]));
  });

  // Optional physical pages. Failure is reported as unavailable, never replaced
  // with an estimate presented as fact.
  try {
    const [physical] = await pipeline([q('SELECT name, SUM(pgsize) FROM dbstat GROUP BY name ORDER BY name')]);
    console.log('\nPhysical dbstat pages:');
    for (const row of physical.rows) console.log('  ' + row[0] + ': ' + bytes(row[1]));
  } catch (error) {
    console.log('\nPhysical dbstat pages: unavailable on this database (' + redact(error.message) + ')');
  }

  const exam = String(process.env.AUDIT_EXAM || 'JEE Main').slice(0, 80);
  const subject = String(process.env.AUDIT_SUBJECT || 'Physics').slice(0, 80);
  const chapter = String(process.env.AUDIT_CHAPTER || '').slice(0, 160);
  const sampleLimit = Math.max(1, Math.min(5, Math.floor(Number(process.env.AUDIT_SAMPLE_LIMIT) || 3)));
  const samples = [];
  if (counts.has('questions')) samples.push(q('SELECT exam, year, paper_id, subject, chapter, type, difficulty, LENGTH(data) FROM questions ORDER BY uid LIMIT ?', [sampleLimit]));
  if (counts.has('catalog_questions')) samples.push(q('SELECT exam, year, paper_id, subject, chapter_key, type, difficulty, LENGTH(payload) FROM catalog_questions ORDER BY uid LIMIT ?', [sampleLimit]));
  if (samples.length) {
    const result = await pipeline(samples);
    console.log('\nSanitized metadata samples (IDs/text answers/solutions omitted):');
    result.forEach((item, index) => {
      console.log('  ' + (counts.has('questions') && index === 0 ? 'questions' : 'catalog_questions'));
      item.rows.forEach(row => console.log('    ' + JSON.stringify(row)));
    });
  }

  const pageQueries = [];
  const pageNames = [];
  const endpointReads = [];
  if (counts.has('questions')) {
    pageNames.push('legacy compatibility payload query');
    endpointReads.push('2 (metadata + payload for chapter fallback)');
    pageQueries.push(q('SELECT LENGTH(data) FROM questions WHERE exam = ? AND subject = ?' + (chapter ? ' AND chapter = ?' : '') + ' ORDER BY paper_id, CAST(number AS INTEGER), uid LIMIT 11', chapter ? [exam, subject, chapter] : [exam, subject]));
  }
  if (counts.has('catalog_questions') && counts.has('catalog_papers')) {
    pageNames.push('normalized endpoint-order query');
    endpointReads.push('1');
    const normalizedFrom = ' FROM catalog_questions q JOIN catalog_papers p ON p.exam=q.exam AND p.paper_id=q.paper_id ' +
      (counts.has('catalog_chapters') ? 'LEFT JOIN catalog_chapters c ON c.exam=q.exam AND c.subject=q.subject AND c.chapter_key=q.chapter_key' : '');
    pageQueries.push(q('SELECT LENGTH(q.payload)' + normalizedFrom + ' WHERE q.exam = ? AND q.subject = ?' +
      (chapter ? ' AND q.chapter_key = ?' : '') +
      ' ORDER BY p.date_ts DESC, p.shift_rank DESC, CAST(p.year AS INTEGER) DESC, p.paper_id DESC, q.number_sort, q.uid LIMIT 11',
    chapter ? [exam, subject, chapter] : [exam, subject]));
  }
  if (pageQueries.length) {
    const pages = await pipeline(pageQueries);
    console.log('\nMeasured 10+1 question payloads (legacy compatibility SQL; normalized endpoint join/order):');
    pages.forEach((result, index) => {
      const lengths = result.rows.map(row => number(row[0]));
      const page = lengths.slice(0, 10);
      console.log('  ' + pageNames[index] + ': returned=' + page.length + ', page_payload=' + bytes(page.reduce((a, b) => a + b, 0)) +
        ', overfetch_payload=' + bytes(lengths.reduce((a, b) => a + b, 0)) + ', audit_http_round_trips=1' +
        ', endpoint_round_trips=' + endpointReads[index] + ', engine_metrics=' + JSON.stringify(result.metrics));
    });
  }

  const plans = [];
  if (counts.has('questions')) plans.push(q('EXPLAIN QUERY PLAN SELECT uid, data FROM questions WHERE exam = ? AND subject = ? ORDER BY paper_id, CAST(number AS INTEGER), uid LIMIT 11', [exam, subject]));
  if (counts.has('catalog_questions') && counts.has('catalog_papers')) plans.push(q('EXPLAIN QUERY PLAN SELECT q.uid, q.payload FROM catalog_questions q JOIN catalog_papers p ON p.exam=q.exam AND p.paper_id=q.paper_id WHERE q.exam = ? AND q.subject = ? ORDER BY p.date_ts DESC, p.shift_rank DESC, CAST(p.year AS INTEGER) DESC, p.paper_id DESC, q.number_sort, q.uid LIMIT 11', [exam, subject]));
  if (plans.length) {
    const result = await pipeline(plans);
    console.log('\nQuery plans (EXPLAIN only):');
    result.forEach(item => item.rows.forEach(row => console.log('  ' + row.join(' | '))));
  }
  console.log('\nAudit complete: SELECT/EXPLAIN only; no rows changed and no cleanup performed.');
}

main().catch(error => {
  console.error('Turso audit failed: ' + redact(error && error.message));
  process.exit(1);
});
