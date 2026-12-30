// node tests/api.test.mjs : เทียบคำตอบ Worker กับโค้ด Apps Script เดิม แล้วตรวจสิทธิ์ การเขียนพร้อมกัน และการย้ายข้อมูล
process.env.TZ = 'Asia/Bangkok';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { MAP } from '../src/evaluations.js';
import { REGISTER_KEYS } from '../src/backup.js';
import { stretch } from '../src/stretch.js';
import { oldApi, Sheet } from './old-api.mjs';
import { pushSheets, receiver, start, SYNC_KEY } from './server.mjs';

let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; }, e => { console.error('ไม่ผ่าน: ' + name + '\n', e.message); process.exitCode = 1; });
const T = s => new Date(s + '+07:00');

// ---------- ข้อมูลสมมติทั้งหมด ----------
const meta = owner => ({ _meta: { owner, requestId: '' } });
const area = (n, extra = {}) => ({ visitDate: '2026-06-10', informant: 'ครู ก', ratings: Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, ['2', '1', 'N/A', '0'][i % 4]])), notes: { 1: 'หมายเหตุ' }, ...extra });
const P8 = { ...Object.fromEntries([...'AB'].flatMap(s => Array.from({ length: 6 }, (_, i) => [`F8.${s}.${i}`, i % 3]))), 'F8.C.0': 2, 'F8.C.1': 'NA', 'F8.C.2': 1, 'F8.C.3': 2 };
const pondokDetails = { formNo: 8, round: 'ครั้งที่ 1 (พฤษภาคม)', answers: P8, notes: { 'F8.A.0': 'ดี' }, summary: { good: 'เด่น', support: ['หนังสือ'] }, actionPlan: [], strengths: '', improve: '', support: '', agreements: '', comment: '' };
const general = (scores, date = '2026-07-01') => ({ answers: scores, notes: ['ก'], meta: { date, contact: 'ผู้ติดต่อ', levels: '' }, summary: { g_strengths: 'เด่น', helpOptions: ['สื่อ'], followOptions: [], followOther: '' } });
const tadikaDetails = scores => ({ answers: { 1: [[0, 0]], 2: [], 3: [], 4: [] }, notes: {}, generalRecord: general(scores), form1: {}, form2: {}, form3: {}, form4: {}, form5: {}, actionPlan: [], comment: '', strengths: '', improve: '' });
const FLAT = { answers: { 1: Array(15).fill(2), 2: Array(18).fill(2), 3: Array(17).fill(2), 4: Array(5).fill(2) }, notes: { 1: Array(15).fill('') }, form5: {}, actionPlan: [], comment: '' };   // รูปแบบรุ่นเก่า
const S12 = [2, 1, 2, 'N/A', 2, 2, 0, 1, 2, 2, 1, 2];
function world() {
  const H = Array(15).fill('h');
  return Object.fromEntries(Object.entries({
    USERS: [['Username', 'Password', 'ชื่อ-นามสกุล', 'เบอร์โทร', 'สถานะ', 'บทบาท'], ['boss', 'boss-pass', 'หัวหน้า', '0810000000', 'ใช้งาน', 'ผู้ดูแลระบบ'], ['staff', 'staff-pass', 'ผู้นิเทศ', '', 'ใช้งาน', 'ผู้ใช้'],
      ['other', 'other-pass', 'คนอื่น', '', '', ''], ['newbie', 'new-pass1', 'รอ', '', 'รออนุมัติ', 'ผู้ใช้'], ['แว้ง', 'waeng-pass', 'ผู้ใช้ อ.แว้ง', '', 'ใช้งาน', 'ผู้ใช้']],
    ADDR_SCHOOL: [H, [1196100001, 'โรงเรียนหนึ่ง', 'ม.1', 'เมือง', 'บางนาค', '073-511111', 'สามัญศึกษา', 'ผอ.ก', 10, 100, '6.4, 101.8'], ['S2', 'โรงเรียนสอง', '', 'แว้ง', 'แว้ง', '', 'อิสลามควบคู่สามัญ', '', 0, 1200, '']],
    ADDR_PONDOK: [H, ['รหัส', 'ชื่อปอเนาะ', 'ที่อยู่', 'อำเภอ', 'ตำบล', 'โทรศัพท์', 'บุคลากร', 'ผู้เรียน', 'ผู้เรียนต่างชาติ', 'พิกัดแผนที่'], [1196300001, 'ปอเนาะหนึ่ง', 'ม.2', 'ระแงะ', 'ตันหยงมัส', '0812345678', 5, 60, 2, ''], [1196300002, 'ปอเนาะสอง', '', 'ยี่งอ', '', '', '', '', '', '']],
    ADDR_TADEKA: [H, H, H, H, H, ['TADEKA-001', 'จดทะเบียน', 'มัสยิดหนึ่ง', 'ศูนย์หนึ่ง', 'ประธานลับ', 'ป.6', 'ซานาวี', '', 'ท.1', 'ม.3', 'แว้ง', 'แว้ง', '0899999999', 'เล็ก', 2, 3, 5, 20, 30, 50, 5.9, 101.8, 3],
      ['TADEKA-002', 'ไม่จดทะเบียน', '', 'ศูนย์สอง', '', '', '', '', '', '', 'โละจูด', 'แว้ง', '', '', 1, 1, '', 5, 5, '', '', '', ''], ['TADEKA-001', 'จดทะเบียน', '', 'ศูนย์รหัสซ้ำ'], ['@bad', 'จดทะเบียน', '', 'รหัสผิดรูปแบบ']],
    AREA_EVALUATIONS: [H, [T('2026-06-10T09:00:00'), 1196100001, 'โรงเรียนหนึ่ง', '2026-06-10', 'ผู้นิเทศ (staff)', JSON.stringify({ ...area(22), ...meta('staff') })], [T('2026-06-11T09:00:00'), 1196100001, 'โรงเรียนหนึ่ง', '', 'อำเภอแว้ง', JSON.stringify(area(10, { visitDate: '' }))]],
    DATA_PONDOK: [H, [T('2026-06-01T10:00:00'), 1196300001, 'ปอเนาะหนึ่ง', 'แบบที่ 8', 6, 6, 5, '', 17, 57, 'พอใช้', JSON.stringify({ ...pondokDetails, ...meta('staff') }), 'ผู้นิเทศ', 'ผู้นิเทศ', T('2026-06-01T10:00:00')]],
    DATA_TADEKA: [['Timestamp', 'ID ศูนย์', 'ชื่อศูนย์', 'ประเภทการประเมิน', 'คะแนนแบบ1', 'คะแนนแบบ2', 'คะแนนแบบ3', 'คะแนนแบบ4', 'รวม/150', 'ร้อยละ', 'ระดับ', 'รายละเอียด', 'ผู้นิเทศ', 'ผู้แก้ไขล่าสุด', 'แก้ไขครั้งล่าสุด'], [T('2026-07-01T08:00:00'), 'TADEKA-001', 'ศูนย์หนึ่ง', 'ครั้งที่ 1 (พฤษภาคม)', 0, 0, 0, 0, 17, 71, 'ดี', JSON.stringify(tadikaDetails(S12)), 'อำเภอแว้ง', 'อำเภอแว้ง', T('2026-07-01T08:00:00')],
      [T('2026-06-02T08:00:00'), 'TADEKA-002', 'ศูนย์สอง', 'แบบที่ 1-5 (ครบทุกด้าน)', 30, 36, 34, 10, 100, 67, 'ดี', JSON.stringify(FLAT), 'ผู้นิเทศ', 'ผู้นิเทศ', T('2026-06-02T08:00:00')],
      [T('2026-07-02T08:00:00'), 'TADEKA-002', 'ศูนย์สอง', 'ครั้งที่ 1 (พฤษภาคม)', 0, 0, 0, 0, 0, 0, 'ต้องปรับปรุง', JSON.stringify(tadikaDetails(Array(12).fill(0))), 'ผู้นิเทศ', 'ผู้นิเทศ', T('2026-07-02T08:00:00')]]
  }).map(([k, rows]) => [k, new Sheet(k, structuredClone(rows))]));
}
const SYS = {
  opec: { folder: 'nitedopec2026', id: '1196100001', reads: [['getSchoolListPublic'], ['getSchoolList'], ['getStatsPublic'], ['getStatsSchool'], ['getSchoolData', '1196100001'], ['getSchoolData', 'ไม่มี'], ['getAreaEvaluations', '1196100001'], ['getAreaEvaluations', ''], ['getSchoolEvaluations', '1196100001']],
    history: 'getAreaEvaluations', save: 'saveAreaEvaluation', del: 'deleteAreaEvaluation',
    payload: (x = {}) => ({ id: '1196100001', name: 'โรงเรียนหนึ่ง', details: { ...area(22), ...x } }), change: { informant: 'ครู ข' }, delPayload: h => ({ id: '1196100001', row: h.row, timestamp: h.timestamp }) },
  pondok: { folder: 'nitedpondok2026', id: 1196300001, reads: [['getPondokList'], ['getStatsPondok'], ['getPondokData', '1196300001'], ['getPondokData', { id: 'x' }], ['getEvaluations', 1196300001], ['getEvaluations', 'x']],
    history: 'getEvaluations', save: 'savePondokEvaluation', del: 'deletePondokEvaluation',
    payload: (x = {}) => ({ pondokData: { id: 1196300001, name: 'ปอเนาะหนึ่ง' }, evalData: { ...pondokDetails, formType: 'แบบที่ 8', score1: '6', score2: '6', score3: 5, score4: '', totalScore: '17', pct: '57', level: 'พอใช้', ...x } }), change: { comment: 'เพิ่ม' }, delPayload: h => ({ id: h.id, row: h.row, timestamp: h.timestamp }) },
  tadika: { folder: 'nitedtadika2026', id: 'TADEKA-001', reads: [['getTadikaData', 'TADEKA-001'], ['getTadikaData', 'x'], ['getEvaluations', 'TADEKA-001'], ['getReportEvaluations', { centerId: 'TADEKA-001', type: 'ตาดีกา' }], ['getReportEvaluations', {}]],
    history: 'getEvaluations', save: 'saveEvaluation', del: 'deleteEvaluation',
    payload: (x = {}) => ({ tadikaData: { id: 'TADEKA-001', name: 'ศูนย์หนึ่ง' }, evalData: { ...tadikaDetails(S12), formType: 'ครั้งที่ 2 (กันยายน)', score1: 0, score2: 0, score3: 0, score4: 0, totalScore: '17', pct: '71', level: 'ดี', ...x } }), change: { comment: 'เพิ่ม' }, delPayload: h => ({ centerId: h.id, row: h.row, timestamp: h.timestamp, type: 'ตาดีกา' }) }
};
// ตัดค่าที่ต่างกันโดยตั้งใจ: เลขแถว, version, เวลาปัจจุบัน
const norm = v => JSON.parse(JSON.stringify(v, (k, x) => (['row', 'version'].includes(k) ? undefined : typeof x === 'string' ? x.replace(/20\d\d-\d\d-\d\d \d\d:\d\d:\d\d/g, t => (t > new Date(Date.now() + 7 * 3600e3 - 864e5).toISOString().replace('T', ' ') ? 'NOW' : t)).replace(/ \(แถว \d+\)/, '') : x)));

