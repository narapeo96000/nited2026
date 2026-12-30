// API กลางระบบนิเทศ: POST /opec /pondok /tadika รับ { action, payload, token } แบบเดียวกับ Apps Script เดิม
import { flush } from './backup.js';
import { can, listUsers, login, logout, register, sessionUser, setUserStatus } from './auth.js';
import { history, remove, save } from './evaluations.js';
import { addPondok, addTadika, getOrg, PUBLIC_SHAPE, registers, savePin } from './orgs.js';
import { chat, files, MAX_UPLOAD, pondokReport, splitUpload, tadikaReport } from './relay.js';
import { cached, stats } from './stats.js';
import { master, sync } from './sync.js';
import { fail, parse, sha256, text } from './util.js';

const MAX_BODY = 1_000_000;
const list = type => ({ db }) => cached(db, 'list:' + type, [type], async () => ({ success: true, data: (await registers(db, type)).map(o => PUBLIC_SHAPE[type](o.reg)) }));
const stat = (type, isPublic) => ({ db }) => cached(db, `stats:${type}:${!!isPublic}`, [type, 'users'], () => stats(db, type, isPublic));
const closed = () => fail('แบบนี้ปิดใช้แล้ว กรุณาใช้แบบนิเทศระดับพื้นที่', 'CLOSED');

// access: 'public' หรือชื่อสิทธิ์ที่ต้องมี, write: ต้องสลับ master เป็น d1 ก่อน (ค่า 'users' = บัญชีผู้ใช้)
const shared = {
  login: { access: 'public', run: ({ db, payload, ip }) => login(db, payload, ip) },
  register: { access: 'public', write: 'users', run: ({ db, payload, ip }) => register(db, payload, ip) },
  getUsers: { access: 'user.manage', run: ({ db }) => listUsers(db) },
  setUserStatus: { access: 'user.manage', write: 'users', run: ({ db, payload, user }) => setUserStatus(db, payload, user) }
};
const read = type => ({ db, payload, user }) => history(db, type, payload, user);
const evals = type => ({
  read: { access: 'any', run: read(type) },
  data: { access: 'any', run: ({ db, payload, user }) => getOrg(db, type, payload, user) },
  save: { access: 'evaluation.create', write: type, run: ({ db, payload, user }) => save(db, type, payload, user, type !== 'opec' && !!payload?.editRow) },
  update: { access: 'evaluation.create', write: type, run: ({ db, payload, user }) => save(db, type, payload, user, true) },
  remove: { access: 'evaluation.create', write: type, run: ({ db, payload, user }) => remove(db, type, payload, user) },
  pin: { access: 'org.edit', write: type, run: ({ db, payload, user }) => savePin(db, type, payload, user) }
});
const opec = evals('opec'), pondok = evals('pondok'), tadika = evals('tadika'), off = { access: 'any', run: closed }, VIEW = ['report.view', 'report.view_own'];
const ROUTES = {
  opec: { ...shared,
    getPing: { access: 'public', run: () => ({ success: true, message: 'pong ' + new Date().toISOString() }) },
    getSchoolListPublic: { access: 'public', run: list('opec') }, getStatsPublic: { access: 'public', run: stat('opec', true) },
    getSchoolList: { access: 'any', run: list('opec') }, getStatsSchool: { access: 'any', run: stat('opec') }, getSchoolData: opec.data,
    getAreaEvaluations: opec.read, saveAreaEvaluation: opec.save, updateAreaEvaluation: opec.update, deleteAreaEvaluation: opec.remove, saveSchoolPin: opec.pin,
    // แบบเต็มรูปแบบของระบบเอกชนปิดใช้ในหน้าเว็บแล้ว
    getSchoolEvaluations: { access: 'any', run: () => ({ success: true, data: [] }) }, saveSchoolEvaluation: off, deleteSchoolEvaluation: off,
    getUploads: { access: 'any', run: files('list', VIEW) }, getUploadFile: { access: 'any', run: files('get', VIEW) },
    uploadFile: { access: 'evaluation.create', write: 'opec', run: files('upload', ['evaluation.create']) }, deleteUpload: { access: 'evaluation.create', write: 'opec', run: files('delete', ['evaluation.create']) },
    chat: { access: 'any', run: chat('opec') } },
  pondok: { ...shared,
    getPondokList: { access: 'public', get: true, run: list('pondok') }, getStatsPondok: { access: 'public', get: true, run: stat('pondok') },
    getPondokData: pondok.data, getEvaluations: pondok.read, savePondokEvaluation: pondok.save, deletePondokEvaluation: pondok.remove, savePondokPin: pondok.pin,
    addPondok: { access: 'org.edit', write: 'pondok', run: ({ db, payload, user }) => addPondok(db, payload, user) }, chat: { access: 'any', run: chat('pondok') }, generateInspectionReport: { access: 'any', run: pondokReport } },
  tadika: { ...shared,
    getTadikaList: { access: 'public', get: true, run: list('tadika') }, getStats: { access: 'public', get: true, run: stat('tadika') },
    getTadikaData: tadika.data, getEvaluations: tadika.read, saveEvaluation: tadika.save, deleteEvaluation: tadika.remove, savePin: tadika.pin,
    addTadika: { access: 'org.edit', write: 'tadika', run: ({ db, payload, user }) => addTadika(db, payload, user) },
    getReportEvaluations: { access: 'any', run: ({ db, payload, user }) => (text(payload?.centerId) && payload.type === 'ตาดีกา' ? history(db, 'tadika', payload.centerId, user, { report: true }) : fail('กรุณาเลือกตาดีกาก่อนออกรายงาน')) },
    chat: { access: 'any', run: chat('tadika') }, generateReportAI: { access: 'any', run: tadikaReport } }
};

