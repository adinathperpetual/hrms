export const isAadhaar = (s) => /^\d{12}$/.test(String(s || '').replace(/\s/g, ''));
export const isPAN = (s) => /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(String(s || '').toUpperCase());
export const isMobile = (s) => /^\d{10}$/.test(String(s || '').replace(/[\s-]/g, ''));
export const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || ''));
export const maskAadhaar = (s) => { const d = String(s || '').replace(/\D/g, ''); return d ? 'XXXX XXXX ' + d.slice(-4) : '—'; };
// PAN as everyone sees it by default: ABCDE1234F -> ABC****34F (the database sends it like this too).
export const maskPan = (s) => { const v = String(s || '').trim().toUpperCase(); return !v ? '' : v.includes('*') ? v : v.length === 10 ? `${v.slice(0, 3)}****${v.slice(-3)}` : '**********'; };
export const isMaskedPan = (s) => String(s || '').includes('*');

/** Returns { field: message } for anything wrong with an employee record. */
export function validateEmployee(e) {
  const err = {};
  if (!e.emp_code?.trim()) err.emp_code = 'Enter an employee ID, e.g. E014.';
  if (!e.full_name?.trim()) err.full_name = 'Enter the full name.';
  if (!isEmail(e.email)) err.email = 'Enter a valid email (work or Gmail) — this is what they sign in with.';
  if (e.mobile && !isMobile(e.mobile)) err.mobile = 'Mobile must be 10 digits, without +91.';
  // A masked Aadhaar or bank number (********1234) means "not changed".
  if (e.aadhaar && !String(e.aadhaar).includes('*') && !isAadhaar(e.aadhaar)) err.aadhaar = 'Aadhaar must be exactly 12 digits.';
  // A masked PAN (ABC****34F) means "not changed"; anything else typed must be a full PAN.
  if (e.pan && !isMaskedPan(e.pan) && !isPAN(e.pan)) err.pan = 'PAN must look like ABCDE1234F (5 letters, 4 digits, 1 letter).';
  if (e.bank_account && !String(e.bank_account).includes('*') && !/^\d{9,18}$/.test(String(e.bank_account).replace(/\s/g, ''))) err.bank_account = 'Bank account number must be 9 to 18 digits.';
  if (e.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(e.ifsc).toUpperCase())) err.ifsc = 'IFSC must look like HDFC0001234 (11 characters).';
  if (e.uan && !/^\d{12}$/.test(e.uan)) err.uan = 'UAN must be 12 digits.';
  if (e.esic_no && !/^(\d{10}|\d{17})$/.test(e.esic_no)) err.esic_no = 'ESIC number must be 10 or 17 digits.';
  if (!e.joining_date) err.joining_date = 'Enter the joining date.';
  if (e.monthly_salary === '' || e.monthly_salary == null || Number(e.monthly_salary) < 0) err.monthly_salary = 'Enter the monthly salary in rupees.';
  return err;
}

/**
 * An office internet address or range, as the database stores it (IPv4 only here):
 * "203.0.113.7" or "203.0.113.0/24". Returns true when it is written correctly.
 */
export function isIpRange(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(String(s || '').trim());
  if (!m) return false;
  const parts = m.slice(1, 5).map(Number);
  if (parts.some((n) => n > 255)) return false;
  if (m[5] === undefined) return true;
  const bits = Number(m[5]);
  if (bits > 32) return false;
  // The database refuses ranges with bits set after the mask (e.g. 10.0.0.5/24), so we do too.
  const ip = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((ip & ~mask) >>> 0) === 0;
}

/** Same check as ip_in_office() in SQL: is an IPv4 address inside any of the ranges? Empty list = yes. */
export function ipInRanges(ip, ranges = []) {
  if (!ranges.length) return true;
  const toInt = (a) => a.split('.').reduce((n, x) => ((n << 8) | Number(x)) >>> 0, 0);
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(String(ip || ''))) return false;
  const v = toInt(ip);
  return ranges.some((r) => {
    const [base, b] = String(r).split('/');
    const bits = b === undefined ? 32 : Number(b);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((v & mask) >>> 0) === ((toInt(base) & mask) >>> 0);
  });
}
