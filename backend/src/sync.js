// ย้ายข้อมูลจากชีต (เรียกจาก sync/sync.gs เท่านั้น ต้องมี SYNC_KEY)
// ระหว่างที่ master ของระบบใดเป็น "sheet" ระบบนั้นรับข้อมูลจากชีตได้และหน้าเว็บเขียนไม่ได้ พอสลับเป็น "d1" จะกลับกัน จึงไม่มีช่วงที่เขียนสองที่
import { bumpRevision, hashPassword, isHash, ROLE_ADMIN, userStatements } from './auth.js';
import { enqueueAll, REGISTER_KEYS } from './backup.js';
import { deleteStatements, evaluationStatements, loadForm, MAP, splitAnswers } from './evaluations.js';
import { saveOrg } from './orgs.js';
import { fail, fromBkk, numberIn, obj, parse, sha256, text } from './util.js';

const TYPES = ['opec', 'pondok', 'tadika'];
const SHEETS = { opec: 'AREA_EVALUATIONS', pondok: 'DATA_PONDOK', tadika: 'DATA_TADEKA' };
const ADDR = { opec: 'ADDR_SCHOOL', pondok: 'ADDR_PONDOK', tadika: 'ADDR_TADEKA' };
const PONDOK_HEADERS = { id: /^รหัส/, name: /^ชื่อ/, address: /^ที่อยู่/, dist: /^อำเภอ/, subdist: /^ตำบล/, phone: /^โทร/, staff: /บุคลากร/, students: /ผู้เรียน(?!ต่างชาติ)/, foreign: /ผู้เรียนต่างชาติ/, coords: /^พิกัด/ };

export const master = async (db, scope) => parse((await db.prepare('SELECT value FROM settings WHERE key = ?').bind('master:' + scope).first())?.value, 'sheet');
const issue = (db, sheet, key, raw, why) => db.prepare('INSERT INTO import_rows(sheet, row_key, raw, issue) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(sheet, row_key) DO UPDATE SET raw = excluded.raw, issue = excluded.issue WHERE raw <> excluded.raw OR issue <> excluded.issue').bind(sheet, key, JSON.stringify(raw), why);
// ช่องที่ชีตแปลงเป็นวันที่ ไม่มีเวลา
const day = v => (typeof v === 'string' ? v.replace(/^(\d{4}-\d\d-\d\d) 00:00:00$/, '$1') : v);
const reason = e => e.message.match(/EMPTY_EVALUATION|VERSION_CONFLICT|CHECK constraint failed: \w+|UNIQUE constraint failed: [\w., ]+/)?.[0] || 'ERROR: ' + e.message.slice(0, 80);

async function users(db, rows) {
  if (await master(db, 'users') !== 'sheet') return fail('บัญชีผู้ใช้ย้ายมาฐานใหม่แล้ว ไม่รับข้อมูลจากชีต', 'NOT_SHEET_MASTER');
  if (!rows.length) return fail('ไม่พบบัญชีผู้ใช้ในชีต');
  const old = new Map((await db.prepare("SELECT u.id, u.person_id, u.username, u.password_hash, u.status, p.full_name, coalesce(p.phone, '') AS tel, (SELECT max(role_code = 'admin') FROM user_roles WHERE user_id = u.id) AS admin FROM users u JOIN people p ON p.id = u.person_id").all())
    .results.map(u => [u.username.toLowerCase(), u]));
  const seen = new Set(), out = [], skipped = [];
  for (const r of rows) {
    const username = text(r[0]), password = text(r[1]), key = username.toLowerCase();
    if (!username) continue;
    if (seen.has(key) || !password) { skipped.push(username); continue; }
    seen.add(key);
    const status = { '': 'active', 'ใช้งาน': 'active', 'รออนุมัติ': 'pending' }[text(r[4])] || 'disabled';
    const role = (text(r[5]) || (key === 'admin' ? ROLE_ADMIN : '')) === ROLE_ADMIN ? 'admin' : 'supervisor', fname = text(r[2]) || username, tel = text(r[3]), u = old.get(key);
    // ผู้ดูแลพิมพ์รหัสใหม่ในชีตเป็นข้อความ -> เก็บเป็น hash เสมอ
    if (!u) { out.push(...userStatements(db, { username, password_hash: isHash(password) ? password : hashPassword(password), fname, tel, status, role })); continue; }
    if (u.password_hash !== password || u.status !== status) {
      out.push(db.prepare('UPDATE users SET password_hash = ?, status = ? WHERE id = ?').bind(isHash(password) ? password : hashPassword(password), status, u.id), db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id));
    }
    if (u.full_name !== fname || u.tel !== tel) out.push(db.prepare('UPDATE people SET full_name = ?, phone = ? WHERE id = ?').bind(fname, tel || null, u.person_id));
    if (!!u.admin !== (role === 'admin')) out.push(db.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(u.id), db.prepare('INSERT INTO user_roles(user_id, role_code) VALUES (?, ?)').bind(u.id, role));
  }
  for (const [key, u] of old) if (!seen.has(key) && u.status !== 'disabled') out.push(db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(u.id), db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id));
  if (out.length) await db.batch(out);
  return { success: true, users: seen.size, statements: out.length, skipped };
}