async function dispatch(env, system, { action, payload, token }, ip) {
  const db = env.DB;
  action = text(action);
  if (action === 'logout') return logout(db, token);
  if (!Object.hasOwn(ROUTES[system], action)) return fail('ไม่รองรับ action: ' + action.slice(0, 60), 'UNKNOWN_ACTION');
  const route = ROUTES[system][action];
  let user = null;
  if (route.access !== 'public') {
    user = await sessionUser(db, token);
    if (!user) return fail('หมดเวลาเข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่ (หากยังพบข้อความนี้ให้รีเฟรชหน้าเว็บ)', 'AUTH_REQUIRED');
    if (route.access !== 'any' && !can(user, route.access)) return fail(route.access === 'user.manage' ? 'ไม่มีสิทธิ์ใช้งาน (เฉพาะผู้ดูแลระบบ)' : 'บัญชีนี้ดูข้อมูลได้อย่างเดียว', 'FORBIDDEN');
  }
  if (route.write && await master(db, route.write) !== 'd1') return fail('กำลังย้ายฐานข้อมูล ขณะนี้ดูข้อมูลได้อย่างเดียว', 'READ_ONLY');
  return route.run({ env, db, payload, user, ip });
}

function problem(e) {
  console.error(e?.stack || String(e));
  if (/free tier daily/i.test(e?.message)) return fail('ระบบใช้งานเต็มโควตาของวันนี้แล้ว จะใช้ได้อีกครั้งหลัง 07.00 น. ข้อมูลที่บันทึกไว้ยังอยู่ครบ', 'QUOTA');
  return fail('ระบบขัดข้องชั่วคราว กรุณาลองใหม่ หากยังพบปัญหาให้แจ้งผู้ดูแลระบบ', 'SERVER_ERROR');
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), system = url.pathname.replace(/^\/|\/$/g, ''), origin = request.headers.get('Origin');
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (origin && env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
    const reply = (value, status = 200) => new Response(value instanceof Response ? value.body : JSON.stringify(value), { status, headers });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } });
    const isSync = system === 'sync' && env.SYNC_KEY?.length >= 32 && sha256(request.headers.get('X-Sync-Key') || '') === sha256(env.SYNC_KEY);
    if (!isSync && !Object.hasOwn(ROUTES, system)) return reply(fail('ไม่พบหน้านี้', 'NOT_FOUND'), 404);
    if (origin && !headers['Access-Control-Allow-Origin']) return reply(fail('ไม่อนุญาตให้เรียกจากเว็บไซต์นี้', 'FORBIDDEN_ORIGIN'), 403);
    try {
      if (request.method === 'GET' && !isSync) {
        const action = text(url.searchParams.get('action'));
        if (!action) return reply({ success: true, message: 'API ระบบนิเทศออนไลน์ จังหวัดนราธิวาส' });
        if (!Object.hasOwn(ROUTES[system], action) || !ROUTES[system][action].get) return reply(fail('GET รองรับเฉพาะข้อมูลสาธารณะ'));
        return reply(await dispatch(env, system, { action }, ''));
      }
      if (request.method !== 'POST') return reply(fail('ไม่รองรับ', 'METHOD'), 405);
      const limit = system === 'opec' ? MAX_UPLOAD : MAX_BODY, tooLarge = () => reply(fail('ข้อมูลใหญ่เกินกำหนด', 'TOO_LARGE'), 413);
      if (Number(request.headers.get('Content-Length')) > limit) return tooLarge();
      const body = new Uint8Array(await request.arrayBuffer());
      if (body.length > limit) return tooLarge();
      const req = body.length > MAX_BODY ? splitUpload(body) : parse(new TextDecoder().decode(body), null);
      if (!req && body.length > MAX_BODY) return tooLarge();
      if (!req || typeof req !== 'object') return reply(fail('รูปแบบคำขอไม่ถูกต้อง', 'BAD_REQUEST'), 400);
      const isWrite = isSync ? ['master', 'backupAll'].includes(req.op) : !!(Object.hasOwn(ROUTES[system], text(req.action)) && ROUTES[system][text(req.action)].write);
      const result = isSync ? await sync(env, req) : await dispatch(env, system, req, request.headers.get('CF-Connecting-IP') || '');
      if (isWrite && result.success) ctx.waitUntil(flush(env).catch(e => console.error('backup', e.message)));   // ทำหลังตอบผู้ใช้
      return reply(result);
    } catch (e) { return reply(problem(e)); }
  },
  scheduled: (event, env) => flush(env)
};
