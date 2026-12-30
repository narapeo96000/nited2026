// ส่งงานที่ต้องใช้สิทธิ์ Google (Gemini และไฟล์แนบใน Drive) ให้ sync/sync.gs ทำ : Worker ตรวจผู้ใช้และสิทธิ์ก่อนเสมอ
import { can } from './auth.js';
import { findOrg, registers } from './orgs.js';
import { OFFLINE, SYSTEM } from './prompts.js';
import { cached } from './stats.js';
import { fail, obj, parse, text } from './util.js';

const TIMEOUT = 90_000, MAX_QUESTION = 8000, MAX_PROMPT = 30_000;
export const MAX_UPLOAD = 11_250_000;   // ไฟล์ 8 MB ในรูป base64 รวมส่วนหัวคำขอ

/** data = base64 ก้อนใหญ่เป็นไบต์ ส่งต่อแบบ stream โดยไม่แปลงซ้ำ เพราะ CPU แผนฟรีมีแค่ 10 ms */
async function call(env, req, data) {
  if (!env.SHEET_BACKUP_URL || !env.SYNC_KEY) throw new Error('ยังไม่ได้ตั้ง SHEET_BACKUP_URL');
  const json = JSON.stringify({ key: env.SYNC_KEY, ...req });
  let body = json, sending;
  if (data) {
    const enc = new TextEncoder(), parts = [enc.encode(json.slice(0, -1) + ',"data64":"'), data, enc.encode('"}')];
    const { readable, writable } = new FixedLengthStream(parts.reduce((n, p) => n + p.length, 0));
    body = readable;
    sending = (async () => { const w = writable.getWriter(); for (const p of parts) await w.write(p); await w.close(); })().catch(() => {});
  }
  const signal = AbortSignal.timeout(TIMEOUT);
  let res = await fetch(env.SHEET_BACKUP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal, redirect: 'manual' });
  await sending;
  // Apps Script ตอบ 302 เสมอ ต้องตามไปอ่านเอง เพราะ body แบบ stream ใช้การตาม redirect อัตโนมัติไม่ได้
  if (res.status === 302) { await res.body?.cancel(); res = await fetch(res.headers.get('Location'), { signal }); }
  if (!res.ok || !/json/.test(res.headers.get('Content-Type') || '')) { await res.body?.cancel(); throw new Error('Apps Script ตอบ ' + res.status); }
  return res;
}

/** แยก data64 ออกจากคำขออัปโหลดก้อนใหญ่ โดยไม่ต้อง JSON.parse ทั้งก้อน */
export function splitUpload(bytes) {
  const mark = '"data64":"', dec = new TextDecoder(), head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 8192)).indexOf(mark);
  if (head < 0) return null;
  const start = head + mark.length, end = bytes.indexOf(34, start), slash = bytes.indexOf(92, start);
  if (end < 0 || (slash >= 0 && slash < end) || bytes.length - end > 8192) return null;   // มี " หรือ \ แทรก = ไม่ใช่ base64
  const req = parse(dec.decode(bytes.subarray(0, start)) + dec.decode(bytes.subarray(end)), null);
  if (req?.action !== 'uploadFile' || req.payload?.data64 !== '') return null;
  req.payload.data64 = bytes.subarray(start, end);
  return req;
}

