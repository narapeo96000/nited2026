// ทะเบียนสถานศึกษา: register = ค่าตามที่กรอกเดิม (หน้าเว็บเดิมใช้) ส่วนคอลัมน์อื่นคำนวณจาก register เสมอ
import { bumpRevision, can } from './auth.js';
import { academicYear, fail, numberIn, obj, parse, text, todayBkk } from './util.js';

export const TYPE_LABEL = { opec: 'โรงเรียนเอกชน', pondok: 'ปอเนาะ', tadika: 'ตาดีกา' };
export const MESSAGES = {
  opec: { missing: 'ไม่พบข้อมูลโรงเรียน', note: ' และปรับปรุงทะเบียนโรงเรียนแล้ว' },
  pondok: { missing: 'ไม่พบข้อมูลปอเนาะ', note: ' และปรับปรุงทะเบียนสถาบันแล้ว' },
  tadika: { missing: 'ไม่พบข้อมูลศูนย์', note: ' และปรับปรุงทะเบียนศูนย์แล้ว' }
};
// ช่องที่แก้ผ่านแบบนิเทศได้ และช่องที่เป็นจำนวน
const EDITABLE = {
  opec: ['name', 'address', 'dist', 'subdist', 'phone', 'form', 'admin', 'staff', 'students'],
  pondok: ['name', 'address', 'dist', 'subdist', 'phone', 'staff', 'students', 'foreign'],
  tadika: ['status', 'mosque', 'name', 'head', 'eduSec', 'eduRel', 'foundedDate', 'regNum', 'address', 'subdist', 'dist', 'phone', 'size',
    'tMale', 'tFemale', 'tTotal', 'sMale', 'sFemale', 'sTotal', 'lat', 'lng', 'rooms']
};
const NUMERIC = { opec: ['staff', 'students'], pondok: ['staff', 'students', 'foreign'], tadika: ['tMale', 'tFemale', 'tTotal', 'sMale', 'sFemale', 'sTotal', 'lat', 'lng'] };
const COUNTS = {
  opec: { staff_total: 'staff', student_total: 'students' },
  pondok: { staff_total: 'staff', student_total: 'students', student_foreign: 'foreign' },
  tadika: { staff_male: 'tMale', staff_female: 'tFemale', staff_total: 'tTotal', student_male: 'sMale', student_female: 'sFemale', student_total: 'sTotal' }
};
const ATTRS = ['mosque', 'eduSec', 'eduRel', 'foundedDate', 'regNum', 'size', 'rooms'];

export function normalizeForm(v) {
  const s = text(v);
  if (s.includes('อิสลามควบคู่สามัญ')) return 'แบบสอนสามัญควบคู่ศาสนาอิสลาม';
  if (s.includes('การศึกษาสงเคราะห์')) return 'การศึกษาสงเคราะห์';
  return s.includes('สามัญศึกษา') ? 'แบบสอนสามัญ' : s;
}

function phoneOf(value) {
  let d = text(value).replace(/\D/g, '');
  if ((d.length === 8 || d.length === 9) && d[0] !== '0') d = '0' + d;
  return /^0\d{8,9}$/.test(d) ? d : null;
}
function pointOf(reg) {
  const n = `${reg.lat ?? ''} ${reg.lng ?? ''} ${reg.coords ?? ''}`.match(/\d+(?:\.\d+)?/g) || [];
  let [a, b] = n.map(Number);
  if (a > b) [a, b] = [b, a];
  return a >= 5 && a <= 21 && b >= 97 && b <= 106 ? [a, b] : [null, null];
}
const DISTRICT = n => `(SELECT id FROM (SELECT id, 0 AS o FROM areas WHERE level = 'district' AND name = ?${n} UNION ALL SELECT area_id, 1 FROM area_aliases WHERE alias = ?${n}) ORDER BY o LIMIT 1)`;