// rows: [[คีย์ (รหัส|ลำดับ), ...เซลล์]] ลำดับ > 0 = รหัสซ้ำในชีต
async function orgs(db, type, rows, header) {
  let columns = REGISTER_KEYS[type].map((k, i) => [k, i]);
  if (type === 'pondok') {
    const h = (header || []).map(x => text(x).replace(/\s+/g, ''));
    columns = Object.entries(PONDOK_HEADERS).map(([k, re]) => [k, h.findIndex(x => re.test(x)), h.filter(x => re.test(x)).length]);
    if (columns.some(c => c[2] !== 1)) return fail('หัวตาราง ADDR_PONDOK แถว 2 ไม่ถูกต้อง');
  }
  const regs = rows.map(([key, ...r]) => ({ key: text(key), reg: Object.fromEntries(columns.map(([k, i]) => [k, day(r[i] ?? '')])) })).filter(x => text(x.reg.id));
  const found = (await db.prepare('SELECT id, official_code, version, register FROM organizations WHERE type_code = ? AND official_code IN (SELECT value FROM json_each(?))').bind(type, JSON.stringify(regs.map(x => text(x.reg.id)))).all()).results;
  const have = new Map(found.map(o => [o.official_code, o])), count = { added: 0, changed: 0, same: 0, issues: 0 };
  await Promise.all(regs.map(async ({ key, reg }) => {   // ส่งพร้อมกันเพื่อไม่ต้องรอทีละแถว แต่ละแถวเป็น transaction ของตัวเอง
    const org = have.get(text(reg.id)), stored = JSON.stringify(reg);
    // รหัสซ้ำในชีต: แถวแรกเป็นตัวจริง แถวหลังเข้ารายการตรวจ
    if (!key.endsWith('|0')) { await issue(db, ADDR[type], key, reg, 'duplicate_code').run(); count.issues++; return; }
    if (org && org.register === stored) { count.same++; return; }
    try {
      await db.batch([...saveOrg(db, type, reg, org), db.prepare('DELETE FROM import_rows WHERE sheet = ? AND row_key = ?').bind(ADDR[type], key)]);
      count[org ? 'changed' : 'added']++;
    } catch (e) { await issue(db, ADDR[type], key, reg, reason(e)).run(); count.issues++; }
  }));
  return { success: true, ...count };
}

