/**
 * สะพานระหว่างชีตเดิมกับฐาน D1 (โปรเจกต์ Apps Script แยก ไม่แตะโค้ดระบบเดิม)
 *  1) pushAll()  ส่งข้อมูลจากชีตเข้า D1 ใช้ตอนย้ายระบบ รันซ้ำได้ ส่งเฉพาะที่เปลี่ยน
 *  2) doPost()   รับสำเนาทุกการบันทึกจาก D1 ลงแท็บ "สำรอง_..." แท็บเดิมไม่ถูกแก้
 * Script Properties: SYNC_KEY, API_URL (เช่น https://.../sync), SPREADSHEET_ID
 */
var PREFIX = 'สำรอง_', EXTRA = ['D1_ID', 'D1_SEQ', 'สถานะ', 'เวลาสำรอง'];
var SOURCES = {
  opec: { addr: 'ADDR_SCHOOL', first: 2, data: 'AREA_EVALUATIONS' },
  pondok: { addr: 'ADDR_PONDOK', first: 3, data: 'DATA_PONDOK' },
  tadika: { addr: 'ADDR_TADEKA', first: 6, data: 'DATA_TADEKA' }
};
var EVAL_HEAD = ['Timestamp', 'รหัส', 'ชื่อ', 'ประเภท', 'คะแนน1', 'คะแนน2', 'คะแนน3', 'คะแนน4', 'รวม', 'ร้อยละ', 'ระดับ', 'รายละเอียด', 'ผู้นิเทศ', 'ผู้แก้ไขล่าสุด', 'แก้ไขครั้งล่าสุด'];
var HEADERS = {
  USERS: ['Username', 'Password', 'ชื่อ-นามสกุล', 'เบอร์โทร', 'สถานะ', 'บทบาท'],
  AREA_EVALUATIONS: ['Timestamp', 'รหัส', 'ชื่อ', 'วันที่นิเทศ', 'ผู้นิเทศ', 'รายละเอียด'], DATA_PONDOK: EVAL_HEAD, DATA_TADEKA: EVAL_HEAD,
  ADDR_SCHOOL: ['รหัส', 'ชื่อ', 'ที่อยู่', 'อำเภอ', 'ตำบล', 'โทรศัพท์', 'รูปแบบ', 'ผู้บริหาร', 'บุคลากร', 'ผู้เรียน', 'พิกัด'],
  ADDR_PONDOK: ['รหัส', 'ชื่อปอเนาะ', 'ที่อยู่', 'อำเภอ', 'ตำบล', 'โทรศัพท์', 'บุคลากร', 'ผู้เรียน', 'ผู้เรียนต่างชาติ', 'พิกัดแผนที่'],
  ADDR_TADEKA: ['รหัส', 'สถานะ', 'มัสยิด', 'ชื่อศูนย์', 'ประธาน', 'วุฒิสามัญ', 'วุฒิศาสนา', 'วันก่อตั้ง', 'เลขทะเบียน', 'ที่อยู่', 'ตำบล', 'อำเภอ', 'โทรศัพท์', 'ขนาด',
    'ครูชาย', 'ครูหญิง', 'ครูรวม', 'ผู้เรียนชาย', 'ผู้เรียนหญิง', 'ผู้เรียนรวม', 'ละติจูด', 'ลองจิจูด', 'ห้องเรียน']
};

function prop_(name) {
  var v = PropertiesService.getScriptProperties().getProperty(name);
  if (!v) throw new Error('ยังไม่ได้ตั้ง Script Property: ' + name);
  return v;
}
function book_() { return SpreadsheetApp.openById(prop_('SPREADSHEET_ID')); }

