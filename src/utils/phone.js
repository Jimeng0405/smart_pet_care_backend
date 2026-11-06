// Phone numbers as the users table keeps them : + and digits , exp : +60123456789
// numbers typed without a country code are Malaysian (012-345 6789 -> +60123456789)

// null when it is not a valid number
function normalizePhone(value) {
  if (typeof value !== 'string') return null;
  let phone = value.replace(/[\s-]/g, '');
  if (phone.startsWith('00')) phone = `+${phone.slice(2)}`;
  else if (phone.startsWith('0')) phone = `+60${phone.slice(1)}`;
  else if (!phone.startsWith('+')) phone = `+${phone}`;
  return /^\+\d{8,15}$/.test(phone) ? phone : null;
}

module.exports = { normalizePhone };