// คำสั่งบันทึกทะเบียน 1 แห่ง org = null คือเพิ่มใหม่ ถ้ามีคนแก้ก่อน ฐานข้อมูลจะยกเลิกทั้งชุดด้วย VERSION_CONFLICT
export function saveOrg(db, type, reg, org, year = academicYear(todayBkk())) {
  const code = text(reg.id), district = text(reg.dist), sub = text(reg.subdist), [lat, lng] = pointOf(reg);
  const attrs = Object.fromEntries(ATTRS.filter(k => text(reg[k])).map(k => [k, reg[k]]));
  const status = !text(reg.status) || text(reg.status) === 'จดทะเบียน' ? 'active' : 'unregistered';
  const counts = {};
  for (const [metric, key] of Object.entries(COUNTS[type])) {
    const n = Number(text(reg[key]).replace(/,/g, ''));
    if (text(reg[key]) && Number.isInteger(n) && n >= 0) counts[metric] = n;
  }
  const values = [type, code, text(reg.name), type === 'opec' ? normalizeForm(reg.form) || null : null, district, sub, text(reg.address) || null,
    phoneOf(reg.phone), text(reg.admin ?? reg.head) || null, lat, lng, status, JSON.stringify(attrs), JSON.stringify(reg)];
  const area = `coalesce((SELECT id FROM areas WHERE level = 'subdistrict' AND parent_id = ${DISTRICT(5)} AND name = ?6), ${DISTRICT(5)})`;
  const out = [];
  if (district && sub) out.push(db.prepare(`INSERT OR IGNORE INTO areas(parent_id, level, name) SELECT d, 'subdistrict', ?2 FROM (SELECT ${DISTRICT(1)} AS d) WHERE d IS NOT NULL`).bind(district, sub));
  out.push(org
    ? db.prepare(`UPDATE organizations SET name = ?3, subtype = ?4, area_id = ${area}, address = ?7, phone = ?8, head_name = ?9, lat = ?10, lng = ?11, status = ?12, attrs = ?13, register = ?14,
        version = ?15 + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE type_code = ?1 AND official_code = ?2`).bind(...values, org.version)
    : db.prepare(`INSERT INTO organizations(type_code, official_code, name, subtype, area_id, address, phone, head_name, lat, lng, status, attrs, register)
        VALUES (?1, ?2, ?3, ?4, ${area}, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`).bind(...values));
  if (Object.keys(counts).length) out.push(db.prepare(`INSERT INTO org_counts(org_id, academic_year, metric, value) SELECT o.id, ?3, j.key, j.value FROM json_each(?4) j, organizations o
      WHERE o.type_code = ?1 AND o.official_code = ?2 ON CONFLICT DO UPDATE SET value = excluded.value WHERE value <> excluded.value`).bind(type, code, year, JSON.stringify(counts)));
  out.push(bumpRevision(db, type));
  return out;
}
export const auditOrg = (db, org, user, action) => db.prepare("INSERT INTO audit_log(actor_id, action, entity, entity_id, before) VALUES (?, ?, 'organization', ?, ?)").bind(user?.id ?? null, action, org.id, JSON.stringify(org.reg));

export async function findOrg(db, type, code) {
  const row = await db.prepare(`SELECT o.id, o.type_code, o.official_code, o.version, o.register, o.area_id, CASE a.level WHEN 'subdistrict' THEN a.parent_id ELSE a.id END AS district_id
    FROM organizations o LEFT JOIN areas a ON a.id = o.area_id WHERE o.type_code = ? AND o.official_code = ? AND o.deleted_at IS NULL`).bind(type, text(code)).first();
  return row && { ...row, reg: parse(row.register) };
}

// แก้เฉพาะช่องที่ผู้ใช้เปลี่ยนจริง (เทียบกับ base ที่หน้าเว็บโหลดไว้) จึงไม่ทับงานคนอื่น
export function registerChanges(type, reg, next, base) {
  const changed = {};
  for (const key of EDITABLE[type]) {
    if (next[key] === undefined) continue;
    const value = text(next[key]);
    if (value === text(reg[key])) continue;
    if (base ? base[key] === undefined || value === text(base[key]) : value === '') continue;
    if (key === 'name' && !value) return { error: 'ชื่อสถานศึกษาต้องไม่ว่าง' };
    if (value.length > 500) return { error: 'ข้อมูลสถานศึกษายาวเกินกำหนด' };
    if (NUMERIC[type].includes(key)) {
      const n = numberIn(value, 1000000);
      if (Number.isNaN(n)) return { error: 'จำนวนคนต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป' };
      changed[key] = n;
    } else changed[key] = value;
  }
  return { changed: Object.keys(changed).length ? changed : null };
}

