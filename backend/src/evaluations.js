// ผลนิเทศ: รับ payload แบบเดิมของแต่ละระบบ แปลงเป็นคำตอบรายข้อ แล้วให้ฐานข้อมูลคิดคะแนน
import { bumpRevision, can, canEdit } from './auth.js';
import { auditOrg, findOrg, MESSAGES, registerChanges, saveOrg, TYPE_LABEL } from './orgs.js';
import { academicYear, fail, fromBkk, isoDate, newId, nowIso, numberIn, obj, parse, sha256, text, toBkk, todayBkk } from './util.js';

const GONE = fail('ไม่พบรายการนี้ในตำแหน่งเดิม อาจถูกลบหรือแก้ไขไปแล้ว กรุณาโหลดประวัติใหม่', 'RECORD_CHANGED');
const NOT_OWNER = fail('แก้ไขหรือลบได้เฉพาะผู้บันทึกรายการนี้หรือผู้ดูแลระบบ', 'NOT_OWNER');
const NO_SCOPE = fail('ไม่มีสิทธิ์บันทึกผลนิเทศของสถานศึกษานี้', 'FORBIDDEN');
const DUPLICATE = { success: true, duplicate: true, message: 'รายการนี้บันทึกไว้แล้ว ระบบไม่ได้บันทึกซ้ำ' };
const UNSCORED = ['ไม่ประเมิน', 'ยังไม่กรอก', 'ไม่นำมาพิจารณา'];
const SAME_CONTENT_MS = 600e3, MAX_DETAILS = 49000;

// ---------- แปลง details เดิม -> { form, answers, date, roundText, context } ----------
const add = (list, code, value, note) => {
  const isList = Array.isArray(value);
  if (value == null || (isList ? !value.length : text(value) === '')) return;
  list.push({ c: String(code), v: isList || typeof value === 'object' ? JSON.stringify(value) : value === 'N/A' ? 'NA' : String(value), n: text(note) || null });
};
// แบบตาดีกาครบทุกด้าน: รุ่นเก่าเก็บคะแนนเรียงติดกันทั้งแบบ รุ่นหลังแยกตามหมวด
const TADIKA_SECTIONS = { 1: [5, 5, 5], 2: [4, 6, 4, 4], 3: [4, 5, 4, 4], 4: [5] };
function sectioned(list, sizes) {
  if (!Array.isArray(list)) return [];
  if (list.some(Array.isArray)) return list;
  let at = 0;
  return sizes.map(n => list.slice(at, at += n));
}
export const MAP = {
  opec(d) {
    const answers = [];
    for (const [k, value] of Object.entries(obj(d.ratings))) add(answers, k, value, obj(d.notes)[k]);
    const { ratings, notes, _meta, visitDate, ...context } = d;
    return { form: 'opec-area', answers, date: isoDate(visitDate), roundText: '', context };
  },
  pondok(d) {
    const answers = [], a = obj(d.answers), n = obj(d.notes);
    for (const k of Object.keys(a)) add(answers, k, a[k], n[k]);
    for (const [k, value] of Object.entries(obj(d.summary))) add(answers, k, value);
    if (String(d.formNo) === '6') for (const [code, key] of [['good', 'strengths'], ['develop', 'improve'], ['support', 'support'], ['agreement', 'agreements'], ['comment', 'comment'], ['actionPlan', 'actionPlan']]) {
      if (!answers.some(x => x.c === code)) add(answers, code, d[key]);
    }
    return { form: 'pondok-' + text(d.formNo), answers, date: isoDate(obj(d.meta).date || d.visitDate), roundText: d.round, context: obj(d.meta) };
  },
  tadika(d, formType) {
    const g = obj(d.generalRecord), meta = obj(g.meta), full = [], general = [], base = { date: isoDate(meta.date), roundText: formType, context: meta };
    for (const [f, sizes] of Object.entries(TADIKA_SECTIONS)) {
      const list = sectioned(obj(d.answers)[f], sizes), notes = sectioned(obj(d.notes)[f], sizes);
      list.forEach((sec, si) => Array.isArray(sec) && sec.forEach((value, i) => value && add(full, `${f}.${si + 1}.${i + 1}`, value, (notes[si] || [])[i])));
    }
    if (full.length) for (const k of ['strengths', 'improve', 'comment']) add(full, k, d[k]);
    const list = Array.isArray(g.answers) ? g.answers : [], old = list.some(x => Number(x) > 2);   // รุ่นแรกให้คะแนนทั่วไปเต็ม 3 จึงเก็บไว้แต่ไม่คิดร้อยละ
    list.forEach((value, i) => add(general, (old ? 'old.' : '') + (i + 1), value, (g.notes || [])[i]));
    for (const [k, value] of Object.entries(obj(g.summary))) add(general, k, value);
    const isFull = full.length && (!general.length || formType.includes('ครบทุกด้าน'));
    return { form: isFull ? 'tadika-full' : 'tadika-general', answers: isFull ? full : general, ...base };
  }
};