const copy = await receiver(18790, {}), server = await start(18787, 'http://127.0.0.1:18790/');
const outbox = () => server.sync({ op: 'status' }).then(r => r.backup);
const drained = async () => { for (let i = 0; i < 100; i++) { const b = await outbox(); if (!b.waiting) return b; await new Promise(r => setTimeout(r, 100)); } return outbox(); };
const rowsOf = name => (copy.sheets['สำรอง_' + name]?.rows || []).slice(1);
try {
  const sheets = world(), { post } = server;
  const login = async (u, p, s = 'opec') => (await post(s, { action: 'login', payload: { username: u, password: p } })).userData?.sessionToken;

  await ok('hash รหัสผ่านเท่ากับ node:crypto ทุกความยาว', () => {
    for (let n = 0; n <= 200; n++) {
      const secret = randomBytes(n), first = randomBytes(32);
      let d = first;
      for (let i = 0; i < 3; i++) d = createHash('sha256').update(d).update(secret).digest();
      assert(stretch(first, secret, 3).equals(d), 'ยาว ' + n);
    }
  });

  // ---------- ย้ายข้อมูล ----------
  const first = await pushSheets(server, sheets);
  await ok('นำเข้าครบและแยกแถวที่ผิดออก', () => {
    assert.deepEqual([first['tadika:orgs'].added, first['tadika:orgs'].issues, first['tadika:evaluations'].added, first['opec:evaluations'].added, first['pondok:evaluations'].added], [2, 2, 3, 2, 1]);
  });
  const again = await pushSheets(server, sheets);
  await ok('ส่งซ้ำไม่เพิ่มข้อมูล', () => assert.deepEqual([again['tadika:orgs'].same, again['tadika:evaluations'].same, again['opec:evaluations'].same, again['tadika:finish'].removed], [2, 3, 2, 0]));
  await ok('กรอกทั้งสองแบบคิดจากแบบครบทุกด้าน คะแนนทั่วไปเต็ม 3 ไม่นำมาคิด', () => {
    const full = 'แบบที่ 1-5 (ครบทุกด้าน)', text3 = { ...general(Array(12).fill(3)) }, zero = { 1: Array(15).fill(0) };
    const m = (answers, g, type = full) => { const r = MAP.tadika({ answers, generalRecord: g }, type); return [r.form, r.answers.filter(a => /^\d/.test(a.c)).length]; };
    assert.deepEqual(m(FLAT.answers, text3), ['tadika-full', 55]);
    assert.deepEqual(m(FLAT.answers, general(Array(12).fill(0))), ['tadika-full', 55]);
    assert.deepEqual(m(zero, text3), ['tadika-general', 0]);
    assert.deepEqual(m(FLAT.answers, general(S12), 'ครั้งที่ 1 (พฤษภาคม)'), ['tadika-general', 12]);
  });
  await ok('ระหว่างย้ายเขียนจากหน้าเว็บไม่ได้', async () => {
    const t = await login('staff', 'staff-pass');
    assert.equal((await post('pondok', { action: 'savePondokEvaluation', payload: SYS.pondok.payload(), token: t })).code, 'READ_ONLY');
    assert.equal((await post('pondok', { action: 'register', payload: {} })).code, 'READ_ONLY');
  });
  await ok('แถวที่แก้หรือลบในชีตตามมา', async () => {
    const w = world();
    w.DATA_TADEKA.rows.splice(3, 1); w.ADDR_SCHOOL.rows[1][5] = '073522222';
    w.DATA_TADEKA.rows[1][11] = JSON.stringify(tadikaDetails(Array(12).fill(2)));
    const r = await pushSheets(server, w);
    assert.deepEqual([r['tadika:evaluations'].changed, r['tadika:finish'].removed, r['opec:orgs'].changed], [1, 1, 1]);
    const back = await pushSheets(server, sheets);
    assert.deepEqual([back['tadika:evaluations'].changed, back['tadika:evaluations'].added, back['opec:orgs'].changed], [1, 1, 1]);
  });
  await ok('ยังไม่สลับฐานจะไม่เข้าคิวสำรอง', async () => assert.equal((await outbox()).waiting, 0));
  for (const scope of ['opec', 'pondok', 'tadika', 'users']) await server.sync({ op: 'master', scope, value: 'd1' });
  await ok('หลังสลับแล้วไม่รับจากชีต และต้องมีกุญแจ', async () => {
    assert.equal((await server.sync({ op: 'orgs', type: 'opec', rows: [] })).code, 'NOT_SHEET_MASTER');
    assert.equal((await server.sync({ op: 'users', rows: [['x', 'y']] })).code, 'NOT_SHEET_MASTER');
    for (const key of ['', 'x', SYNC_KEY + 'x']) assert.equal((await post('sync', { op: 'status' }, { 'X-Sync-Key': key })).code, 'NOT_FOUND');
  });

  // ---------- คำตอบเหมือนระบบเดิม ----------
  const token = { boss: await login('boss', 'boss-pass'), staff: await login('staff', 'staff-pass'), other: await login('other', 'other-pass'), waeng: await login('แว้ง', 'waeng-pass') };
  for (const [type, sys] of Object.entries(SYS)) {
    const old = oldApi(sys.folder, sheets);
    if (!old) { console.log('ข้ามการเทียบ ' + type + ': ไม่พบ repo ' + sys.folder); continue; }
    const oldToken = Object.fromEntries(Object.entries({ boss: 'boss-pass', staff: 'staff-pass', other: 'other-pass', waeng: 'waeng-pass' }).map(([k, p]) => [k, old.call('login', { username: k === 'waeng' ? 'แว้ง' : k, password: p }).userData.sessionToken]));
    const same = (label, action, payload, who, payload2 = payload) => ok(`${type} ${label}`, async () =>
      assert.deepEqual(norm(await post(type, { action, payload: payload2, token: token[who] })), norm(old.call(action, payload, oldToken[who]))));
    const hist = async who => [old.call(sys.history, sys.id, oldToken[who]).data, (await post(type, { action: sys.history, payload: sys.id, token: token[who] })).data];

    for (const [action, payload] of sys.reads) for (const who of ['boss', 'staff', 'waeng']) await same(`${action} ${JSON.stringify(payload)} ${who}`, action, payload, who);
    if (type === 'tadika') await ok('tadika รายการและสถิติ (ไม่นับรหัสผิดรูปแบบ/ซ้ำที่ไม่นำเข้า)', async () => {
      const list = old.call('getTadikaList').data.filter((x, i, a) => x.id !== '@bad' && a.findIndex(y => y.id === x.id) === i);
      const mine = await post(type, { action: 'getTadikaList' });
      assert.deepEqual(norm(mine.data), norm(list));
      assert(!/ประธานลับ|ซานาวี|0899999999/.test(JSON.stringify(mine)));
      const [a, b] = [old.call('getStats').data, (await post(type, { action: 'getStats' })).data];
      for (const k of Object.keys(a)) if (!/^tk|registered|teachers|students/.test(k)) assert.deepEqual(norm(b[k]), norm(a[k]), k);
    });

    const id = type + '-request-1', at = async who => (await hist(who)).map(h => h[0]);
    await same('บันทึกใหม่', sys.save, { ...sys.payload(), requestId: id }, 'staff');
    await same('ส่งซ้ำ', sys.save, { ...sys.payload(), requestId: id }, 'staff');
    await same('กดซ้ำไม่มีเลขคำขอ', sys.save, sys.payload(), 'staff');
    await same('คำขอเดิมแก้คำตอบ', sys.save, { ...sys.payload(sys.change), requestId: id }, 'staff');
    await same('ประวัติหลังบันทึก', sys.history, sys.id, 'staff');
    const [o, n] = await at('staff'), edit = h => ({ editRow: h.row, editTimestamp: h.timestamp }), upd = type === 'opec' ? 'updateAreaEvaluation' : sys.save;
    await same('คนอื่นแก้ไม่ได้', upd, { ...sys.payload(), ...edit(o) }, 'other', { ...sys.payload(), ...edit(n) });
    await same('เวลาไม่ตรงแก้ไม่ได้', upd, { ...sys.payload(), editRow: o.row, editTimestamp: '2000-01-01 00:00:00' }, 'boss');
    await same('ผู้ดูแลแก้ได้', upd, { ...sys.payload(), ...edit(o) }, 'boss', { ...sys.payload(), ...edit(n) });
    await same('ประวัติหลังแก้', sys.history, sys.id, 'staff');
    await same('คนอื่นลบไม่ได้', sys.del, sys.delPayload(o), 'other', sys.delPayload(n));
    await same('เจ้าของลบได้', sys.del, sys.delPayload(o), 'staff', sys.delPayload(n));
    await same('ลบซ้ำ', sys.del, sys.delPayload(o), 'staff', sys.delPayload(n));
    await same('ประวัติหลังลบ', sys.history, sys.id, 'boss');
    const bads = type === 'opec' ? [{ visitDate: '' }, { visitDate: '2568-01-15' }, { visitDate: '2999-01-15' }, { visitDate: '2026-02-31' }, { ratings: { 1: '9' } }, { ratings: {} }] : [{ pct: 999 }, { pct: 'abc' }, { totalScore: 'x' }, { formType: '' }];
    for (const bad of bads) await same('ปฏิเสธ ' + JSON.stringify(bad), sys.save, sys.payload(bad), 'staff');
    await same('คำสั่งที่ไม่มี', 'ไม่มีคำสั่งนี้', {}, 'boss');
    await same('ต้องเข้าสู่ระบบ', sys.save, sys.payload(), 'nobody');
    await same('รายชื่อผู้ใช้เฉพาะผู้ดูแล', 'getUsers', {}, 'staff');
    await same('รายชื่อผู้ใช้', 'getUsers', {}, 'boss');

    // ทะเบียน: เขียนเฉพาะช่องที่เปลี่ยน
    if (type !== 'opec') {
      const key = type + 'Data', get = type === 'pondok' ? 'getPondokData' : 'getTadikaData', reg = (entity, base) => { const p = sys.payload({ comment: JSON.stringify(entity) }); return { ...p, [key]: { ...p[key], ...entity }, ...(base ? { [type + 'Base']: base } : {}) }; };
      await same('ทะเบียนเปลี่ยนเบอร์', sys.save, reg({ phone: '0732222222' }, { phone: old.call(get, sys.id, oldToken.boss).data.phone }), 'staff');
      await same('ค่าว่างไม่ลบของเดิม', sys.save, reg({ phone: '', address: '' }), 'staff');
      await same('ช่องที่ไม่ได้แก้ไม่ทับ', sys.save, reg({ phone: '0730000000' }, { phone: '0730000000' }), 'staff');
      await same('ลบค่าโดยตั้งใจ', sys.save, reg({ address: '' }, { address: 'ม.2' }), 'staff');
      await same('จำนวนไม่ถูกต้อง', sys.save, reg({ [type === 'pondok' ? 'staff' : 'tMale']: '-5' }), 'staff');
      await same('ทะเบียนหลังแก้', get, sys.id, 'staff');
      await same('ปักหมุด', type === 'pondok' ? 'savePondokPin' : 'savePin', { id: sys.id, coords: '6.1, 101.9', lat: 6.1, lng: 101.9 }, 'staff');
      await same('ทะเบียนหลังปักหมุด', get, sys.id, 'staff');
    } else await same('ปักหมุด', 'saveSchoolPin', { id: '1196100001', coords: '6.1, 101.9' }, 'staff');
  }
  await ok('เพิ่มสถาบันใหม่ตอบเหมือนเดิม', async () => {
    const old = oldApi('nitedpondok2026', sheets), t = old.call('login', { username: 'staff', password: 'staff-pass' }).userData.sessionToken;
    for (const institution of [{}, { id: '1196300009', name: 'ใหม่', staff: '3', students: '10', foreign: '20' }, { id: '1196300009', name: 'ใหม่', staff: '3', students: '10', foreign: '', coords: '6.4,101.8' }, { id: ' 1196300009 ', name: 'ซ้ำ' }])
      assert.deepEqual(norm(await post('pondok', { action: 'addPondok', payload: { institution }, token: token.staff })), norm(old.call('addPondok', { institution }, t)));
    const add = data => post('tadika', { action: 'addTadika', payload: { data }, token: token.staff });
    assert.equal((await add({ id: 'TADEKA-900', name: 'ศูนย์ใหม่', status: 'จดทะเบียน', tMale: '2' })).success, true);
    assert.equal((await add({ id: 'tadeka-900', name: 'อีกชื่อ', status: 'จดทะเบียน' })).success, false);
    assert.equal((await add({ id: 'TADEKA-901', name: 'ศูนย์ ใหม่', status: 'จดทะเบียน' })).success, false);
  });

  // ---------- บัญชีและสิทธิ์ ----------
  await ok('ข้อความเข้าสู่ระบบและสมัครเหมือนเดิม', async () => {
    const old = oldApi('nitedpondok2026', world());
    for (const [action, p] of [['login', { username: 'boss', password: 'ผิด' }], ['login', { username: 'BOSS', password: 'boss-pass' }], ['login', { username: 'newbie', password: 'new-pass1' }], ['login', {}], ['login', { username: { $ne: 1 }, password: ['x'] }],
      ['register', { username: 'a', password: '1234', fname: 'x' }], ['register', { username: 'BOSS', password: 'long-enough', fname: 'x' }], ['register', { username: 'fresh', password: 'long-enough', fname: 'ใหม่', tel: '08', role: 'ผู้ดูแลระบบ' }], ['login', { username: 'fresh', password: 'long-enough' }]])
      assert.deepEqual(await post('pondok', { action, payload: p }), old.call(action, p), action + JSON.stringify(p));
  });
  await ok('ระงับบัญชีมีผลทันที เปิดใหม่ต้องเข้าสู่ระบบใหม่', async () => {
    const set = (username, status, t = token.boss) => post('opec', { action: 'setUserStatus', payload: { username, status }, token: t });
    assert.equal((await set('fresh', 'ใช้งาน', token.staff)).code, 'FORBIDDEN');
    assert.equal((await set('fresh', 'ใช้งาน')).success, true);
    const t = await login('fresh', 'long-enough');
    assert.equal((await post('tadika', { action: 'getEvaluations', payload: 'TADEKA-001', token: t })).success, true, 'session ใช้ได้ทุกระบบ');
    await set('fresh', 'ระงับ');
    assert.equal((await post('tadika', { action: 'getEvaluations', payload: 'x', token: t })).code, 'AUTH_REQUIRED');
    await set('fresh', 'ใช้งาน');
    assert.equal((await post('tadika', { action: 'getEvaluations', payload: 'x', token: t })).code, 'AUTH_REQUIRED');
    const out = await login('fresh', 'long-enough');
    await post('opec', { action: 'logout', token: out });
    assert.equal((await post('opec', { action: 'getSchoolList', token: out })).code, 'AUTH_REQUIRED');
  });
  await ok('ใส่รหัสผิด 10 ครั้งล็อกเฉพาะบัญชีนั้น', async () => {
    for (let i = 0; i < 10; i++) await login('newbie', 'ผิด' + i);
    assert.equal((await post('opec', { action: 'login', payload: { username: 'newbie', password: 'new-pass1' } })).code, 'LOGIN_LOCKED');
    assert(await login('other', 'other-pass'));
  });
  await ok('บทบาทดูอย่างเดียวและจำกัดอำเภอ', async () => {
    server.sql("UPDATE user_roles SET role_code='executive' WHERE user_id=(SELECT id FROM users WHERE username='fresh')");
    const t = await login('fresh', 'long-enough');
    assert.equal((await post('pondok', { action: 'getEvaluations', payload: 1196300001, token: t })).success, true);
    assert.equal((await post('pondok', { action: 'savePondokEvaluation', payload: SYS.pondok.payload(), token: t })).code, 'FORBIDDEN');
    server.sql("UPDATE user_roles SET role_code='supervisor', scope_type='area', scope_value=(SELECT id FROM areas WHERE name='แว้ง' AND level='district') WHERE user_id=(SELECT id FROM users WHERE username='fresh')");
    assert.equal((await post('pondok', { action: 'getEvaluations', payload: 1196300001, token: t })).code, 'FORBIDDEN');
    assert.equal((await post('pondok', { action: 'savePondokEvaluation', payload: SYS.pondok.payload(), token: t })).code, 'FORBIDDEN');
    assert.equal((await post('tadika', { action: 'getEvaluations', payload: 'TADEKA-001', token: t })).success, true);
  });
  await ok('CORS, GET และคำขอผิดรูปแบบ', async () => {
    const f = (path, init) => fetch(server.url + path, init);
    const good = await f('/pondok?action=getStatsPondok', { headers: { Origin: 'https://narapeo96000.github.io' } });
    assert.equal(good.headers.get('access-control-allow-origin'), 'https://narapeo96000.github.io');
    assert.equal((await f('/pondok', { method: 'POST', body: '{}', headers: { Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await (await f('/pondok?action=getUsers')).json()).success, false);
    assert.equal((await (await f('/pondok?action=login')).json()).success, false);
    assert.equal((await f('/pondok', { method: 'POST', body: '{' })).status, 400);
    assert.equal((await f('/pondok', { method: 'POST', body: 'x'.repeat(1_000_001) })).status, 413);
    for (const p of ['/', '/constructor', '/__proto__', '/sync']) assert.equal((await f(p)).status, 404);
    assert.equal((await post('pondok', { action: 'constructor' })).code, 'UNKNOWN_ACTION');
  });

  // ---------- เขียนพร้อมกัน ----------
  const area1 = i => ({ id: 'S2', name: 'โรงเรียนสอง', requestId: 'parallel-' + i, details: area(22, { informant: 'คนที่ ' + i }) });
  await ok('บันทึกพร้อมกัน 60 รายการ และส่งคำขอเดียวกันซ้อนกัน 10 ครั้ง', async () => {
    const t0 = Date.now(), many = await Promise.all(Array.from({ length: 60 }, (_, i) => post('opec', { action: 'saveAreaEvaluation', payload: area1(i), token: token.staff })));
    console.log('บันทึกพร้อมกัน 60 รายการในเครื่อง', Date.now() - t0, 'ms');
    assert.equal(many.filter(r => r.success).length, 60, JSON.stringify(many.find(r => !r.success)));
    const same = await Promise.all(Array.from({ length: 10 }, () => post('opec', { action: 'saveAreaEvaluation', payload: area1('same'), token: token.staff })));
    assert(same.every(r => r.success), JSON.stringify(same));
    assert.equal(same.filter(r => !r.duplicate).length, 1);
    assert.equal((await post('opec', { action: 'getAreaEvaluations', payload: 'S2', token: token.staff })).data.length, 61);
  });
  await ok('แก้รายการเดียวกันพร้อมกัน: ส่ง editVersion สำเร็จคนเดียว ไม่ส่งยังไม่พัง', async () => {
    const h = (await post('opec', { action: 'getAreaEvaluations', payload: 'S2', token: token.staff })).data[0];
    const go = extra => Promise.all(Array.from({ length: 6 }, (_, i) => post('opec', { action: 'updateAreaEvaluation', token: token.staff, payload: { ...area1(i), editRow: h.row, editTimestamp: h.timestamp, ...extra } })));
    const strict = await go({ editVersion: h.version });
    assert.deepEqual([strict.filter(r => r.success).length, strict.filter(r => r.code === 'VERSION_CONFLICT').length], [1, 5]);
    assert((await go({})).some(r => r.success));
  });
  await ok('แก้ทะเบียนคนละช่องพร้อมกันไม่หาย', async () => {
    const base = { name: 'ปอเนาะสอง', address: '', phone: '', staff: '' };
    const res = await Promise.all([{ address: 'ม.9' }, { phone: '0733333333' }, { staff: '7' }].map((x, i) => { const p = SYS.pondok.payload({ comment: 'c' + i }); return post('pondok', { action: 'savePondokEvaluation', token: token.staff, payload: { ...p, pondokData: { id: 1196300002, ...base, ...x }, pondokBase: base } }); }));
    assert(res.every(r => r.success), JSON.stringify(res));
    const d = (await post('pondok', { action: 'getPondokData', payload: 1196300002, token: token.staff })).data;
    assert.deepEqual([d.address, d.phone, d.staff], ['ม.9', '0733333333', 7]);
  });

  // ---------- คะแนนและข้อมูลในฐาน ----------
  await ok('แบบว่างไม่รับ / ร้อยละคิดที่ฐานข้อมูล / มีประวัติการแก้', async () => {
    const blank = SYS.pondok.payload({ formNo: 6, formType: 'แบบที่ 6', answers: {}, notes: {}, summary: {}, totalScore: '', pct: '', level: 'ไม่ประเมิน' });
    assert.equal((await post('pondok', { action: 'savePondokEvaluation', payload: blank, token: token.staff })).code, 'EMPTY_EVALUATION');
    blank.evalData.actionPlan = [{ issue: 'ประเด็น' }];
    assert.equal((await post('pondok', { action: 'savePondokEvaluation', payload: blank, token: token.staff })).success, true);
    assert.equal((await post('pondok', { action: 'savePondokEvaluation', payload: SYS.pondok.payload({ pct: 100, comment: 'โกง' }), token: token.staff })).success, true);
    const h = (await post('pondok', { action: 'getEvaluations', payload: 1196300001, token: token.staff })).data;
    assert.equal(h[0].pct, 57); assert.equal(h[1].level, 'ไม่ประเมิน');
    const [c] = server.sql("SELECT (SELECT count(*) FROM audit_log WHERE action='reopen' AND entity='evaluation') AS edits, (SELECT count(*) FROM legacy_records WHERE unmapped IS NOT NULL) AS unmapped, (SELECT count(*) FROM evaluations WHERE status<>'submitted') AS stuck, (SELECT count(*) FROM pragma_foreign_key_check) AS fk");
    assert(c.edits > 5); assert.deepEqual([c.unmapped, c.stuck, c.fk], [0, 0, 0]);
  });
  // ---------- สำรองลงชีตทุกครั้งที่บันทึก ----------
  const same = async () => {   // ทุกแถวในแท็บสำรองต้องตรงกับที่หน้าเว็บเห็น
    assert.equal((await drained()).waiting, 0);
    for (const [type, sheet, ids] of [['opec', 'AREA_EVALUATIONS', ['1196100001', 'S2']], ['pondok', 'DATA_PONDOK', ['1196300001', '1196300002']], ['tadika', 'DATA_TADEKA', ['TADEKA-001', 'TADEKA-002']]]) for (const id of ids) {
      const h = (await post(type, { action: SYS[type].history, payload: id, token: token.boss })).data, w = type === 'opec' ? 6 : 15;
      const mine = rowsOf(sheet).filter(r => String(r[1]) === id && r[w + 2] !== 'ลบแล้ว');
      const key = (at, d, pct) => at + JSON.stringify(d) + (type === 'opec' ? '' : pct);
      assert.deepEqual(mine.map(r => key(new Date(r[0].getTime() + 7 * 3600e3).toISOString().slice(0, 19).replace('T', ' '), JSON.parse(r[w === 6 ? 5 : 11]), r[9])).sort(), h.map(x => key(x.timestamp, x.details, x.pct)).sort(), type + ' ' + id);
    }
  };
  const areaSave = (id, x) => post('opec', { action: 'saveAreaEvaluation', payload: { id: '1196100001', name: 'โรงเรียนหนึ่ง', requestId: id, details: area(22, x) }, token: token.staff });
  await ok('แท็บสำรองตรงกับฐานครบทุกระบบ รวมทะเบียนและผู้ใช้', async () => {
    await same();
    assert.equal(rowsOf('ADDR_TADEKA').length, 3); assert.equal(rowsOf('ADDR_PONDOK').length, 3);
    assert.equal(rowsOf('ADDR_PONDOK').find(r => String(r[0]) === '1196300002')[5], '0733333333');
    assert.deepEqual(rowsOf('USERS').map(r => r[0]).sort(), ['boss', 'staff', 'other', 'newbie', 'แว้ง', 'fresh'].sort());
    assert(rowsOf('USERS').every(r => r[1].startsWith('s2$')));
    assert(rowsOf('AREA_EVALUATIONS').some(r => r[8] === 'ลบแล้ว'), 'รายการที่ลบยังเก็บไว้');
  });
  await ok('ชีตล่ม: บันทึกได้ตามปกติ คิวรอ แล้วส่งครบเมื่อกลับมา', async () => {
    copy.down = true;
    const t0 = Date.now();
    for (let i = 0; i < 4; i++) assert.equal((await areaSave('down-' + i, { informant: '=HYPERLINK("x")' + i })).success, true);
    console.log('บันทึก 4 รายการขณะชีตล่ม', Date.now() - t0, 'ms');
    await new Promise(r => setTimeout(r, 300));
    const b = await outbox();
    assert.equal(b.waiting, 4); assert(b.tries >= 1); assert.match(b.last_error, /ชีตไม่รับข้อมูล/);
    copy.down = false;
    assert.equal((await fetch(server.url + '/cdn-cgi/handler/scheduled')).status, 200);
    await same();
  });
  await ok('แก้ระหว่างกำลังส่ง ชีตได้ค่าล่าสุด', async () => {
    copy.delay = 300;
    const s = await areaSave('mid', { informant: 'ก่อน' });
    assert.equal(s.success, true);
    const h = (await post('opec', { action: 'getAreaEvaluations', payload: '1196100001', token: token.staff })).data[0];
    await new Promise(r => setTimeout(r, 100));
    for (const n of ['กลาง', 'หลัง']) assert.equal((await post('opec', { action: 'updateAreaEvaluation', token: token.staff, payload: { id: '1196100001', name: 'โรงเรียนหนึ่ง', details: area(22, { informant: n }), editRow: h.row, editTimestamp: h.timestamp } })).success, true);
    copy.delay = 0;
    await same();
    assert.equal(JSON.parse(rowsOf('AREA_EVALUATIONS').find(r => r[6] === h.row)[5]).informant, 'หลัง');
  });
  // ---------- AI และไฟล์แนบ ----------
  const act = (type, action, payload, who = 'staff') => post(type, { action, payload, token: token[who] });
  const REPORT = { report: { kind: 'สรุป', title: 'ก', filters: { centerId: 'TADEKA-001', type: 'ตาดีกา' }, totals: { count: 1 } }, records: [{ id: 'TADEKA-001', type: 'ตาดีกา', level: 'ดี' }] };
  await ok('ยังไม่ตั้ง Gemini key: แชตตอบแบบออฟไลน์เหมือนเดิม รายงานแจ้งเหตุผล', async () => {
    for (const [type, sys] of Object.entries(SYS)) {
      const old = oldApi(sys.folder, world());
      for (const q of ['สวัสดี', 'ขอทราบเกณฑ์การให้คะแนน', 'วงรอบการนิเทศมีอะไรบ้าง', 'มีสถานศึกษาจำนวนกี่แห่งในระบบ', 'แบบที่ 5 ใช้เมื่อไร', 'เรื่องอื่นที่ไม่เกี่ยวข้องเลย']) assert.equal((await act(type, 'chat', q)).reply, old.ctx.processChatbot(q).reply, type + ' ' + q);
    }
    assert.match((await act('pondok', 'generateInspectionReport', { prompt: 'x' })).message, /Gemini API Key/);
    assert.equal((await act('tadika', 'generateReportAI', REPORT)).success, false);
  });
  copy.props.GEMINI_API_KEY = 'test-key';
  await ok('ข้อความที่ส่งให้ Gemini ตรงกับระบบเดิมทุกตัวอักษร', async () => {
    const now = {}, base = world();   // ทะเบียนใน D1 ถูกแก้ระหว่างทดสอบ จึงสร้างชีตเทียบจากทะเบียนปัจจุบัน
    for (const [type, name, first] of [['opec', 'ADDR_SCHOOL', 1], ['pondok', 'ADDR_PONDOK', 2], ['tadika', 'ADDR_TADEKA', 5]]) {
      now[name] = new Sheet(name, base[name].rows.slice(0, first).concat(server.sql(`SELECT register FROM organizations WHERE type_code='${type}' AND deleted_at IS NULL ORDER BY id`).map(r => { const g = JSON.parse(r.register); return REGISTER_KEYS[type].map(k => g[k] ?? ''); })));
    }
    for (const [type, sys] of Object.entries(SYS)) {
      const sent = [], old = oldApi(sys.folder, { ...base, ...now }, { geminiKey: 'k' }, { UrlFetchApp: { fetch: (url, o) => { sent.push(JSON.parse(o.payload)); return { getResponseCode: () => 200, getContentText: () => '{"candidates":[{"content":{"parts":[{"text":"คำตอบ"}]}}]}' }; } } });
      const run = async (action, payload, oldRun, tokens) => {
        const a = await act(type, action, payload), b = JSON.parse(JSON.stringify(oldRun())), x = copy.asked.at(-1), y = sent.at(-1);
        assert.deepEqual(a, b);
        assert.equal(x.body.contents[0].parts[0].text, y.contents[0].parts[0].text, action);
        assert.deepEqual(x.body.generationConfig, { ...y.generationConfig, ...tokens });
        assert(!x.url.includes('test-key')); assert.equal(x.headers['x-goog-api-key'], 'test-key');
      };
      await run('chat', 'มีกี่แห่ง และ "อยู่ที่ไหน"', () => old.ctx.processChatbot('มีกี่แห่ง และ "อยู่ที่ไหน"'));
      if (type === 'pondok') await run('generateInspectionReport', { prompt: 'สรุป' }, () => old.ctx.generateInspectionReportAI({ prompt: 'สรุป' }));
      if (type === 'tadika') { old.ctx.getReportSession = () => ({}); await run('generateReportAI', REPORT, () => old.ctx.generateReportAI(REPORT), { maxOutputTokens: 2048 }); }
    }
  });
  await ok('Gemini ขัดข้อง: ลองครบทุกรุ่น ไม่เปิดเผยรายละเอียด และไม่กระทบคิวสำรอง', async () => {
    const good = copy.gemini; let n = copy.asked.length;
    copy.gemini = q => (q.url.includes('3.1-flash-lite') ? good() : { error: { code: 429, message: 'quota ลับ' } });
    assert.equal((await act('tadika', 'chat', 'ถาม')).reply, 'คำตอบ'); assert.equal(copy.asked.length - n, 3);
    copy.gemini = () => ({ error: { code: 429, message: 'quota ลับ' } });
    const replies = [await act('opec', 'chat', 'เกณฑ์'), await act('pondok', 'chat', 'ถาม'), await act('pondok', 'generateInspectionReport', { prompt: 'x' }), await act('tadika', 'generateReportAI', REPORT)];
    assert(replies.every(r => r.reply || r.success === false)); assert(!JSON.stringify(replies).includes('ลับ'));
    copy.gemini = good; copy.down = true;
    assert.match((await act('pondok', 'chat', 'ถาม')).reply, /ขออภัย/); assert.equal((await act('opec', 'getUploads', { schoolId: 'S2' })).code, 'DRIVE_UPLOAD_ERROR');
    copy.down = false;
  });
  await ok('AI และไฟล์ต้องเข้าสู่ระบบ และตรวจข้อมูลรายงาน', async () => {
    for (const [type, action] of [['opec', 'chat'], ['pondok', 'chat'], ['tadika', 'chat'], ['pondok', 'generateInspectionReport'], ['tadika', 'generateReportAI'], ['opec', 'getUploads'], ['opec', 'getUploadFile'], ['opec', 'uploadFile'], ['opec', 'deleteUpload']]) assert.equal((await post(type, { action, payload: 'x' })).code, 'AUTH_REQUIRED', action);
    const n = copy.asked.length;
    assert.equal((await act('tadika', 'generateReportAI', { ...REPORT, records: [{ id: 'TADEKA-002', type: 'ตาดีกา' }] })).success, false);
    assert.equal((await act('pondok', 'generateInspectionReport', { prompt: 'ก'.repeat(30001) })).success, false);
    assert.match((await act('opec', 'chat', 'ก'.repeat(8001))).reply, /ยาวเกินไป/);
    assert.equal(copy.asked.length, n);
  });
  const file = (bytes, x = {}) => ({ schoolId: 'S2', filename: 'ภาพ "1".jpg', mime: 'image/jpeg', data64: bytes.toString('base64'), ...x });
  await ok('ไฟล์แนบ: อัปโหลด ดู เปิด ลบ ทั้งไฟล์เล็กและ 8 MB', async () => {
    for (const size of [1234, 8 * 1024 * 1024]) {
      const bytes = randomBytes(size), up = await act('opec', 'uploadFile', file(bytes));
      assert.equal(up.success, true, JSON.stringify(up));
      assert.equal(up.file.name, 'ภาพ "1".jpg');
      const row = (await act('opec', 'getUploads', { schoolId: 'S2' }, 'other')).data.find(f => f.id === up.file.id);
      assert.equal(row.sizeKb, Math.round(size / 1024)); assert.match(row.date, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
      const got = (await act('opec', 'getUploadFile', { schoolId: 'S2', id: row.id }, 'other')).data;
      assert(Buffer.from(got.data64, 'base64').equals(bytes)); assert.equal(got.mime, 'image/jpeg');
      assert.equal((await act('opec', 'getUploadFile', { schoolId: '1196100001', id: row.id })).success, false, 'ข้ามโรงเรียน');
      assert.match((await act('opec', 'deleteUpload', { schoolId: 'S2', id: row.id, username: 'staff' }, 'other')).message, /เฉพาะผู้อัปโหลด/);
      assert.equal((await act('opec', 'deleteUpload', { schoolId: 'S2', id: row.id }, size > 1e6 ? 'boss' : 'staff')).success, true);
    }
    assert.deepEqual((await act('opec', 'getUploads', { schoolId: 'S2' })).data, []);
    assert.deepEqual([...copy.drive.dirs.keys()], ['S2']);
  });
  await ok('ไฟล์แนบ: ปฏิเสธชนิด ขนาด รหัส และข้อมูลแทรก', async () => {
    const small = randomBytes(50), big = randomBytes(1_200_000).toString('base64');
    for (const x of [{ filename: 'a.exe' }, { mime: 'text/html' }, { schoolId: 'ไม่มี' }, { schoolId: '' }, { data64: '' }, { data64: 'ไม่ใช่' }]) assert.equal((await act('opec', 'uploadFile', file(small, x))).success, false, JSON.stringify(x));
    assert.equal((await act('opec', 'uploadFile', file(randomBytes(8 * 1024 * 1024 + 1)))).success, false);
    for (const bad of ['","folder":"1196100001","x":"', '\\']) assert.equal((await act('opec', 'uploadFile', file(small, { data64: big + bad + big }))).code, 'TOO_LARGE');
    assert.equal((await post('opec', { action: 'uploadFile', payload: file(small, { data64: big }) })).code, 'AUTH_REQUIRED');
    assert.equal((await act('opec', 'chat', 'ก'.repeat(500_000))).code, 'TOO_LARGE');
    assert.deepEqual((await act('opec', 'getUploads', { schoolId: 'S2' })).data, []);
  });
  await ok('ข้อมูลเก่ามาช้าไม่ทับของใหม่ และกุญแจผิดถูกปฏิเสธ', () => {
    const r = rowsOf('AREA_EVALUATIONS')[0], call = (key, seq) => JSON.parse(copy.script.doPost({ postData: { contents: JSON.stringify({ key, items: [{ seq, id: r[6], sheet: 'AREA_EVALUATIONS', row: ['2026-01-01 00:00:00', 'X', '', '', '', '{}'] }] }) } }).content);
    assert.equal(call(SYNC_KEY, 1).success, true); assert.notEqual(rowsOf('AREA_EVALUATIONS')[0][1], 'X');
    assert.equal(call('ผิด', 1e9).success, false); assert.notEqual(rowsOf('AREA_EVALUATIONS')[0][1], 'X');
  });
  await ok('ไม่มี token หรือรหัสผ่านเป็นข้อความในฐาน', () => {
    const [r] = server.sql("SELECT (SELECT count(*) FROM users WHERE password_hash NOT LIKE 's2$1000$%') AS plain, (SELECT count(*) FROM sessions WHERE length(token_hash) <> 64) AS raw");
    assert.deepEqual(r, { plain: 0, raw: 0 });
  });
} finally { if (process.exitCode && process.argv.includes('--log')) console.log(server.log().slice(-4000)); server.stop(); copy.stop(); }
console.log(`ผ่าน ${passed} รายการ` + (process.exitCode ? ' (มีรายการไม่ผ่าน)' : ' ครบ'));
