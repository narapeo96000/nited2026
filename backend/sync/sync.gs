/**
 * สะพานระหว่างชีตเดิมกับฐาน D1 (โปรเจกต์ Apps Script แยก ไม่แตะโค้ดระบบเดิม)
 *  1) pushAll()  ส่งข้อมูลจากชีตเข้า D1 ใช้ตอนย้ายระบบ รันซ้ำได้ ส่งเฉพาะที่เปลี่ยน
 *  2) doPost()   รับสำเนาทุกการบันทึกจาก D1 ลงแท็บ "สำรอง_..." แท็บเดิมไม่ถูกแก้
 *  3) doPost() ที่มี op: เรียก Gemini และจัดการไฟล์แนบใน Drive แทน Worker (Worker ตรวจผู้ใช้และสิทธิ์มาแล้ว)
 * Script Properties: SYNC_KEY, API_URL (เช่น https://.../sync), SPREADSHEET_ID, GEMINI_API_KEY
 * วางโค้ดใหม่แล้วให้รัน checkServices() หนึ่งครั้งเพื่ออนุญาตสิทธิ์ แล้ว Deploy เวอร์ชันใหม่ใน deployment เดิม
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
    if (req.op) return json_(service_(req));
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw new Error('ชีตไม่ว่าง');
    try { out = { success: true, saved: saveBackup_(req.items) }; } finally { SpreadsheetApp.flush(); lock.releaseLock(); }
  } catch (err) { out = { success: false, message: String(err && err.message || err) }; }
  return json_(out);
}
function json_(out) { return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON); }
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

// ---------- 3) Gemini และไฟล์แนบ ----------
var UPLOAD_FOLDER_ID = '1R__WEisrqbmLu3OKsRbih_yqBX_s_09O', UPLOADER_TAG = 'uploader:', MB = 1024 * 1024;   // โฟลเดอร์ opec-uploads เดิม
var FILE_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
function service_(req) {
  if (req.op === 'ai') return ai_(req);
  try {
    if (!req.folder) return no_('ไม่พบรหัสโรงเรียน');
    if (req.op === 'files.list') return listFiles_(req);
    if (req.op === 'files.get') return getFile_(req);
    if (req.op === 'files.upload') return uploadFile_(req);
    if (req.op === 'files.delete') return deleteFile_(req);
    return no_('ไม่รองรับ ' + req.op);
  } catch (err) {
    var message = String(err && err.message || err);
    console.error(req.op, message);
    if (/auth\/drive|Authorization is required|DriveApp/i.test(message)) return { success: false, code: 'DRIVE_AUTH_REQUIRED', message: 'ระบบยังไม่ได้รับสิทธิ์ Google Drive กรุณาแจ้งผู้ดูแลระบบ' };
    return { success: false, code: 'DRIVE_UPLOAD_ERROR', message: 'เข้าถึงไฟล์หลักฐานไม่สำเร็จ กรุณาลองใหม่' };
  }
}
function no_(message) { return { success: false, message: message }; }

function geminiKey_() {
  var p = PropertiesService.getScriptProperties();
  return String(p.getProperty('GEMINI_API_KEY') || p.getProperty('geminiKey') || '').trim();
}
// ลองทีละรุ่นจนกว่าจะได้คำตอบ ส่ง key ใน header เพื่อไม่ให้ติดไปกับ URL ในข้อความผิดพลาด
function ai_(req) {
  var key = geminiKey_(), last = 'ไม่ได้ระบุรุ่น';
  if (!key) return { success: false, code: 'NO_KEY', message: 'ยังไม่ได้ตั้ง GEMINI_API_KEY' };
  for (var i = 0; i < req.models.length; i++) {
    try {
      var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(req.models[i]) + ':generateContent', {
        method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key }, muteHttpExceptions: true,
        payload: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: req.prompt }] }], generationConfig: { temperature: req.temperature, maxOutputTokens: req.maxOutputTokens } })
      });
      var data = JSON.parse(res.getContentText()), content = data.candidates && data.candidates[0] && data.candidates[0].content;
      var text = ((content && content.parts) || []).filter(function (p) { return !p.thought; }).map(function (p) { return p.text || ''; }).join('');
      if (text) return { success: true, text: text, model: req.models[i] };
      last = req.models[i] + ': ' + (data.error ? data.error.code + ' ' + data.error.message : 'ไม่มีคำตอบ');
    } catch (err) { last = req.models[i] + ': ' + String(err && err.message || err); }
    console.warn('Gemini ' + last);
  }
  return { success: false, code: 'AI_ERROR', message: last.slice(0, 300) };
}

function folder_(name, create) {
  var base = DriveApp.getFolderById(UPLOAD_FOLDER_ID), it = base.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  if (!create) return null;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    it = base.getFoldersByName(name);   // คำขออื่นอาจเพิ่งสร้าง
    return it.hasNext() ? it.next() : base.createFolder(name);
  } finally { lock.releaseLock(); }
}
function eachFile_(name) {
  var folder = folder_(name), it = folder && folder.getFiles(), list = [];
  while (it && it.hasNext()) list.push(it.next());
  return list;
}
// หาเฉพาะในโฟลเดอร์ของโรงเรียนนั้น จึงเข้าถึงไฟล์อื่นใน Drive ไม่ได้
function findFile_(req) { return eachFile_(req.folder).filter(function (f) { return f.getId() === req.id; })[0]; }
function listFiles_(req) {
  var list = eachFile_(req.folder).map(function (f) {
    return { id: f.getId(), name: f.getName(), sizeKb: Math.max(1, Math.round(f.getSize() / 1024)), date: plain_(f.getDateCreated()), mime: f.getMimeType() };
  });
  return { success: true, data: list.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; }) };
}
function getFile_(req) {
  var file = findFile_(req);
  if (!file) return no_('ไม่พบไฟล์นี้ในโฟลเดอร์ของโรงเรียน');
  if (file.getSize() > 20 * MB) return no_('ไฟล์ใหญ่เกิน 20MB กรุณาติดต่อผู้ดูแลระบบ');
  return { success: true, data: { name: file.getName(), mime: file.getMimeType(), data64: Utilities.base64Encode(file.getBlob().getBytes()) } };
}
function uploadFile_(req) {
  var name = String(req.filename || '').trim(), ext = name.split('.').pop().toLowerCase(), data = String(req.data64 || '').replace(/\s+/g, '');
  var mime = String(req.mime || '').toLowerCase().split(';')[0].trim();
  if (!name || !data) return no_('ไม่พบข้อมูลไฟล์');
  if (!FILE_TYPES.hasOwnProperty(ext)) return no_('รองรับเฉพาะ JPG, JPEG, PNG, PDF, Word (.doc/.docx) และ Excel (.xls/.xlsx)');
  if (mime && mime !== 'application/octet-stream' && mime !== FILE_TYPES[ext] && !(ext === 'jpg' && mime === 'image/jpg')) return no_('ชนิดไฟล์ไม่ตรงกับนามสกุล กรุณาเลือกไฟล์ต้นฉบับอีกครั้ง');
  if (data.length > Math.ceil(8 * MB / 3) * 4) return no_('ไฟล์ใหญ่เกิน 8MB');
  if (!/^[A-Za-z0-9+\/]+={0,2}$/.test(data)) return no_('ไฟล์ว่างหรือข้อมูลไฟล์ไม่ถูกต้อง');
  var bytes = Utilities.base64Decode(data);
  if (!bytes.length) return no_('ไฟล์ว่างหรือข้อมูลไฟล์ไม่ถูกต้อง');
  if (bytes.length > 8 * MB) return no_('ไฟล์ใหญ่เกิน 8MB');
  var file = folder_(req.folder, true).createFile(Utilities.newBlob(bytes, FILE_TYPES[ext], name));
  file.setDescription(UPLOADER_TAG + req.user);   // ใช้ตรวจสิทธิ์ตอนลบ
  return { success: true, message: 'อัปโหลด "' + name + '" เรียบร้อยแล้ว', file: { id: file.getId(), name: file.getName() } };
}
function deleteFile_(req) {
  var file = findFile_(req);
  if (!file) return no_('ไม่พบไฟล์นี้ในโฟลเดอร์ของโรงเรียน');
  if (!req.admin && file.getDescription() !== UPLOADER_TAG + req.user) return no_('ลบได้เฉพาะผู้อัปโหลดไฟล์หรือผู้ดูแลระบบ');
  file.setTrashed(true);   // กู้จากถังขยะ Drive ได้ 30 วัน
  return { success: true, message: 'ลบไฟล์เรียบร้อยแล้ว' };
}
/** รันครั้งเดียวหลังวางโค้ด: ขออนุญาตสิทธิ์ และตรวจว่า Drive กับ Gemini ใช้ได้ (สร้างไฟล์ทดสอบแล้วลบทันที) */
function checkServices() {
  var probe = DriveApp.getFolderById(UPLOAD_FOLDER_ID).createFile('ทดสอบสิทธิ์.txt', 'ok');
  probe.setTrashed(true);
  console.log('Drive ใช้ได้');
  ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3-flash', 'gemini-3.1-flash-lite', 'gemini-1.5-flash'].forEach(function (m) {
    var r = ai_({ models: [m], prompt: 'ตอบคำว่า พร้อม', temperature: 0, maxOutputTokens: 200 });
    console.log(m + ': ' + (r.success ? 'ใช้ได้' : r.message));
  });
}