const forms = new Map();   // แบบที่ประกาศใช้แล้วแก้ไม่ได้ จึงเก็บในหน่วยความจำได้
async function loadForm(db, code, versionId) {
  const key = versionId || code, hit = forms.get(key);
  if (hit && hit.until > Date.now()) return hit.form;
  const { results } = await db.prepare(`SELECT v.id AS version_id, i.code, i.kind, (SELECT json_group_array(value) FROM scale_options o WHERE o.scale_id = i.scale_id) AS options
    FROM forms f JOIN form_versions v ON v.form_id = f.id JOIN form_items i ON i.form_version_id = v.id WHERE f.code = ? AND ${versionId ? 'v.id = ?' : "v.status = 'published'"}`).bind(...[code, versionId].filter(Boolean)).all();
  if (!results.length) return versionId ? loadForm(db, code) : null;
  const form = { versionId: results[0].version_id, items: new Map(results.map(i => [i.code, { kind: i.kind, options: parse(i.options, []) }])) };
  forms.set(key, { form, until: Date.now() + 300e3 });
  return form;
}
function splitAnswers(form, answers) {
  const good = [], bad = [];
  for (const a of answers) {
    const item = form.items.get(a.c);
    (item && item.kind !== 'section' && (!['scale', 'select'].includes(item.kind) || item.options.includes(a.v)) ? good : bad).push(a);
  }
  return { good, bad };
}