const s = v => String(v ?? '');
const v = x => x ?? '';
export const PUBLIC_SHAPE = {
  opec: r => ({ id: text(r.id), name: s(r.name), address: s(r.address), dist: s(r.dist), subdist: s(r.subdist), phone: s(r.phone), form: normalizeForm(r.form), admin: s(r.admin), staff: s(r.staff || ''), students: s(r.students || ''), coords: s(r.coords) }),
  pondok: r => ({ type: TYPE_LABEL.pondok, id: r.id, name: v(r.name), address: v(r.address), dist: v(r.dist), subdist: v(r.subdist), phone: v(r.phone), staff: v(r.staff), students: v(r.students), foreign: v(r.foreign), coords: s(r.coords) }),
  // ไม่ส่งชื่อประธาน วุฒิ และเบอร์โทรในรายการสาธารณะ
  tadika: r => ({ id: r.id, type: TYPE_LABEL.tadika, status: v(r.status), name: v(r.name), mosque: v(r.mosque), foundedDate: v(r.foundedDate), regNum: v(r.regNum), size: v(r.size),
    teachers: { male: v(r.tMale), female: v(r.tFemale), total: v(r.tTotal) }, students: { male: v(r.sMale), female: v(r.sFemale), total: v(r.sTotal) }, foreignStudents: '',
    address: v(r.address), subdist: v(r.subdist), dist: v(r.dist), lat: v(r.lat), lng: v(r.lng) })
};
const DETAIL_SHAPE = {
  opec: (r, row) => ({ row, id: r.id, name: v(r.name), address: v(r.address), dist: v(r.dist), subdist: v(r.subdist), phone: v(r.phone), form: normalizeForm(r.form), admin: v(r.admin), staff: v(r.staff), students: v(r.students), coords: s(r.coords) }),
  pondok: (r, row) => ({ row, ...PUBLIC_SHAPE.pondok(r) }),
  tadika: (r, row) => ({ row, type: TYPE_LABEL.tadika, id: r.id, ...Object.fromEntries(EDITABLE.tadika.map(k => [k, v(r[k])])), foreignStudents: '' })
};

export async function registers(db, type) {
  const { results } = await db.prepare('SELECT id, register FROM organizations WHERE type_code = ? AND deleted_at IS NULL ORDER BY id').bind(type).all();
  return results.map(o => ({ id: o.id, reg: parse(o.register) }));
}

export async function getOrg(db, type, payload, user) {
  const org = await findOrg(db, type, payload && typeof payload === 'object' ? payload.id : payload);
  if (!org) return fail(MESSAGES[type].missing);
  if (!can(user, 'report.view', org) && !can(user, 'report.view_own', org)) return fail('ไม่มีสิทธิ์ดูข้อมูลสถานศึกษานี้', 'FORBIDDEN');
  return { success: true, data: DETAIL_SHAPE[type](org.reg, org.id) };
}

export async function savePin(db, type, payload, user) {
  const p = obj(payload), id = text(p.id);
  const M = { opec: ['ไม่พบรหัสโรงเรียน', 'ไม่พบรหัสโรงเรียนในข้อมูล'], pondok: ['ไม่พบรหัสปอเนาะ', 'ไม่พบรหัสปอเนาะในข้อมูล'], tadika: ['ไม่พบรหัสศูนย์ (ID)', 'ไม่พบข้อมูลศูนย์นี้ในชีต ADDRESS'] }[type];
  if (!id) return fail(M[0]);
  let patch;
  if (type === 'tadika') {
    const lat = text(p.lat), lng = text(p.lng);
    if (!lat || !lng || isNaN(Number(lat)) || isNaN(Number(lng))) return fail('พิกัดไม่ถูกต้อง (ต้องเป็นตัวเลขละติจูด/ลองจิจูด)');
    patch = { lat: Number(lat), lng: Number(lng) };
  } else {
    patch = { coords: text(p.coords) };
    if (!patch.coords || patch.coords.length > 80) return fail('ไม่พบพิกัดแผนที่');
  }
  const org = await findOrg(db, type, id);
  if (!org) return fail(M[1]);
  if (!can(user, 'org.edit', org)) return fail('ไม่มีสิทธิ์แก้ข้อมูลสถานศึกษานี้', 'FORBIDDEN');
  await db.batch([auditOrg(db, org, user, 'pin'), ...saveOrg(db, type, { ...org.reg, ...patch }, org)]);
  return type === 'tadika' ? { success: true, message: 'บันทึกพิกัดเรียบร้อย', row: org.id } : { success: true, message: 'บันทึกพิกัดแผนที่เรียบร้อย' };
}

const CODE_RE = /^[A-Za-z0-9-]+$/, CODE_ERROR = 'รหัสใช้ได้เฉพาะตัวอักษรอังกฤษ ตัวเลข และขีด (-)';
const squash = x => text(x).toLowerCase().replace(/\s+/g, '');
async function insertOrg(db, type, reg, user) {
  try {
    await db.batch([...saveOrg(db, type, reg, null), db.prepare("INSERT INTO audit_log(actor_id, action, entity, entity_id) SELECT ?, 'create', 'organization', id FROM organizations WHERE type_code = ? AND official_code = ?").bind(user.id, type, text(reg.id))]);
    return true;
  } catch (e) {
    if (/UNIQUE.*organizations/.test(e.message)) return false;
    throw e;
  }
}

