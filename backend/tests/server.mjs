// เปิด Worker + D1 ในเครื่องด้วยฐานใหม่ทุกครั้ง ไม่แตะ Cloudflare
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { createServer } from 'node:http';
import path from 'node:path';
import { fakeDrive, syncScript } from './old-api.mjs';

const root = new URL('..', import.meta.url).pathname, bin = path.join(root, 'node_modules/.bin/wrangler');
const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', TZ: 'Asia/Bangkok' };
export const SYNC_KEY = 'test-only-'.repeat(4);

export async function start(port = 18787, backupUrl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nited-d1-')), url = `http://127.0.0.1:${port}`;
  execFileSync(bin, ['d1', 'migrations', 'apply', 'nited-core', '--local', '--persist-to', dir], { cwd: root, env, stdio: 'pipe' });
  const child = spawn(bin, ['dev', '--port', String(port), '--inspector-port', String(port + 1000), '--persist-to', dir, '--var', 'SYNC_KEY:' + SYNC_KEY, 'SHEET_BACKUP_URL:' + (backupUrl || '')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = '';
  child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  for (let i = 0; ; i++) {
    try { if ((await fetch(url + '/pondok')).ok) break; } catch { /* ยังไม่พร้อม */ }
    if (i > 120) throw new Error('Worker ไม่เริ่มทำงาน\n' + log);
    await new Promise(r => setTimeout(r, 250));
  }
  const post = async (route, body, headers = {}) => (await fetch(url + '/' + route, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8', ...headers }, body: JSON.stringify(body) })).json();
  return { url, post, sync: body => post('sync', body, { 'X-Sync-Key': SYNC_KEY }), log: () => log,
    sql: q => JSON.parse(execFileSync(bin, ['d1', 'execute', 'nited-core', '--local', '--persist-to', dir, '--json', '--command', q], { cwd: root, env, stdio: ['ignore', 'pipe', 'ignore'] }))[0].results,
    stop() { try { process.kill(-child.pid); } catch { /* ปิดแล้ว */ } fs.rmSync(dir, { recursive: true, force: true }); } };
}

// ชีตจำลองที่รับสำเนาจาก Worker โดยรัน sync.gs ตัวจริง ตั้ง down = true เพื่อจำลองชีตล่ม
// ตอบแบบ Apps Script จริง: POST ได้ 302 แล้วไปอ่านคำตอบด้วย GET
export async function receiver(port, sheets) {
  const state = { down: false, calls: 0, sheets, delay: 0, props: {}, drive: fakeDrive(), asked: [], gemini: () => ({ candidates: [{ content: { parts: [{ text: 'คำตอบ' }] } }] }) }, answers = new Map();
  const gemini = (url, o) => { const q = { url, headers: o.headers, body: JSON.parse(o.payload) }; state.asked.push(q); const r = JSON.stringify(state.gemini(q)); return { getContentText: () => r }; };
  const script = syncScript(sheets, SYNC_KEY, '', { props: state.props, gemini, drive: state.drive });
  const http = createServer((req, res) => {
    if (req.method === 'GET') { res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(answers.get(req.url)); return answers.delete(req.url); }
    const parts = []; req.on('data', d => { parts.push(d); }); req.on('end', async () => {
      state.calls++;
      if (state.down) { res.setHeader('Content-Type', 'text/html'); return res.end('<html>error</html>'); }
      const id = '/echo/' + state.calls;
      answers.set(id, script.doPost({ postData: { contents: Buffer.concat(parts).toString() } }).content);
      if (state.delay) await new Promise(r => setTimeout(r, state.delay));
      res.writeHead(302, { Location: `http://127.0.0.1:${port}${id}` }).end();
    }); });
  await new Promise(r => http.listen(port, '127.0.0.1', r));
  return Object.assign(state, { script, stop: () => http.close() });
}
export const pushSheets = (server, sheets) => JSON.parse(JSON.stringify(syncScript(sheets, SYNC_KEY, server.url + '/sync').pushAll()));