// ---------- คำสั่งเขียนฐานข้อมูล 1 รายการ (ใช้ร่วมกันทั้งหน้าเว็บและการนำเข้า) ----------
// rec: { type, org, form, answers, bad, date, roundText, context, formType, parts, level, details, orgName, supervisor, editor, editAt, hash, createdAt, personId | personName, userId, source, requestId }
const VISIT_KEY = 'org_id = ?1 AND round_id = (SELECT id FROM rounds WHERE program_code = ?2 AND academic_year = ?3 AND round_no = ?4) AND visit_date IS ?5 AND deleted_at IS NULL';
export function evaluationStatements(db, rec, current) {
  const visitDay = rec.date || toBkk(rec.createdAt).slice(0, 10), year = academicYear(visitDay);
  const no = Number(text(rec.roundText).match(/ครั้งที่\s*(\d)/)?.[1] || 0);
  const date = rec.date || (rec.source === 'app' ? visitDay : null);
  const context = JSON.stringify(rec.date ? rec.context : { ...rec.context, date_source: rec.source === 'app' ? 'saved_at' : 'missing' });
  const key = [rec.org.id, 'gov-policy', year, no, date], roundId = '(SELECT id FROM rounds WHERE program_code = ?2 AND academic_year = ?3 AND round_no = ?4)';
  const nextSeq = `(SELECT coalesce(max(seq), 0) + 1 FROM visits WHERE ${VISIT_KEY})`;
  const find = 'SELECT id FROM evaluations WHERE request_id = ?';
  const out = [db.prepare("INSERT OR IGNORE INTO rounds(program_code, academic_year, round_no, name) VALUES ('gov-policy', ?, ?, ?)").bind(year, no, no ? 'ครั้งที่ ' + no : 'ไม่ระบุรอบ')];
  if (current) {
    out.push(
      // seq คงเดิมถ้ายังเป็นวันและรอบเดิม
      db.prepare(`UPDATE visits SET seq = CASE WHEN round_id = ${roundId} AND visit_date IS ?5 THEN seq ELSE ${nextSeq} END, round_id = ${roundId}, visit_date = ?5, context = ?6 WHERE id = ?7 AND org_id = ?1`).bind(...key, context, current.visit_id),
      db.prepare("UPDATE evaluations SET status = 'draft', version = ?1 + 1, updated_by = ?2 WHERE id = ?3 AND deleted_at IS NULL").bind(current.version, rec.userId ?? null, current.id),
      db.prepare('DELETE FROM answers WHERE evaluation_id = ?').bind(current.id),
      db.prepare('UPDATE evaluations SET form_version_id = ? WHERE id = ? AND form_version_id <> ?').bind(rec.form.versionId, current.id, rec.form.versionId));
  } else {
    if (rec.personName) out.push(db.prepare('INSERT INTO people(full_name) SELECT ?1 WHERE NOT EXISTS (SELECT 1 FROM people WHERE full_name = ?1)').bind(rec.personName));
    out.push(
      db.prepare(`INSERT INTO visits(org_id, round_id, visit_date, seq, context, source, created_by) VALUES (?1, ${roundId}, ?5, ${nextSeq}, ?6, ?7, ?8)`).bind(...key, context, rec.source, rec.userId ?? null),
      db.prepare(`INSERT INTO evaluations(visit_id, form_version_id, request_id, created_by, created_at) VALUES ((SELECT id FROM visits WHERE ${VISIT_KEY} ORDER BY seq DESC LIMIT 1), ?6, ?7, ?8, ?9)`)
        .bind(...key, rec.form.versionId, rec.requestId, rec.userId ?? null, rec.createdAt));
    if (rec.personId || rec.personName) out.push(db.prepare(`INSERT INTO visit_members(visit_id, person_id, role) SELECT visit_id, ${rec.personId ? '?2' : '(SELECT min(id) FROM people WHERE full_name = ?2)'}, 'lead' FROM evaluations WHERE request_id = ?1`).bind(rec.requestId, rec.personId || rec.personName));
  }
  const ref = current ? '(SELECT ?1)' : `(${find.replace('?', '?1')})`, refValue = current ? current.id : rec.requestId;
  out.push(
    db.prepare(`INSERT INTO answers(evaluation_id, item_id, value, note) SELECT ${ref}, i.id, j.value ->> 'v', j.value ->> 'n' FROM json_each(?2) j JOIN form_items i ON i.form_version_id = ?3 AND i.code = j.value ->> 'c'`).bind(refValue, JSON.stringify(rec.answers), rec.form.versionId),
    db.prepare(`UPDATE evaluations SET status = 'submitted' WHERE id = ${ref}`).bind(refValue),
    db.prepare(`INSERT INTO legacy_records(evaluation_id, form_type, part_scores, level, details, org_name, supervisor, last_editor, last_edit_at, content_hash, unmapped) VALUES (${ref}, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
      ON CONFLICT(evaluation_id) DO UPDATE SET form_type = excluded.form_type, part_scores = excluded.part_scores, level = excluded.level, details = excluded.details,
        last_editor = excluded.last_editor, last_edit_at = excluded.last_edit_at, content_hash = excluded.content_hash, unmapped = excluded.unmapped`)
      .bind(refValue, rec.formType, JSON.stringify(rec.parts), rec.level, rec.details, rec.orgName, rec.supervisor, rec.editor, rec.editAt, rec.hash, rec.bad.length ? JSON.stringify(rec.bad) : null),
    bumpRevision(db, rec.type));
  return out;
}
export const deleteStatements = (db, row, userId, type) => [
  // เปลี่ยน request_id เพื่อให้หน้าเว็บส่งเนื้อหาเดิมเป็นรายการใหม่ได้หลังลบ
  db.prepare("UPDATE evaluations SET deleted_at = ?, updated_by = ?, request_id = request_id || '#' || id WHERE id = ? AND deleted_at IS NULL").bind(nowIso(), userId, row.id),
  db.prepare('UPDATE visits SET deleted_at = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM evaluations WHERE visit_id = visits.id AND deleted_at IS NULL)').bind(nowIso(), row.visit_id),
  bumpRevision(db, type)
];

// ---------- อ่าน ----------
const ROW_SQL = `SELECT e.id, e.visit_id, e.version, e.score, e.pct, e.grade, e.created_at, e.created_by, l.*, f.code AS form_code, e.form_version_id
  FROM visits v JOIN evaluations e ON e.visit_id = v.id JOIN legacy_records l ON l.evaluation_id = e.id JOIN form_versions fv ON fv.id = e.form_version_id JOIN forms f ON f.id = fv.form_id
  WHERE v.org_id = ? AND v.deleted_at IS NULL AND e.deleted_at IS NULL`;
