import { createHash, randomUUID } from 'node:crypto';

export const text = v => String(v == null ? '' : v).trim();
export const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
export const sha256 = (v, enc = 'hex') => createHash('sha256').update(v).digest(enc);
export const newId = () => randomUUID();
export const fail = (message, code) => (code ? { success: false, code, message } : { success: false, message });
export const parse = (json, fallback = {}) => { try { return JSON.parse(json) ?? fallback; } catch { return fallback; } };

// เวลาในฐานข้อมูลเป็น UTC (ISO) ส่วนหน้าเว็บเดิมใช้ "yyyy-MM-dd HH:mm:ss" เวลาไทย
const BKK = 7 * 3600e3;
export const nowIso = () => new Date().toISOString().slice(0, 19) + 'Z';
export const toBkk = iso => (iso ? new Date(Date.parse(iso) + BKK).toISOString().slice(0, 19).replace('T', ' ') : '');
export const fromBkk = s => {
  const m = text(s).match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)$/), t = m ? Date.parse(m[1] + 'T' + m[2] + 'Z') : NaN;
  return Number.isNaN(t) ? null : new Date(t - BKK).toISOString().slice(0, 19) + 'Z';
};
export const todayBkk = () => toBkk(nowIso()).slice(0, 10);
// ปีการศึกษา พ.ศ. เริ่มพฤษภาคม
export const academicYear = date => Number(date.slice(0, 4)) + 543 - (Number(date.slice(5, 7)) < 5 ? 1 : 0);

// "2026-01-15" หรือ "15/1/2569" -> ISO ค.ศ., อ่านไม่ได้ = null
export function isoDate(value) {
  let m = text(value).match(/^(\d{4})-(\d{2})-(\d{2})$/), y, mo, d;
  if (m) [, y, mo, d] = m.map(Number);
  else if ((m = text(value).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) [, d, mo, y] = m.map(Number);
  else return null;
  if (y > 2400) y -= 543;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return y >= 2017 && y < 2157 && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
}

// '' = ไม่ได้กรอก, NaN = ไม่ถูกต้อง
export function numberIn(value, max) {
  const s = text(value).replace(/,/g, '');
  if (s === '') return '';
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : NaN;
}
