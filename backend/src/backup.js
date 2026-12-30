// ส่งคิว sheet_outbox ลง Google Sheet ผ่าน sync/sync.gs : ส่งทันทีหลังตอบผู้ใช้ และตามเก็บทุก 5 นาทีถ้าส่งไม่สำเร็จ
import { ROLE_ADMIN, ROLE_USER } from './auth.js';
import { levelOf } from './evaluations.js';
import { parse, toBkk } from './util.js';

const LEASE = 60, ROUNDS = 8, BATCH = 60, MAX_BYTES = 400_000;
const DATA = { opec: 'AREA_EVALUATIONS', pondok: 'DATA_PONDOK', tadika: 'DATA_TADEKA' }, ADDR = { opec: 'ADDR_SCHOOL', pondok: 'ADDR_PONDOK', tadika: 'ADDR_TADEKA' };
export const REGISTER_KEYS = {
  opec: ['id', 'name', 'address', 'dist', 'subdist', 'phone', 'form', 'admin', 'staff', 'students', 'coords'],
  pondok: ['id', 'name', 'address', 'dist', 'subdist', 'phone', 'staff', 'students', 'foreign', 'coords'],
  tadika: ['id', 'status', 'mosque', 'name', 'head', 'eduSec', 'eduRel', 'foundedDate', 'regNum', 'address', 'subdist', 'dist', 'phone', 'size',
    'tMale', 'tFemale', 'tTotal', 'sMale', 'sFemale', 'sTotal', 'lat', 'lng', 'rooms']
};
const now = () => Math.floor(Date.now() / 1000);

function evaluationRow(r) {
  const p = parse(r.part_scores, []), at = toBkk(r.created_at);
  return r.type_code === 'opec' ? [at, r.official_code, r.org_name, r.visit_date ?? '', r.supervisor, r.details]
    : [at, r.official_code, r.org_name, r.form_type, ...[0, 1, 2, 3].map(i => p[i] ?? ''), r.score ?? '', r.pct ?? '', levelOf(r), r.details, r.supervisor, r.last_editor, toBkk(r.last_edit_at)];
}

async function pending(db) {
  // รายการที่พลาดซ้ำส่งทีละรายการ จะได้ไม่ดึงรายการอื่นให้ค้างไปด้วย
  const head = await db.prepare('SELECT tries FROM sheet_outbox ORDER BY tries, seq LIMIT 1').first();
  if (!head) return [];
  const due = `(SELECT * FROM sheet_outbox ORDER BY tries, seq LIMIT ${head.tries >= 3 ? 1 : BATCH}) q`;
  const [evals, orgs, users] = (await db.batch([
    db.prepare(`SELECT q.seq, e.id, e.created_at, e.score, e.pct, e.grade, e.deleted_at, o.type_code, o.official_code, json_extract(l.details, '$.visitDate') AS visit_date, l.*
      FROM ${due} JOIN evaluations e ON e.id = q.entity_id JOIN legacy_records l ON l.evaluation_id = e.id JOIN visits v ON v.id = e.visit_id JOIN organizations o ON o.id = v.org_id WHERE q.entity = 'evaluation'`),
    db.prepare(`SELECT q.seq, o.id, o.type_code, o.register, o.deleted_at FROM ${due} JOIN organizations o ON o.id = q.entity_id WHERE q.entity = 'organization'`),
    db.prepare(`SELECT q.seq, u.id, u.username, u.password_hash, u.status, p.full_name, p.phone, EXISTS (SELECT 1 FROM user_roles WHERE user_id = u.id AND role_code = 'admin') AS admin
      FROM ${due} JOIN users u ON u.id = q.entity_id JOIN people p ON p.id = u.person_id WHERE q.entity = 'user'`)
  ])).map(x => x.results);
  const all = [
    ...evals.map(r => ({ seq: r.seq, id: r.id, sheet: DATA[r.type_code], deleted: !!r.deleted_at, row: evaluationRow(r) })),
    ...orgs.map(r => { const reg = parse(r.register); return { seq: r.seq, id: r.id, sheet: ADDR[r.type_code], deleted: !!r.deleted_at, row: REGISTER_KEYS[r.type_code].map(k => reg[k] ?? '') }; }),
    ...users.map(u => ({ seq: u.seq, id: u.id, sheet: 'USERS', deleted: false, row: [u.username, u.password_hash, u.full_name, u.phone || '', { active: 'ใช้งาน', pending: 'รออนุมัติ' }[u.status] || 'ระงับ', u.admin ? ROLE_ADMIN : ROLE_USER] }))
  ].sort((a, b) => a.seq - b.seq);
  let size = 0;
  return all.filter((x, i) => { size += JSON.stringify(x.row).length; return !i || size < MAX_BYTES; });
}