// ---------- 1) ชีต -> D1 ----------
function call_(body) {
  var res = UrlFetchApp.fetch(prop_('API_URL'), { method: 'post', contentType: 'application/json', headers: { 'X-Sync-Key': prop_('SYNC_KEY') }, payload: JSON.stringify(body), muteHttpExceptions: true });
  var out = JSON.parse(res.getContentText());
  if (!out.success) throw new Error(body.op + ' ' + (body.type || '') + ': ' + out.message);
  return out;
}
function plain_(v) { return Object.prototype.toString.call(v) === '[object Date]' ? Utilities.formatDate(v, 'Asia/Bangkok', 'yyyy-MM-dd HH:mm:ss') : v; }
function rows_(book, name) {
  var sheet = book.getSheetByName(name);
  if (!sheet) throw new Error('ไม่พบแท็บ ' + name);
  return sheet.getDataRange().getValues().map(function (r) { return r.map(plain_); });
}
// คีย์ = ค่าประจำแถว + ลำดับเมื่อซ้ำ ใช้รู้ว่าแถวใดเคยส่งแล้ว
function keyed_(rows, base) {
  var seen = {};
  return rows.filter(function (r) { return String(base(r, true)).trim(); }).map(function (r) {
    var k = base(r);
    seen[k] = (k in seen ? seen[k] : -1) + 1;
    return [k + '|' + seen[k]].concat(r);
  });
}
function send_(op, type, rows, extra) {
  var sum = { added: 0, changed: 0, same: 0, issues: 0 };
  for (var i = 0; i < rows.length; i += 20) {
    var out = call_(Object.assign({ op: op, type: type, rows: rows.slice(i, i + 20) }, extra));
    Object.keys(sum).forEach(function (k) { sum[k] += out[k]; });
  }
  return sum;
}
function pushAll() {
  var book = book_(), out = { users: call_({ op: 'users', rows: rows_(book, 'USERS').slice(1) }) };
  Object.keys(SOURCES).forEach(function (type) {
    var s = SOURCES[type], reg = rows_(book, s.addr);
    out[type + ':orgs'] = send_('orgs', type, keyed_(reg.slice(s.first - 1), function (r) { return String(r[0]).trim(); }), { header: reg[s.first - 2] });
    var rows = keyed_(rows_(book, s.data).slice(1), function (r, id) { return (id ? '' : r[0] + '|') + String(r[1]).trim(); });
    out[type + ':evaluations'] = send_('evaluations', type, rows);
    if (rows.length) out[type + ':finish'] = call_({ op: 'finish', type: type, keys: rows.map(function (r) { return r[0]; }) });
  });
  console.log(JSON.stringify(out, null, 1));
  return out;
}
function showStatus() { console.log(JSON.stringify(call_({ op: 'status' }), null, 1)); }
function setMaster_(value) { ['opec', 'pondok', 'tadika', 'users'].forEach(function (scope) { console.log(call_({ op: 'master', scope: scope, value: value }).message); }); }
/** ส่งข้อมูลรอบสุดท้ายแล้วให้ D1 เป็นฐานหลัก */
function switchToD1() { pushAll(); setMaster_('d1'); }
/** สร้างแท็บสำรองใหม่ทั้งหมดจาก D1 */
function rebuildBackup() { ['opec', 'pondok', 'tadika', 'users'].forEach(function (scope) { call_({ op: 'backupAll', scope: scope }); }); }

// ---------- 2) D1 -> ชีต ----------
function doPost(e) {
  var out;
  try {
    var req = JSON.parse(e.postData.contents);
    if (!sameKey_(req.key, prop_('SYNC_KEY'))) throw new Error('ไม่อนุญาต');
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw new Error('ชีตไม่ว่าง');
    try { out = { success: true, saved: saveBackup_(req.items) }; } finally { SpreadsheetApp.flush(); lock.releaseLock(); }
  } catch (err) { out = { success: false, message: String(err && err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}
function sameKey_(a, b) {
  var h = function (s) { return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s || ''), Utilities.Charset.UTF_8)); };
  return h(a) === h(b);
}
// ข้อความทุกช่องเก็บเป็นข้อความล้วน กันถูกตีความเป็นสูตรและกันเลข 0 นำหน้าหาย
function cell_(v) { return typeof v === 'string' && v ? "'" + v : v; }
function when_(v) { return v ? new Date(v.replace(' ', 'T') + '+07:00') : ''; }
function backupSheet_(book, name) {
  var head = HEADERS[name].concat(EXTRA), sheet = book.getSheetByName(PREFIX + name);
  if (sheet) return sheet;
  sheet = book.insertSheet(PREFIX + name);
  if (sheet.getMaxColumns() < head.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), head.length - sheet.getMaxColumns());
  sheet.getRange(1, 1, 1, head.length).setValues([head]);
  return sheet;
}
function saveBackup_(items) {
  var book = book_(), groups = {}, saved = 0, stamp = new Date();
  items.forEach(function (x) {
    if (!HEADERS.hasOwnProperty(x.sheet) || x.row.length !== HEADERS[x.sheet].length) throw new Error('รูปแบบข้อมูลไม่ตรงกับแท็บ ' + x.sheet);
    (groups[x.sheet] = groups[x.sheet] || []).push(x);
  });
  Object.keys(groups).forEach(function (name) {
    var sheet = backupSheet_(book, name), width = HEADERS[name].length, last = sheet.getLastRow(), at = {}, fresh = [];
    if (last > 1) sheet.getRange(2, width + 1, last - 1, 2).getValues().forEach(function (r, i) { at[r[0]] = { row: i + 2, seq: Number(r[1]) }; });
    groups[name].forEach(function (x) {
      var row = x.row.map(cell_), old = at[x.id];
      if (/^(AREA|DATA)_/.test(name)) { row[0] = when_(x.row[0]); if (width === 15) row[14] = when_(x.row[14]); }
      row = row.concat([x.id, x.seq, x.deleted ? 'ลบแล้ว' : '', stamp]);
      if (!old) fresh.push(row);
      else if (old.seq < x.seq) sheet.getRange(old.row, 1, 1, row.length).setValues([row]);   // ข้อมูลเก่ามาช้าไม่ทับข้อมูลใหม่
      saved++;
    });
    if (fresh.length) {
      var need = last + fresh.length - sheet.getMaxRows();
      if (need > 0) sheet.insertRowsAfter(sheet.getMaxRows(), need);
      sheet.getRange(last + 1, 1, fresh.length, fresh[0].length).setValues(fresh);
    }
  });
  return saved;
}