export const levelOf = r => (r.pct != null ? r.grade : r.level) || '';

export async function history(db, type, orgId, user, { report = false } = {}) {
  const code = text(orgId && typeof orgId === 'object' ? orgId.id : orgId);
  if (!code) return type === 'opec' ? fail('ไม่พบรหัสโรงเรียน') : { success: true, data: [] };
  const org = await findOrg(db, type, code);
  if (!org) return { success: true, data: [] };
  if (!can(user, 'report.view', org) && !can(user, 'report.view_own', org)) return fail('ไม่มีสิทธิ์ดูผลนิเทศของสถานศึกษานี้', 'FORBIDDEN');
  const { results } = await db.prepare(ROW_SQL + ' ORDER BY e.created_at DESC, e.id DESC').bind(org.id).all();
  return { success: true, data: results.map(r => {
    const details = parse(r.details), base = { row: r.id, timestamp: toBkk(r.created_at) };
    if (type === 'opec') return { ...base, evalDate: details.visitDate || '', supervisor: r.supervisor, canEdit: canEdit(user, r.supervisor, details, org), details, version: r.version };
    const p = parse(r.part_scores, []);
    const item = { ...base, type: TYPE_LABEL[type], id: org.reg.id, name: r.org_name, formType: r.form_type, score1: p[0] ?? '', score2: p[1] ?? '', score3: p[2] ?? '', score4: p[3] ?? '',
      totalScore: r.score ?? '', pct: r.pct ?? '', level: levelOf(r), details, supervisor: r.supervisor };
    if (report) { delete details._meta; return { ...item, id: code }; }   // ไม่ส่งบัญชีผู้บันทึกเข้ารายงาน/AI
    return { ...item, canEdit: canEdit(user, r.supervisor, details, org), lastEdit: toBkk(r.last_edit_at), lastEditor: r.last_editor, version: r.version };
  }) };
}

// row จากหน้าเว็บ = เลขประจำรายการ (ไม่เลื่อน) ถ้าไม่ตรงให้หาจากเวลาบันทึก เช่น หน้าที่เปิดค้างไว้ก่อนย้ายระบบ
async function findRecord(db, org, row, timestamp) {
  if (!org || timestamp == null) return null;
  const at = fromBkk(timestamp);
  if (!at) return null;
  const { results } = await db.prepare(ROW_SQL + ' AND e.created_at = ?').bind(org.id, at).all();
  return results.find(r => r.id === Number(row)) || (results.length === 1 ? results[0] : null);
}

// ---------- บันทึกและแก้ไข ----------
function visitDateError(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text(value))) return 'กรุณาระบุวันที่นิเทศ';
  if (Number(value.slice(0, 4)) > 2500) return 'ปีของวันที่นิเทศต้องเป็น ค.ศ.';
  if (!isoDate(value) || value < '2020') return 'วันที่นิเทศไม่ถูกต้อง';
  return value > todayBkk() ? 'วันที่นิเทศต้องไม่เป็นวันในอนาคต' : '';
}