function checkPondok(input) {
  const p = obj(input), data = {}, errors = {}, limits = { id: 50, name: 200, address: 500, dist: 100, subdist: 100, phone: 40, coords: 80 };
  for (const [key, max] of Object.entries(limits)) {
    data[key] = text(p[key]);
    if (data[key].length > max || /[\x00-\x1f\x7f]/.test(data[key])) errors[key] = 'กรอกข้อความไม่เกิน ' + max + ' ตัวอักษร และไม่ขึ้นบรรทัดใหม่';
  }
  if (!data.id) errors.id = 'กรุณากรอกรหัสสถาบัน';
  else if (!CODE_RE.test(data.id)) errors.id = CODE_ERROR;
  if (!data.name) errors.name = 'กรุณากรอกชื่อสถาบันปอเนาะ';
  for (const key of ['staff', 'students', 'foreign']) {
    const value = text(p[key]);
    data[key] = value === '' ? '' : Number(value);
    if (value && (!/^\d+$/.test(value) || data[key] > 1000000)) errors[key] = 'กรอกจำนวนเต็มตั้งแต่ 0 ขึ้นไป หรือเว้นว่างหากยังไม่ทราบ';
  }
  if (!errors.foreign && !errors.students && data.foreign !== '' && data.students !== '' && data.foreign > data.students) errors.foreign = 'จำนวนผู้เรียนต่างชาติต้องไม่เกินจำนวนผู้เรียนทั้งหมด';
  if (data.coords) {
    const m = data.coords.match(/^([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)$/);
    if (!m || Math.abs(Number(m[1])) > 90 || Math.abs(Number(m[2])) > 180) errors.coords = 'ใช้รูปแบบ ละติจูด, ลองจิจูด เช่น 6.426, 101.825 (ละติจูด -90 ถึง 90 / ลองจิจูด -180 ถึง 180)';
    else data.coords = Number(m[1]) + ', ' + Number(m[2]);
  }
  return { data, errors };
}
export async function addPondok(db, payload, user) {
  const { data, errors } = checkPondok(payload?.institution);
  if (Object.keys(errors).length) return { success: false, code: 'VALIDATION', errors, message: 'กรุณาตรวจสอบช่องที่ระบุ' };
  const duplicate = { success: false, code: 'DUPLICATE_ID', errors: { id: 'รหัสนี้มีอยู่แล้ว กรุณากลับไปค้นหาด้วยรหัสนี้ หรือแก้ไขรหัสให้ถูกต้อง' }, message: 'ไม่สามารถเพิ่มรหัสสถาบันซ้ำได้' };
  if ((await registers(db, 'pondok')).some(o => squash(o.reg.id) === squash(data.id)) || !await insertOrg(db, 'pondok', data, user)) return duplicate;
  return { success: true, message: 'เพิ่มสถาบันปอเนาะเรียบร้อยแล้ว', data: DETAIL_SHAPE.pondok(data, (await findOrg(db, 'pondok', data.id)).id) };
}
export async function addTadika(db, payload, user) {
  const d = obj(payload?.data), reg = { id: text(d.id) };
  if (!reg.id || !text(d.name) || !text(d.status)) return fail('กรุณากรอกรหัสตาดีกา สถานะ และชื่อศูนย์ให้ครบถ้วน');
  if (reg.id.length > 100 || text(d.name).length > 200) return fail('รหัสหรือชื่อศูนย์ยาวเกินกำหนด');
  if (!CODE_RE.test(reg.id)) return fail(CODE_ERROR);
  for (const key of EDITABLE.tadika) {
    reg[key] = NUMERIC.tadika.includes(key) ? numberIn(d[key], 1000000) : text(d[key]);
    if (Number.isNaN(reg[key])) return fail('จำนวนคนหรือพิกัดต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
    if (String(reg[key]).length > 500) return fail('ข้อมูลสถานศึกษายาวเกินกำหนด');
  }
  const sameCode = fail('รหัสตาดีกานี้มีอยู่ในระบบแล้ว กรุณาตรวจสอบหรือค้นหาใหม่'), all = await registers(db, 'tadika');
  if (all.some(o => squash(o.reg.id) === squash(reg.id))) return sameCode;
  if (all.some(o => squash(o.reg.name) === squash(reg.name))) return fail('ชื่อศูนย์ตาดีกานี้มีอยู่ในระบบแล้ว กรุณาค้นหาและเลือกศูนย์เดิม');
  if (!await insertOrg(db, 'tadika', reg, user)) return sameCode;
  return { success: true, message: 'เพิ่มข้อมูลศูนย์ตาดีกาเรียบร้อยแล้ว', row: (await findOrg(db, 'tadika', reg.id)).id, id: reg.id };
}
