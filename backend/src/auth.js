// บัญชีผู้ใช้ สิทธิ์ และ session: คำตอบเหมือน apps-script/auth.js ทุกข้อความ เพื่อให้หน้าเว็บเดิมใช้ต่อได้
import { createHash, timingSafeEqual } from 'node:crypto';
import { fail, newId, nowIso, parse, sha256, text } from './util.js';

export const ROLE_ADMIN = 'ผู้ดูแลระบบ', ROLE_USER = 'ผู้ใช้';
const STATUS = { active: 'ใช้งาน', pending: 'รออนุมัติ', disabled: 'ระงับ' };
const SESSION_SECONDS = 21600, LOGIN_MAX_FAILS = 10, LOCK_SECONDS = 300, IP_MAX_FAILS = 100, IP_MAX_REGISTER = 30;
const ITERATIONS = 1000, HASH_RE = /^s2\$(\d{1,6})\$([A-Za-z0-9-]+)\$([A-Za-z0-9+/=]+)$/, TOKEN_RE = /^[a-f0-9-]{72}$/i;
export const isHash = v => HASH_RE.test(v);
const seconds = () => Math.floor(Date.now() / 1000);

// วิธีเดียวกับชีต USERS (s2$รอบ$salt$hash) ผู้ใช้จึงใช้รหัสผ่านเดิมได้ทันที
function derive(password, salt, iterations) {
  const secret = Buffer.from(password, 'utf8');
  let digest = createHash('sha256').update(salt + ':' + password).digest();
  for (let i = 1; i < iterations; i++) digest = createHash('sha256').update(digest).update(secret).digest();
  return digest;
}
export function hashPassword(password) {
  const salt = newId();
  return `s2$${ITERATIONS}$${salt}$${derive(password, salt, ITERATIONS).toString('base64')}`;
}
function verifyPassword(password, stored) {
  const m = stored.match(HASH_RE);
  if (!m) return false;
  const a = derive(password, m[2], Number(m[1])), b = Buffer.from(m[3], 'base64');
  return a.length === b.length && timingSafeEqual(a, b);
}

const USER_SQL = `SELECT u.id, u.person_id, u.username, u.password_hash, u.status, p.full_name AS fname, coalesce(p.phone, '') AS tel,
  (SELECT json_group_array(json_object('role', r.role_code, 'scope', r.scope_type, 'value', r.scope_value,
     'can', json((SELECT json_group_array(permission) FROM role_permissions x WHERE x.role_code = r.role_code)))) FROM user_roles r WHERE r.user_id = u.id) AS roles
  FROM users u JOIN people p ON p.id = u.person_id`;
function shape(row) {
  const roles = parse(row.roles, []);
  return { ...row, roles, role: roles.some(r => r.role === 'admin') ? ROLE_ADMIN : ROLE_USER };
}

// org: { id, type_code, area_id, district_id } ไม่ส่ง = ต้องมีสิทธิ์นี้อย่างน้อยหนึ่งขอบเขต
export function can(user, permission, org) {
  return user.roles.some(r => r.can.includes(permission) && (!org || r.scope === 'all' ||
    (r.scope === 'org_type' && r.value === org.type_code) || (r.scope === 'organization' && Number(r.value) === org.id) ||
    (r.scope === 'area' && [org.area_id, org.district_id].includes(Number(r.value)))));
}

export async function sessionUser(db, token) {
  token = text(token);
  if (!TOKEN_RE.test(token)) return null;
  const key = sha256(token), now = seconds();
  const row = await db.prepare(USER_SQL.replace(' FROM users u', ', s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id') + ' WHERE s.token_hash = ? AND s.expires_at > ?').bind(key, now).first();
  if (!row || row.status !== 'active') return null;
  // ต่ออายุ session อย่างมากชั่วโมงละครั้ง ประหยัดโควตาเขียน
  if (row.expires_at < now + SESSION_SECONDS - 3600) await db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(now + SESSION_SECONDS, key).run();
  return shape(row);
}

export async function logout(db, token) {
  if (TOKEN_RE.test(text(token))) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(sha256(text(token))).run();
  return { success: true };
}

const bump = (db, key) => db.prepare(`INSERT INTO login_attempts(key, failures, reset_at) VALUES (?1, 1, ?2)
  ON CONFLICT(key) DO UPDATE SET failures = CASE WHEN reset_at <= ?3 THEN 1 ELSE failures + 1 END, reset_at = ?2`).bind(key, seconds() + LOCK_SECONDS, seconds());
const attempts = async (db, keys) => {
  const rows = (await db.prepare('SELECT key, failures FROM login_attempts WHERE key IN (?, ?) AND reset_at > ?').bind(...keys, seconds()).all()).results;
  return keys.map(k => rows.find(r => r.key === k)?.failures || 0);
};

