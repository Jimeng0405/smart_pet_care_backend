// Helpers shared by the admin website handlers (controllers/admin/*).
// Every response follows the same shape: { code, msg, data }

const { badRequest, notFound, serverError, parseId } = require('../../utils/request');

function ok(res, data, msg = 'OK') {
  return res.status(200).json({ code: 200, msg, data });
}

// ?page=1&page_size=20 , page_size up to 1000 (the website's CSV export asks for a big page)
function paging(query) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageSize = Math.min(1000, Math.max(1, Number.parseInt(query.page_size, 10) || 20));
  return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize };
}

// '%text%' for ILIKE , with the LIKE wildcards the admin typed escaped
function likeParam(value) {
  return `%${String(value).trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// 'YYYY-MM-DD' or an ISO time -> Date , null when empty , NaN date when invalid
function parseDate(value) {
  if (value === undefined || value === null || value === '') return null;
  return new Date(value);
}

function isBadDate(date) {
  return date !== null && Number.isNaN(date.getTime());
}

// builds WHERE parts with numbered parameters
//   const w = where(); w.add('name ILIKE ?', '%a%'); `... ${w.sql()}` , w.params
function where() {
  const parts = [];
  const params = [];
  return {
    params,
    add(sql, ...values) {
      let out = sql;
      for (const value of values) {
        params.push(value);
        out = out.replace('?', `$${params.length}`);
      }
      parts.push(out);
    },
    // the next parameter number , for LIMIT / OFFSET
    push(value) {
      params.push(value);
      return `$${params.length}`;
    },
    sql() {
      return parts.length ? `WHERE ${parts.join(' AND ')}` : '';
    },
  };
}

// optional trimmed text , '' -> null , returns { value } or { error }
function text(body, field, { max, min = 0, required = false, label = field } = {}) {
  const raw = body[field];
  if (raw === undefined) return required ? { error: `${label} is required` } : { skip: true };
  if (raw === null || String(raw).trim() === '') {
    if (required || min > 0) return { error: `${label} is required` };
    return { value: null };
  }
  const value = String(raw).trim();
  if (value.length < min) return { error: `${label} must be at least ${min} characters` };
  if (max && value.length > max) return { error: `${label} is too long (max ${max})` };
  return { value };
}

// runs UPDATE <table> SET <changes> WHERE id = $1 , changes : { column: value } (column names are fixed by the caller)
async function updateRow(db, table, id, changes, returning = '*') {
  const entries = Object.entries(changes);
  const sets = entries.map(([column], i) => `${column} = $${i + 2}`);
  const { rows } = await db.query(
    `UPDATE ${table} SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING ${returning}`,
    [id, ...entries.map(([, value]) => value)],
  );
  return rows[0] || null;
}

// 'YYYY-MM-DD' of a day in the server's local time (the database compares dates in local time too)
function localDay(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// ?from=&to= (YYYY-MM-DD) , default : the last 30 days , returns { from , to } or { error }
function dayRange(query) {
  const from = query.from || localDay(new Date(Date.now() - 29 * 24 * 3600 * 1000));
  const to = query.to || localDay();
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  if (!DAY.test(from) || !DAY.test(to) || from > to) return { error: 'Invalid date range' };
  return { from, to };
}

module.exports = {
  ok,
  localDay,
  dayRange,
  badRequest,
  notFound,
  serverError,
  parseId,
  paging,
  likeParam,
  parseDate,
  isBadDate,
  where,
  text,
  updateRow,
};