const pick = (e, keys) => Object.fromEntries(Object.entries(keys).map(([k, empty]) => [k, e[k] || empty]));
// อ่าน payload ของแต่ละระบบให้อยู่รูปเดียวกัน คืน { error } หรือข้อมูลพร้อมบันทึก
const READ = {
  opec(p) {
    const id = text(p.id), name = text(p.name);
    if (!id || !name) return { error: 'กรุณาเลือกสถานศึกษา' };
    const { _meta, ...details } = obj(p.details), ratings = obj(details.ratings);
    const items = Object.keys(ratings).filter(n => text(ratings[n]) !== '');
    if (!items.length) return { error: 'กรุณาให้คะแนนอย่างน้อย 1 ข้อ' };
    if (items.some(n => !/^\d+$/.test(n) || Number(n) < 1 || Number(n) > 30 || !['0', '1', '2', 'N/A'].includes(String(ratings[n])))) return { error: 'คะแนนรายข้อไม่ถูกต้อง (ใช้ได้เฉพาะ 2, 1, 0 หรือ N/A)' };
    const error = visitDateError(details.visitDate);
    return error ? { error } : { id, details, formType: 'นิเทศทั่วไประดับพื้นที่', parts: [], level: '', entity: { name }, base: undefined };
  },
  pondok(p) {
    const t = obj(p.pondokData), e = obj(p.evalData);
    if (/^(ไม่)?จดทะเบียน$/.test(text(t.name))) return { error: 'ข้อมูลสถาบันในหน้านี้เป็นชุดเก่า กรุณารีเฟรชหน้าแล้วเลือกสถาบันใหม่' };
    return { ...scores(e), id: text(t.id), entity: t, base: p.pondokBase && obj(p.pondokBase),
      details: pick(e, { formNo: '', round: '', answers: {}, notes: {}, summary: {}, actionPlan: [], strengths: '', improve: '', support: '', agreements: '', comment: '' }) };
  },
  tadika(p) {
    const t = obj(p.tadikaData), e = obj(p.evalData);
    if (text((p.editRow && p.editType) || t.type || TYPE_LABEL.tadika) !== TYPE_LABEL.tadika) return { error: 'ประเภทศูนย์ไม่ถูกต้อง' };
    return { ...scores(e), id: text(t.id), entity: t, base: p.tadikaBase && obj(p.tadikaBase),
      details: pick(e, { answers: {}, notes: {}, generalRecord: {}, form1: {}, form2: {}, form3: {}, form4: {}, form5: {}, actionPlan: [], comment: '', strengths: '', improve: '' }) };
  }
};
// คะแนนจากหน้าเว็บใช้ตรวจรูปแบบเท่านั้น คะแนนจริงคิดในฐานข้อมูล
function scores(e) {
  if (!text(e.formType)) return { error: 'ไม่พบแบบหรือครั้งที่นิเทศ กรุณาเลือกก่อนบันทึก' };
  const parts = ['score1', 'score2', 'score3', 'score4'].map(k => numberIn(e[k], 1000));
  if ([...parts, numberIn(e.totalScore, 1000), numberIn(e.pct, 100)].some(Number.isNaN)) return { error: 'คะแนนหรือร้อยละไม่ถูกต้อง (ร้อยละต้องอยู่ระหว่าง 0-100)' };
  return { formType: text(e.formType), parts, level: UNSCORED.includes(e.level) ? e.level : '' };
}
const NO_ORG = { opec: 'ไม่พบรหัสโรงเรียนในทะเบียน กรุณาเลือกโรงเรียนใหม่', pondok: 'ไม่พบรหัสสถาบันในทะเบียน กรุณาเลือกสถาบันใหม่', tadika: 'ไม่พบรหัสศูนย์ในทะเบียน กรุณาเลือกศูนย์ใหม่' };
const supervisorName = (type, user) => (type === 'opec' ? `${user.fname || user.username} (${user.username})` : user.fname || user.username);