export async function login(db, data, ip) {
  const username = text(data?.username), password = text(data?.password);
  const failed = fail('Username หรือ Password ไม่ถูกต้อง');
  if (!username || !password || username.length > 200 || password.length > 200) return failed;
  const keys = ['u:' + sha256(username.toLowerCase()), 'i:' + sha256(ip)];
  const [byUser, byIp] = await attempts(db, keys);
  if (byUser >= LOGIN_MAX_FAILS || byIp >= IP_MAX_FAILS) return fail('ใส่รหัสผ่านผิดหลายครั้ง กรุณารอ 5 นาทีแล้วลองใหม่', 'LOGIN_LOCKED');

  const row = await db.prepare(USER_SQL + ' WHERE u.username = ?').bind(username).first();
  if (!row || row.username !== username || !verifyPassword(password, row.password_hash)) {
    await db.batch(keys.map(k => bump(db, k)));
    return failed;
  }
  if (row.status === 'pending') return fail('บัญชีของคุณยังรอการอนุมัติจากผู้ดูแลระบบ กรุณารอการอนุมัติก่อนเข้าใช้งาน');
  if (row.status !== 'active') return fail('บัญชีของคุณถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ');

  const token = newId() + newId(), user = shape(row);
  await db.batch([
    db.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(sha256(token), user.id, seconds() + SESSION_SECONDS),
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(nowIso(), user.id),
    db.prepare('DELETE FROM login_attempts WHERE key = ? OR reset_at <= ?').bind(keys[0], seconds()),
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(seconds())
  ]);
  return { success: true, userData: { username, fname: user.fname, tel: user.tel, role: user.role, status: STATUS.active, sessionToken: token, addPondokToken: token } };
}

export async function register(db, data, ip) {
  const username = text(data?.username), password = text(data?.password), fname = text(data?.fname), tel = text(data?.tel);
  if (!username || !password || !fname) return fail('กรอกข้อมูลไม่ครบถ้วน (ต้องมี Username, Password และชื่อ-นามสกุล)');
  if (username.length > 50 || fname.length > 150 || tel.length > 40 || password.length > 200) return fail('ข้อมูลยาวเกินกำหนด');
  if (password.length < 8) return fail('รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร');
  if (/^s2\$/.test(password)) return fail('รูปแบบรหัสผ่านนี้ใช้ไม่ได้ กรุณาตั้งใหม่');
  const key = 'r:' + sha256(ip);
  if ((await attempts(db, [key, '']))[0] >= IP_MAX_REGISTER) return fail('มีผู้สมัครจากเครือข่ายนี้จำนวนมาก กรุณารอ 5 นาทีแล้วลองใหม่', 'BUSY');
  try {
    await db.batch([bump(db, key), ...userStatements(db, { username, password_hash: hashPassword(password), fname, tel, status: 'pending', role: 'supervisor' })]);
  } catch (e) {
    if (/UNIQUE.*users\.username/.test(e.message)) return fail('Username นี้ถูกใช้งานแล้ว กรุณาใช้ชื่ออื่น');
    throw e;
  }
  return { success: true, message: 'สมัครสมาชิกเรียบร้อย! บัญชีของคุณรอการอนุมัติจากผู้ดูแลระบบ' };
}

// เพิ่มบัญชีใหม่ (ใช้ทั้งหน้าสมัครและการนำเข้าจากชีต)
export function userStatements(db, u) {
  return [
    db.prepare('INSERT INTO people(full_name, phone) VALUES (?, ?)').bind(u.fname || u.username, u.tel || null),
    db.prepare('INSERT INTO users(person_id, username, password_hash, status) VALUES ((SELECT max(id) FROM people), ?, ?, ?)').bind(u.username, u.password_hash, u.status),
    db.prepare("INSERT INTO user_roles(user_id, role_code) SELECT id, ? FROM users WHERE username = ?").bind(u.role, u.username),
    bumpRevision(db, 'users')
  ];
}
export const bumpRevision = (db, scope) => db.prepare('INSERT INTO revisions(scope, n) VALUES (?, 1) ON CONFLICT(scope) DO UPDATE SET n = n + 1').bind(scope);

export async function listUsers(db) {
  const { results } = await db.prepare(USER_SQL + ' ORDER BY u.id').all();
  return { success: true, data: results.map(shape).map(u => ({ row: u.id, username: u.username, fname: u.fname, tel: u.tel, status: STATUS[u.status], role: u.role })) };
}

export async function setUserStatus(db, data, admin) {
  const target = text(data?.username), label = text(data?.status);
  const status = { [STATUS.active]: 'active', [STATUS.disabled]: 'disabled' }[label];
  if (!status) return fail('สถานะไม่ถูกต้อง');
  const user = await db.prepare('SELECT id, username, status FROM users WHERE username = ?').bind(target).first();
  if (!user || user.username !== target) return fail('ไม่พบบัญชีผู้ใช้นี้');
  await db.batch([
    db.prepare('UPDATE users SET status = ? WHERE id = ?').bind(status, user.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND ? <> 'active'").bind(user.id, status),
    db.prepare("INSERT INTO audit_log(actor_id, action, entity, entity_id, before, after) VALUES (?, 'status', 'user', ?, json_object('status', ?), json_object('status', ?))").bind(admin.id, user.id, user.status, status)
  ]);
  return { success: true, message: (status === 'active' ? '✅ เปิดใช้งาน' : '⛔ ระงับ') + 'บัญชี "' + target + '" เรียบร้อย' };
}

// ผู้บันทึก = _meta.owner ข้อมูลเดิมที่ไม่มีให้เทียบชื่อผู้นิเทศ (กติกาเดียวกับ auth.js เดิม)
export function ownsRecord(user, supervisor, details) {
  const owner = details?._meta?.owner;
  if (owner) return owner === user.username;
  const clean = v => text(v).replace(/\u0E38{2,}/g, '\u0E38');
  const name = clean(supervisor), username = clean(user.username);
  return !!name && ([user.fname, username, 'อำเภอ' + username].some(v => clean(v) === name) || name.endsWith(' (' + username + ')'));
}
export const canEdit = (user, supervisor, details, org) => can(user, 'evaluation.edit_any', org) || (can(user, 'evaluation.edit_own', org) && ownsRecord(user, supervisor, details));