// ---------- AI ----------
const FLASH = ['gemini-3.5-flash', 'gemini-3-flash', 'gemini-3.1-flash-lite', 'gemini-1.5-flash'];
const MODEL = {
  opec: { models: FLASH, temperature: 0.6, maxOutputTokens: 1200 },
  pondok: { models: FLASH, temperature: 0.3, maxOutputTokens: 1800 },
  tadika: { models: ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'], temperature: 0.3, maxOutputTokens: 500 }
};
const SORRY = 'ขออภัยค่ะ ขณะนี้น้องศึกษาไม่สามารถดึงข้อมูลได้ค่ะ', NO_KEY = 'ยังไม่ได้ตั้งค่า Gemini API Key จึงไม่สามารถสร้างรายงานด้วย AI ได้';
const sum = (list, k) => list.reduce((n, r) => n + (Number(r[k]) || 0), 0), at = r => [r.subdist, r.dist].filter(Boolean).join(' ');
const CONTEXT = {
  opec: l => '[ข้อมูลจริงจากฐานข้อมูลระบบนิเทศออนไลน์สถานศึกษาเอกชนในระบบ — ใช้ตัวเลขเหล่านี้ตอบ ไม่ควรแต่งตัวเลข]\n\n' +
    `1. สถานศึกษาเอกชน: ทั้งหมด ${l.length} แห่ง\n   - ครุรวม ${sum(l, 'staff')} คน\n   - นักเรียนรวม ${sum(l, 'students')} คน\n\nรายชื่อสถานศึกษา:\n` +
    l.map(r => `• ${r.name || '-'} | ที่ตั้ง: ${at(r)} | โทร: ${r.phone || '-'} | ${text(r.form) || '-'} | ครู ${r.staff || 0} คน | นร. ${r.students || 0} คน`).join('\n'),
  pondok: l => '[ข้อมูลจริงจากฐานข้อมูลของระบบนิเทศออนไลน์สถาบันศึกษาปอเนาะ — ใช้ตัวเลขเหล่านี้ตอบ ไม่ควรแต่งตัวเลข]\n\n' +
    `1. สถาบันปอเนาะ: ทั้งหมด ${l.length} แห่ง\n   - บุคลากรรวม ${sum(l, 'staff')} คน\n   - ผู้เรียนรวม ${sum(l, 'students')} คน (ในนั้นเป็นผู้เรียนต่างชาติ ${sum(l, 'foreign')} คน)\n\nรายชื่อสถาบันปอเนาะ (ข้อมูลสำหรับตอบคำถามรายสถาบัน):\n` +
    l.map(r => `• ${r.name || '-'} | ที่ตั้ง: ${at(r)} | โทร: ${r.phone || '-'} | บุคลากร ${r.staff || 0} คน | นร. ${r.students || 0} คน${Number(r.foreign) ? ` | ต่างชาติ ${r.foreign} คน` : ''}`).join('\n'),
  tadika: l => {
    const [tm, tf, sm, sf] = ['tMale', 'tFemale', 'sMale', 'sFemale'].map(k => sum(l, k));
    return '[ข้อมูลจริงจากฐานข้อมูลระบบนิเทศออนไลน์ตาดีกา — ใช้ตัวเลขเหล่านี้ตอบ ไม่ควรแต่งตัวเลข]\n\n' +
      `1. ศูนย์ตาดีกา: ทั้งหมด ${l.length} แห่ง\n   - ครูผู้สอนรวม ${tm + tf} คน (ชาย ${tm} / หญิง ${tf})\n   - ผู้เรียนรวม ${sm + sf} คน (ชาย ${sm} / หญิง ${sf})\n\nรายชื่อศูนย์ตาดีกา (ข้อมูลสำหรับตอบคำถามรายศูนย์):\n` +
      l.map(r => `• ${r.name || '-'} | ประธาน: ${r.head || '-'} | ที่ตั้ง: ${at(r)} | โทร: ${r.phone || '-'} | ครู ${r.tTotal || 0} คน | นร. ${r.sTotal || 0} คน`).join('\n');
  }
};

async function ask(env, type, question, context, options) {
  const facts = type === 'opec' ? context : context && 'โปรดใช้ข้อมูลความจริงต่อไปนี้ในการตอบคำถามผู้ใช้ หากตัวเลขเป็น 0 แปลว่ายังไม่ได้บันทึกข้อมูล:\n' + context;
  const prompt = SYSTEM[type] + (type === 'opec' ? '' : '\n\n') + (facts && facts + '\n\n') + 'คำถามจากผู้ใช้: ' + question;
  try {
    const out = await (await call(env, { op: 'ai', prompt, ...MODEL[type], ...options })).json();
    if (out?.success !== true) console.error('ai', out?.code, out?.message);
    return out || {};
  } catch (e) { console.error('ai', e.message); return {}; }
}

export const chat = type => async ({ env, db, payload }) => {
  const question = text(payload), low = question.toLowerCase();
  if (!question) return { reply: 'กรุณาพิมพ์คำถามก่อนครับ' };
  if (question.length > MAX_QUESTION) return { reply: 'คำถามยาวเกินไป กรุณาย่อให้สั้นลงครับ' };
  const context = await cached(db, 'ai:' + type, [type], async () => CONTEXT[type]((await registers(db, type)).map(o => o.reg)));
  const out = await ask(env, type, question, context);
  return { reply: out.text || (type === 'opec' || out.code === 'NO_KEY' ? OFFLINE[type](low) : SORRY) };
};

const report = out => (out.text ? { success: true, text: out.text } : fail(out.code === 'NO_KEY' ? NO_KEY : 'AI ไม่สามารถสร้างรายงานได้ในขณะนี้ กรุณาลองใหม่'));
export async function pondokReport({ env, payload }) {
  const prompt = text(payload?.prompt);
  if (!prompt) return fail('ไม่พบข้อมูลสำหรับจัดทำรายงาน');
  if (prompt.length > MAX_PROMPT) return fail('ข้อมูลรายงานยาวเกินกำหนด กรุณาเลือกช่วงข้อมูลให้น้อยลง');
  const { text: reply, ...rest } = report(await ask(env, 'pondok', prompt, ''));
  return reply ? { ...rest, reply } : rest;
}
export async function tadikaReport({ env, payload }) {
  const r = obj(payload?.report), filters = obj(r.filters), id = text(filters.centerId), records = Array.isArray(payload?.records) ? payload.records : [];
  if (!id || filters.type !== 'ตาดีกา') return fail('กรุณาเลือกตาดีกาก่อนออกรายงาน');
  if (records.some(x => !x || text(x.id) !== id || x.type !== 'ตาดีกา')) return fail('ข้อมูลรายงานต้องเป็นของตาดีกาที่เลือกเท่านั้น');
  if (!records.length) return fail('ไม่มีข้อมูลผลนิเทศในช่วงที่เลือก');
  const context = JSON.stringify({ title: r.title || 'รายงานผลการนิเทศ', filters, totals: r.totals || {}, records: records.slice(0, 100) });
  const question = 'ช่วยเรียบเรียงรายงานผลการนิเทศภาษาไทยอย่างเป็นทางการ โดยยึดข้อมูลในบริบทเท่านั้น ห้ามแต่งตัวเลขหรือสรุปเกินหลักฐาน ระบุภาพรวม จุดแข็ง ประเด็นที่ควรสนับสนุน และข้อเสนอแนะเชิงพัฒนา ใช้ถ้อยคำไม่จัดอันดับหรือตีตราศูนย์ หากจำนวนข้อมูลเกิน 100 รายการ บริบทนี้เป็นเพียงตัวอย่างที่ระบบส่งให้ประกอบสถิติรวม จึงห้ามอนุมานความถี่เกินสถิติรวม ข้อมูลรายงาน: ' + (r.kind || 'รายงานสรุป');
  return report(await ask(env, 'tadika', question, context, { maxOutputTokens: 2048 }));   // เดิม 500 รายงานจึงถูกตัดกลางคัน
}

// ---------- ไฟล์แนบ ----------
export const files = (op, permission) => async ({ env, db, payload, user }) => {
  const p = obj(payload), big = p.data64 instanceof Uint8Array;
  if (!text(p.schoolId)) return fail('ไม่พบรหัสโรงเรียน');
  if ((op === 'get' || op === 'delete') && !text(p.id)) return fail('ข้อมูลไม่ครบถ้วน');
  if (op === 'upload' && (!text(p.filename) || !p.data64?.length)) return fail('ไม่พบข้อมูลไฟล์');
  const org = await findOrg(db, 'opec', p.schoolId);
  if (!org) return fail('ไม่พบรหัสโรงเรียนในข้อมูล');
  if (!permission.some(x => can(user, x, org))) return fail('ไม่มีสิทธิ์ใช้ไฟล์ของสถานศึกษานี้', 'FORBIDDEN');
  try {
    // ส่งคำตอบต่อเป็น stream เพราะไฟล์ที่เปิดอาจใหญ่
    return await call(env, { op: 'files.' + op, folder: text(org.reg.id), id: text(p.id), filename: text(p.filename), mime: text(p.mime), user: user.username, admin: can(user, 'evaluation.edit_any', org),
      ...(op === 'upload' && !big ? { data64: text(p.data64) } : {}) }, big ? p.data64 : null);
  } catch (e) { console.error('files', e.message); return fail('เชื่อมต่อที่เก็บไฟล์ไม่สำเร็จ กรุณาลองใหม่', 'DRIVE_UPLOAD_ERROR'); }
};
