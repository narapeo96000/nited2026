// รันโค้ด Apps Script เดิมกับชีตจำลองในหน่วยความจำ ใช้เป็นตัวเทียบคำตอบ
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

export class Sheet {
  constructor(name, rows = []) { this.name = name; this.rows = rows; }
  getName() { return this.name; }
  getLastRow() { return this.rows.length; }
  getLastColumn() { return Math.max(1, ...this.rows.map(r => r.length)); }
  getMaxRows() { return Math.max(this.rows.length, 3); }
  getMaxColumns() { return 26; }
  insertRowsAfter() {}
  insertColumnsAfter() {}
  getDataRange() { return this.getRange(1, 1, Math.max(1, this.rows.length), this.getLastColumn()); }
  static cell(v) { return typeof v === 'string' && v[0] === "'" ? v.slice(1) : v; }
  getRange(row, col, h = 1, w = 1) {
    const sheet = this;
    return {
      getValues: () => Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => (sheet.rows[row - 1 + i] || [])[col - 1 + j] ?? '')),
      getValue() { return this.getValues()[0][0]; },
      setValues(values) {
        values.forEach((r, i) => r.forEach((v, j) => { while (sheet.rows.length < row + i) sheet.rows.push([]); sheet.rows[row - 1 + i][col - 1 + j] = Sheet.cell(v); }));
        return this;
      },
      setValue(v) { return this.setValues([[v]]); }, setNumberFormat() { return this; }
    };
  }
  appendRow(r) { this.rows.push(r.map(Sheet.cell)); }
  deleteRow(n) { this.rows.splice(n - 1, 1); }
}

function gas(files, sheets, props = {}, extra = {}) {
  const cache = new Map(), signed = b => Array.from(b, x => (x > 127 ? x - 256 : x));
  const bytes = v => (typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v.map(x => x & 255)));
  const ctx = vm.createContext({ console: { log() {}, warn() {}, error: console.error }, Date,
    SpreadsheetApp: { flush() {}, openById: () => ({ getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = new Sheet(n)) }) },
    CacheService: { getScriptCache: () => ({ get: k => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), remove: k => cache.delete(k) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ content: t, setMimeType() { return this; } }) },
    Utilities: { DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 }, getUuid: () => crypto.randomUUID(),
      computeDigest: (_, v) => signed(crypto.createHash('sha256').update(bytes(v)).digest()), base64Encode: b => bytes(b).toString('base64'), base64Decode: s => signed(Buffer.from(s, 'base64')),
      newBlob: (s, mime, name) => ({ mime, name, getBytes: () => signed(bytes(s)) }), formatDate: d => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 19).replace('T', ' ') }, ...extra });
  vm.runInContext(files.map(f => fs.readFileSync(f, 'utf8')).join('\n'), ctx);
  return ctx;
}

// Drive จำลอง: โฟลเดอร์ -> ไฟล์
export function fakeDrive() {
  const dirs = new Map(), iter = list => ({ hasNext: () => list.length > 0, next: () => list.shift() });
  const dir = () => { const files = []; return { files, getFiles: () => iter(files.filter(f => !f.trashed)), createFile(blob) {
    const f = { trashed: false, note: null, getId: () => 'f' + f.n, n: crypto.randomUUID(), getName: () => blob.name, getSize: () => blob.getBytes().length, getDateCreated: () => new Date(), getMimeType: () => blob.mime, getBlob: () => blob,
      setDescription(v) { f.note = v; }, getDescription: () => f.note, setTrashed(v) { f.trashed = v; } };
    files.push(f); return f; } }; };
  return { dirs, app: { getFolderById: () => ({ getFoldersByName: n => iter(dirs.has(n) ? [dirs.get(n)] : []), createFolder: n => { dirs.set(n, dir()); return dirs.get(n); } }) } };
}

export function oldApi(folder, sheets, props, extra) {
  const dir = new URL(`../../../${folder}/apps-script/`, import.meta.url);
  if (!fs.existsSync(dir)) return null;
  const ctx = gas(['auth.js', 'รหัส.js'].map(f => new URL(encodeURIComponent(f), dir)), sheets, props, extra);
  return { ctx, call: (action, payload, token) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({ action, payload, token }) } }).content) };
}

// รัน sync/sync.gs ตัวจริง ส่ง HTTP ด้วย curl เพราะ UrlFetchApp ทำงานแบบรอผล
export const syncScript = (sheets, SYNC_KEY, API_URL, { props, gemini, drive } = {}) => gas([new URL('../sync/sync.gs', import.meta.url)], sheets, Object.assign(props || {}, { SYNC_KEY, API_URL, SPREADSHEET_ID: 'x' }), { DriveApp: drive?.app, UrlFetchApp: { fetch: (url, o) => {
  if (url.includes('generativelanguage')) return gemini(url, o);
  const text = execFileSync('curl', ['-sS', '--noproxy', '*', '-X', 'POST', '-H', 'X-Sync-Key: ' + o.headers['X-Sync-Key'], '--data-binary', '@-', url], { input: o.payload, encoding: 'utf8', maxBuffer: 1e8 });
  return { getContentText: () => text };
} } });