async function send(env, items) {
  const res = await fetch(env.SHEET_BACKUP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: env.SYNC_KEY, items }), signal: AbortSignal.timeout(25_000) });
  const out = parse(await res.text(), null);
  if (!res.ok || out?.success !== true) throw new Error('ชีตไม่รับข้อมูล ' + res.status + ' ' + String(out?.message || '').slice(0, 100));
}

/** ส่งจนคิวหมดหรือครบรอบ ผู้ส่งมีได้ทีละหนึ่งราย (กัน Apps Script ทำงานซ้อนเกินโควตา) */
export async function flush(env) {
  if (!env.SHEET_BACKUP_URL || !env.SYNC_KEY) return;
  const db = env.DB;
  for (let round = 0; round < ROUNDS;) {
    const until = now() + LEASE;
    const claim = await db.prepare("UPDATE settings SET value = ?1 WHERE key = 'backup:lease' AND CAST(value AS INTEGER) < ?2 AND EXISTS (SELECT 1 FROM sheet_outbox)").bind(String(until), now()).run();
    if (!claim.meta.changes) return;
    let failed = false;
    try {
      for (; round < ROUNDS; round++) {
        const items = await pending(db);
        if (!items.length) break;
        const seqs = JSON.stringify(items.map(x => x.seq));
        try {
          await send(env, items);
          // ถ้ามีการแก้ระหว่างส่ง รายการนั้นได้ seq ใหม่ จึงยังอยู่ในคิว
          await db.prepare('DELETE FROM sheet_outbox WHERE seq IN (SELECT value FROM json_each(?))').bind(seqs).run();
        } catch (e) {
          console.error('backup', e.message);
          await db.prepare('UPDATE sheet_outbox SET tries = tries + 1, last_error = ? WHERE seq IN (SELECT value FROM json_each(?))').bind(e.message.slice(0, 200), seqs).run();
          failed = true;
          break;
        }
      }
    } finally { await db.prepare("UPDATE settings SET value = '0' WHERE key = 'backup:lease' AND value = ?").bind(String(until)).run(); }
    if (failed) return;
  }   // วนตรวจอีกครั้งหลังคืนสิทธิ์ เผื่อมีรายการเข้าคิวช่วงนั้นพอดี
}

/** เข้าคิวทั้งระบบ: ใช้ตอนสลับมาใช้ D1 และเมื่อต้องการสร้างชีตสำรองใหม่ */
export function enqueueAll(db, scope) {
  const [entity, ids, args] = scope === 'users' ? [['user'], ['SELECT id FROM users'], []]
    : [['organization', 'evaluation'], ['SELECT id FROM organizations WHERE type_code = ?1', 'SELECT e.id FROM evaluations e JOIN visits v ON v.id = e.visit_id JOIN organizations o ON o.id = v.org_id WHERE o.type_code = ?1 AND e.deleted_at IS NULL'], [scope]];
  return entity.flatMap((name, i) => [
    db.prepare(`DELETE FROM sheet_outbox WHERE entity = '${name}' AND entity_id IN (${ids[i]})`).bind(...args),
    db.prepare(`INSERT INTO sheet_outbox(entity, entity_id) SELECT '${name}', id FROM (${ids[i].replace('SELECT e.id', 'SELECT e.id AS id')})`).bind(...args)
  ]);
}