export async function save(db, type, payload, user, isEdit) {
  const p = obj(payload), input = READ[type](p);
  if (input.error) return fail(input.error);
  const { _meta, ...content } = input.details, hash = sha256(JSON.stringify([input.formType, content]));
  const mapped = MAP[type](input.details, input.formType);
  const given = /^[A-Za-z0-9-]{8,64}$/.test(text(p.requestId)) ? text(p.requestId) : '';
  const requestId = `${user.id}:${given || newId()}`;

  // มีคนเขียนพร้อมกันหรือส่งคำขอเดิมซ้อนกัน: อ่านใหม่แล้วลองอีกครั้ง
  for (let attempt = 1; ; attempt++) {
    try { return await attemptSave(); } catch (e) {
      const seen = p.editVersion !== undefined && /VERSION_CONFLICT/.test(e.message);
      if (seen || attempt >= 6 || !/VERSION_CONFLICT|UNIQUE.*(request_id|people|visits)/.test(e.message)) {
        if (/VERSION_CONFLICT/.test(e.message)) return fail('มีผู้อื่นแก้ไขรายการนี้ไปก่อนแล้ว กรุณาโหลดประวัติใหม่', seen ? 'VERSION_CONFLICT' : 'BUSY');
        if (/EMPTY_EVALUATION/.test(e.message)) return fail('ยังไม่ได้กรอกผลการนิเทศ กรุณากรอกอย่างน้อย 1 ข้อก่อนบันทึก', 'EMPTY_EVALUATION');
        throw e;
      }
    }
  }

  async function attemptSave() {
    const org = await findOrg(db, type, input.id);
    if (!org) return isEdit ? GONE : fail(NO_ORG[type]);
    if (!can(user, 'evaluation.create', org)) return NO_SCOPE;
    let current = null;
    if (isEdit) {
      current = await findRecord(db, org, p.editRow, p.editTimestamp);
      if (!current) return GONE;
    } else {
      const { results } = await db.prepare(ROW_SQL + ' AND e.created_by = ? AND (e.request_id = ? OR (l.content_hash = ? AND e.version = 1 AND e.created_at >= ?)) ORDER BY e.request_id = ? DESC, e.id DESC LIMIT 1')
        .bind(org.id, user.id, requestId, hash, new Date(Date.now() - SAME_CONTENT_MS).toISOString().slice(0, 19) + 'Z', requestId).all();
      if (results[0]?.content_hash === hash) return DUPLICATE;
      current = results[0] || null;   // คำขอเดิมแต่ผู้ใช้แก้คำตอบก่อนส่งซ้ำ = แก้รายการที่บันทึกไปแล้ว
    }
    const old = current ? parse(current.details) : {};
    if (current && !canEdit(user, current.supervisor, old, org)) return NOT_OWNER;
    const form = await loadForm(db, mapped.form, current?.form_code === mapped.form ? current.form_version_id : undefined);
    if (!form) return fail('ไม่พบแบบนิเทศนี้ในระบบ กรุณารีเฟรชหน้า');

    const now = nowIso(), supervisor = supervisorName(type, user);
    const meta = current ? { ...old._meta, editedBy: user.username, editedAt: toBkk(now) } : { owner: user.username, requestId: given };
    const details = JSON.stringify({ ...content, _meta: meta });
    if (details.length > MAX_DETAILS) return fail('ข้อความที่กรอกยาวเกินที่ระบบเก็บได้ในหนึ่งรายการ กรุณาย่อข้อความ');
    const register = type === 'opec' ? {} : registerChanges(type, org.reg, input.entity, input.base);
    if (register.error) return fail(register.error);
    if (register.changed && !can(user, 'org.edit', org)) return fail('ไม่มีสิทธิ์แก้ข้อมูลสถานศึกษานี้', 'FORBIDDEN');

    const { good, bad } = splitAnswers(form, mapped.answers);
    if (current && p.editVersion !== undefined) current.version = Number(p.editVersion) || 0;
    await db.batch([
      ...evaluationStatements(db, { type, org, form, answers: good, bad, date: mapped.date, roundText: mapped.roundText, context: mapped.context, formType: input.formType, parts: input.parts, level: input.level,
        details, orgName: text(input.entity.name) || text(org.reg.name), supervisor, editor: supervisor, editAt: now, hash, createdAt: current?.created_at || now, personId: user.person_id, userId: user.id, source: 'app', requestId }, current),
      ...(register.changed ? [auditOrg(db, org, user, 'edit'), ...saveOrg(db, type, { ...org.reg, ...register.changed }, org)] : [])
    ]);
    const note = register.changed ? MESSAGES[type].note : '', at = toBkk(now);
    if (type === 'opec') return { success: true, message: (current ? 'แก้ไข' : 'บันทึก') + 'แบบนิเทศทั่วไประดับพื้นที่เรียบร้อยแล้ว' };
    return { success: true, message: current ? `แก้ไขผลการนิเทศเรียบร้อยแล้ว${note}<br>แก้ไขครั้งล่าสุด: ${at} โดย ${supervisor}` : `บันทึกผลการนิเทศเรียบร้อยแล้ว${note}`, lastEdit: at, lastEditor: supervisor };
  }
}

export async function remove(db, type, payload, user) {
  const p = obj(payload);
  if (type === 'tadika' && text(p.type) !== TYPE_LABEL.tadika) return fail('ข้อมูลรายการที่ต้องการลบไม่ถูกต้อง');
  const org = await findOrg(db, type, type === 'tadika' ? p.centerId : p.id), row = await findRecord(db, org, p.row, p.timestamp);
  if (!row) return GONE;
  if (!canEdit(user, row.supervisor, parse(row.details), org)) return NOT_OWNER;
  await db.batch(deleteStatements(db, row, user.id, type));
  return { success: true, message: { opec: 'ลบแบบนิเทศทั่วไประดับพื้นที่เรียบร้อยแล้ว', tadika: 'ลบประวัติการนิเทศเรียบร้อยแล้ว', pondok: `🗑 ลบบันทึกนิเทศ "${row.org_name}" เรียบร้อย` }[type] };
}
export { loadForm, splitAnswers };
