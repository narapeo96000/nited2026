// สถิติสาธารณะ รูปแบบเดียวกับ API เดิม
import { levelOf } from './evaluations.js';
import { normalizeForm, registers } from './orgs.js';
import { text, toBkk } from './util.js';

const EVALS = `FROM visits v JOIN organizations o ON o.id = v.org_id JOIN evaluations e ON e.visit_id = v.id JOIN legacy_records l ON l.evaluation_id = e.id
  WHERE o.type_code = ? AND v.deleted_at IS NULL AND e.deleted_at IS NULL`;
const num = x => Number(text(x).replace(/,/g, '')) || 0;
const sum = (list, key) => list.reduce((n, o) => n + num(o.reg[key]), 0);

export async function stats(db, type, isPublic) {
  const orgs = await registers(db, type);
  const [groups, latestRows, users] = (await db.batch([
    db.prepare(`SELECT v.org_id, e.pct, e.grade, l.level, count(*) AS n ${EVALS} GROUP BY 1, 2, 3, 4`).bind(type),
    db.prepare(`SELECT e.created_at, e.pct, e.grade, l.level, l.org_name, l.form_type, json_extract(o.register, '$.id') AS code ${EVALS} ORDER BY e.created_at DESC, e.id DESC LIMIT 10`).bind(type),
    db.prepare('SELECT count(*) AS n FROM users')
  ])).map(r => r.results);
  const levels = { 'ดีมาก': 0, 'ดี': 0, 'พอใช้': 0, 'ต้องปรับปรุง': 0, ...(type === 'pondok' ? { 'ไม่ประเมิน': 0 } : {}), ...(type === 'opec' ? {} : { 'ไม่ระบุ': 0 }) };
  let totalEval = 0, total = 0, count = 0;
  for (const g of groups) {
    totalEval += g.n;
    const level = levelOf(g) in levels ? levelOf(g) : 'ไม่ระบุ';
    if (level in levels) levels[level] += g.n;
    if (g.pct != null && (g.pct > 0 || type === 'opec')) { total += g.pct * g.n; count += g.n; }   // ปอเนาะ/ตาดีกา: ร้อยละ 0 = ยังไม่ให้คะแนน
  }
  const common = { totalEval, totalUsers: users[0].n, avgPct: count ? Math.round(total / count) : 0, levelCounts: levels };
  const latest = latestRows.map(r => ({ timestamp: toBkk(r.created_at), name: r.org_name, r }));

  if (type === 'opec') {
    const typeCount = { 'แบบสอนสามัญ': 0, 'แบบสอนสามัญควบคู่ศาสนาอิสลาม': 0, 'การศึกษาสงเคราะห์': 0 };
    for (const o of orgs) { const f = normalizeForm(o.reg.form); if (f) typeCount[f] = (typeCount[f] || 0) + 1; }
    return { success: true, data: { totalSchools: orgs.length, areaEval: totalEval, staff: sum(orgs, 'staff'), students: sum(orgs, 'students'), typeCount, ...common,
      latest: latest.map(({ r, ...x }) => ({ ...x, id: r.code, form: r.form_type, pct: isPublic ? '' : r.pct ?? '', level: isPublic ? '' : levelOf(r) })) } };
  }
  if (type === 'pondok') return { success: true, data: { totalPondok: orgs.length, staff: sum(orgs, 'staff'), students: sum(orgs, 'students'), foreign: sum(orgs, 'foreign'), ...common,
    latest: latest.map(({ r, ...x }) => ({ ...x, formType: r.form_type, pct: r.pct ?? 0, level: levelOf(r) in levels ? levelOf(r) : 'ไม่ระบุ' })) } };

  const seen = new Set(groups.map(g => g.org_id));
  const people = (list, m, f, t) => {
    const male = sum(list, m), female = sum(list, f);
    return { male, female, total: list.reduce((n, o) => n + (num(o.reg[t]) || num(o.reg[m]) + num(o.reg[f])), 0) };
  };
  const summary = list => {
    const status = list.map(o => text(o.reg.status)).filter(Boolean), yes = status.filter(s => s.includes('จดทะเบียน') && !s.includes('ไม่')).length;
    return { n: list.length, yes, no: status.length - yes, teachers: people(list, 'tMale', 'tFemale', 'tTotal'), students: people(list, 'sMale', 'sFemale', 'sTotal') };
  };
  const done = summary(orgs.filter(o => seen.has(o.id))), all = summary(orgs);
  return { success: true, data: { totalTadika: done.n, registered: done.yes, unregistered: done.no, teachers: done.teachers, students: done.students, ...common,
    latest: latest.map(({ r, ...x }) => ({ ...x, pct: r.pct ?? 0, level: levelOf(r) in levels ? levelOf(r) : 'ไม่ระบุ' })),
    tkTotal: all.n, tkReg: all.yes, tkUnreg: all.no, tkTeachers: all.teachers, tkStudents: all.students } };
}

// คำตอบสาธารณะเก็บในหน่วยความจำของ Worker จนกว่าเลข revision ของระบบนั้นจะเปลี่ยน (อ่านฐานเพียงไม่กี่แถว)
const cache = new Map();
export async function cached(db, key, scopes, build) {
  const rows = (await db.prepare(`SELECT scope, n FROM revisions WHERE scope IN (${scopes.map(() => '?').join()}) ORDER BY scope`).bind(...scopes).all()).results;
  const rev = JSON.stringify(rows), hit = cache.get(key);
  if (hit?.rev === rev) return hit.value;
  const value = await build();
  cache.set(key, { rev, value });
  return value;
}
