// Small helpers shared by the booking / sitter controllers.
// Every response follows the same shape: { code, msg, data }

function badRequest(res, msg) {
  return res.status(400).json({ code: 400, msg, data: null });
}

function notFound(res, msg) {
  return res.status(404).json({ code: 404, msg, data: null });
}

function forbidden(res, msg) {
  return res.status(403).json({ code: 403, msg, data: null });
}

function serverError(res, name, err) {
  console.error(`${name} failed:`, err);
  return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
}

// ?id in the path , returns null when it is not a valid id
function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// optional text field : empty -> null , too long -> error
function optionalText(body, field, max) {
  const value = body?.[field];
  if (value === undefined || value === null || String(value).trim() === '') return { value: null };
  const text = String(value).trim();
  if (text.length > max) return { error: `${field} is too long (max ${max})` };
  return { value: text };
}

// optional number , empty -> null
function optionalNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : NaN;
}

// required ISO time , returns a Date or null
function parseTime(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// km between two points (haversine)
function distanceKm(lat1, lng1, lat2, lng2) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

module.exports = {
  badRequest,
  notFound,
  forbidden,
  serverError,
  parseId,
  optionalText,
  optionalNumber,
  parseTime,
  distanceKm,
};