// rows: [[คีย์ (เวลา|รหัส|ลำดับ), ...เซลล์]]
async function evaluations(db, type, rows) {
  const sheet = SHEETS[type], id = key => 'sheet:' + sheet + ':' + key, count = { added: 0, changed: 0, same: 0, issues: 0 };
  const list = rows.map(([key, ...r]) => ({ key: text(key), r, hash: sha256(JSON.stringify(r)) }));
  const [olds, orgRows] = (await db.batch([
    db.prepare('SELECT e.id, e.visit_id, e.version, e.request_id, e.created_at, l.content_hash FROM evaluations e JOIN legacy_records l ON l.evaluation_id = e.id WHERE e.request_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(list.map(x => id(x.key)))),
    db.prepare('SELECT id, official_code FROM organizations WHERE type_code = ? AND official_code IN (SELECT value FROM json_each(?))').bind(type, JSON.stringify(list.map(x => text(x.r[1]))))
  ])).map(x => x.results);
  const have = new Map(olds.map(o => [o.request_id, o])), org = new Map(orgRows.map(o => [o.official_code, o]));
  await Promise.all(list.map(async ({ key, r, hash }) => {
    const current = have.get(id(key));
    if (current?.content_hash === hash) { count.same++; return; }
    const bad = async why => { await issue(db, sheet, key, r, why).run(); count.issues++; };
    const json = type === 'opec' ? r[5] : r[11], details = obj(parse(json, null)), createdAt = fromBkk(r[0]);
    if (!org.get(text(r[1]))) { await bad('unknown_organization'); return; }
    if (!createdAt) { await bad('bad_timestamp'); return; }
    if (!Object.keys(details).length) { await bad('bad_details'); return; }
    const formType = type === 'opec' ? 'นิเทศทั่วไประดับพื้นที่' : text(r[3]), mapped = MAP[type](details, formType), form = await loadForm(db, mapped.form);
    if (!form) { await bad('unknown_form'); return; }
    const { good, bad: unmapped } = splitAnswers(form, mapped.answers), supervisor = text(r[type === 'opec' ? 4 : 12]);
    // DATA_PONDOK รุ่นเก่าสลับคอลัมน์ผู้แก้ไขกับเวลาแก้ไข
    const [editor, editAt] = type === 'opec' ? ['', null] : fromBkk(r[13]) ? [text(r[14]), fromBkk(r[13])] : [text(r[13]), fromBkk(r[14])];
    try {
      await db.batch([...evaluationStatements(db, { type, org: org.get(text(r[1])), form, answers: good, bad: unmapped, date: mapped.date, roundText: mapped.roundText, context: mapped.context, formType,
        parts: type === 'opec' ? [] : r.slice(4, 8).map(x => { const n = numberIn(x, 1000); return Number.isNaN(n) ? '' : n; }), level: type === 'opec' ? '' : text(r[10]), details: JSON.stringify(details), orgName: text(r[2]), supervisor, editor, editAt,
        hash, createdAt, personName: supervisor, source: 'sheet', requestId: id(key) }, current),
      db.prepare('DELETE FROM import_rows WHERE sheet = ? AND row_key = ?').bind(sheet, key)]);
      count[current ? 'changed' : 'added']++;
    } catch (e) { await bad(reason(e)); }
  }));
  return { success: true, ...count };
}

// หลังส่งครบทุกแถว: รายการที่ถูกลบจากชีตไปแล้วให้ลบตาม
async function finish(db, type, keys) {
  if (!keys.length) return fail('ไม่พบรายการในชีต จึงไม่ลบอะไร');
  const gone = (await db.prepare(`SELECT id, visit_id FROM evaluations WHERE deleted_at IS NULL AND request_id GLOB ? AND request_id NOT IN (SELECT ? || value FROM json_each(?))`)
    .bind(`sheet:${SHEETS[type]}:*`, `sheet:${SHEETS[type]}:`, JSON.stringify(keys)).all()).results;
  if (gone.length) await db.batch(gone.flatMap(row => deleteStatements(db, row, null, type)));
  return { success: true, removed: gone.length };
}

export async function sync(env, req) {
  const db = env.DB;
  const { op, type } = req, rows = Array.isArray(req.rows) ? req.rows : [];
  if (op === 'users') return users(db, rows);
  if (op === 'status') {
    const [settings, issues, counts, queue] = (await db.batch([
      db.prepare("SELECT key, value FROM settings WHERE key LIKE 'master:%'"), db.prepare('SELECT sheet, issue, count(*) AS n FROM import_rows GROUP BY 1, 2'),
      db.prepare('SELECT o.type_code, count(*) AS evaluations FROM evaluations e JOIN visits v ON v.id = e.visit_id JOIN organizations o ON o.id = v.org_id WHERE e.deleted_at IS NULL GROUP BY 1'),
      db.prepare('SELECT count(*) AS waiting, min(queued_at) AS oldest, max(tries) AS tries, max(last_error) AS last_error FROM sheet_outbox')])).map(x => x.results);
    return { success: true, settings, issues, counts, backup: queue[0] };
  }
  if (op === 'master') {
    if (![...TYPES, 'users'].includes(req.scope) || !['sheet', 'd1'].includes(req.value)) return fail('ค่าไม่ถูกต้อง');
    if (req.value === 'd1' && !env.SHEET_BACKUP_URL) return fail('ต้องตั้ง SHEET_BACKUP_URL ก่อน เพื่อให้ทุกการบันทึกมีสำเนาในชีต');
    await db.batch([db.prepare('INSERT INTO settings(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind('master:' + req.scope, JSON.stringify(req.value)), bumpRevision(db, req.scope),
      ...(req.value === 'd1' ? enqueueAll(db, req.scope) : [])]);
    return { success: true, message: req.scope + ' = ' + req.value };
  }
  if (op === 'backupAll') {
    if (![...TYPES, 'users'].includes(req.scope) || await master(db, req.scope) !== 'd1') return fail('ระบบนี้ยังใช้ชีตเป็นหลัก');
    await db.batch(enqueueAll(db, req.scope));
    return { success: true };
  }
  if (!TYPES.includes(type)) return fail('ไม่รู้จักระบบ');
  if (await master(db, type) !== 'sheet') return fail('ระบบนี้ใช้ฐานใหม่แล้ว ไม่รับข้อมูลจากชีต', 'NOT_SHEET_MASTER');
  if (rows.length > 40) return fail('ส่งได้ครั้งละไม่เกิน 40 แถว');   // แผนฟรีเรียกฐานได้ 50 ครั้งต่อคำขอ
  if (op === 'orgs') return orgs(db, type, rows, req.header);
  if (op === 'evaluations') return evaluations(db, type, rows);
  if (op === 'finish') return finish(db, type, Array.isArray(req.keys) ? req.keys.map(String) : []);
  return fail('ไม่รู้จักคำสั่ง');
}
