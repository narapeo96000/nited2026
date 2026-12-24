// Run: node tests/portal_test.cjs (ต้องมี playwright) — ทุก request ถูกจำลอง ไม่เรียกระบบจริง
// SHOTS=<โฟลเดอร์> เพื่อบันทึกภาพหน้าจอ
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const DATA = {
  getStatsPublic: { totalSchools: 100, staff: 2000, students: 30000, totalEval: 7 },
  getStatsPondok: { totalPondok: 63, staff: 300, students: 4000, totalEval: 5 },
  getDashboardStats: { totalSups: 2, supervisedCount: 1, pendingCount: 1, avgScore: '3.00' },
  secondary: { totalSchools: 17, staff: 1000, students: 15000, totalEval: 0, scheduled: 4 },
  getStats: { tkTotal: 676, totalTadika: 3, tkTeachers: { total: 3500 }, tkStudents: { total: 50000 }, totalEval: 3 }
};
(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ colorScheme: 'light' });
  const page = await context.newPage();
  const errors = [];
  let down = [];
  page.on('pageerror', e => errors.push(e.message));
  await context.route('**/*', route => {
    const req = route.request();
    if (req.url() === 'https://portal.test/') return route.fulfill({ contentType: 'text/html', body: html });
    const secondary = req.url() === 'https://nited-sesaonara.narapeo96000.workers.dev/api/stats';
    if (secondary) assert.equal(req.method(), 'GET');
    if (secondary || req.url().startsWith('https://script.google.com/')) {
      const { action } = secondary ? { action: 'secondary' } : req.postDataJSON();
      assert(DATA[action], 'Only public statistics may be requested: ' + action);
      if (down.includes(action)) return route.abort();
      return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ success: true, data: DATA[action] }) });
    }
    return route.fulfill({ contentType: 'text/css', body: '' });
  });
  const settled = () => page.waitForFunction(() => !document.getElementById('reloadBtn').disabled);
  const text = id => page.locator('#' + id).innerText();
  const open = async () => { await page.goto('https://portal.test/'); await settled(); };

  // ไม่มีข้อมูลเลย
  down = Object.keys(DATA);
  await open();
  assert.equal(await text('st_centers'), '—');
  assert.match(await text('statsTime'), /เชื่อมต่อระบบต้นทางไม่ได้/);

  // บางระบบล่ม: ยอดรวมต้องบอกว่ามาจากกี่ระบบ
  down = ['getStatsPondok'];
  await page.locator('#reloadBtn').click(); await settled();
  assert.equal(await text('st_centers'), '793');
  assert.match(await text('st_centers_dtl'), /3 ระบบ/);
  assert.match(await text('statsTime'), /ปอเนาะ/);
  assert.match(await page.locator('[data-row=pondok]').innerText(), /โหลดสถิติไม่ได้/);

  // ครบทุกระบบ แล้วล่มภายหลัง: ใช้ค่าที่บันทึกไว้พร้อมระบุเวลา
  down = [];
  await open();
  assert.deepEqual([await text('st_centers'), await text('st_students'), await text('st_evals')], ['856', '99,000', '17']);
  down = ['getStats'];
  await open();
  assert.equal(await text('st_centers'), '856');
  assert.match(await page.locator('[data-row=tadika]').innerText(), /ข้อมูลที่บันทึกไว้เมื่อ/);

  assert.deepEqual(await page.locator('[data-row=secondary] td').allInnerTexts(), ['17', '1,000', '15,000', '0']);
  assert.match(await page.locator('[data-row=secondary]').innerText(), /HRMS/);

  // การ์ดและลิงก์
  assert.equal(await page.locator('#systemGrid [data-system]').count(), 5);
  const links = await page.locator('#systemGrid a').evaluateAll(a => a.map(x => x.href));
  assert.equal(links.length, 5);
  assert(links.every(h => h.startsWith('https://')));
  assert.equal(await text('st_ready'), '5/5');
  assert.equal(await text('st_pending'), 'เชื่อมต่อครบทุกสังกัด');
  assert.deepEqual(await page.locator('[data-row=primary] td').allInnerTexts(), ['—', '—', '—', '2']);

  // ขนาดหน้าจอ + ธีม + contrast
  down = [];
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => localStorage.setItem('nited-theme', t), theme);
    for (const width of [360, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await open();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Overflow at ' + width);
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `portal-${theme}-${width}.png`), fullPage: true });
    }
    const low = await page.evaluate(() => {
      const rgb = c => c.match(/[\d.]+/g).map(Number);
      const lum = c => { const v = c.slice(0, 3).map(x => x / 255).map(x => (x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)); return v[0] * .2126 + v[1] * .7152 + v[2] * .0722; };
      const bg = el => { for (; el; el = el.parentElement) { const s = getComputedStyle(el); if (s.backgroundImage !== 'none') return null; const c = rgb(s.backgroundColor); if (c.length < 4 || c[3] === 1) return c; } return [255, 255, 255]; };
      return [...document.querySelectorAll('main *, footer *')].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.data.trim())).map(e => {
        const b = bg(e); if (!b) return null;
        const a = lum(rgb(getComputedStyle(e).color)), c = lum(b);
        return { t: e.textContent.trim().slice(0, 30), r: (Math.max(a, c) + .05) / (Math.min(a, c) + .05) };
      }).filter(x => x && x.r < 4.5);
    });
    assert.deepEqual(low, [], 'Low contrast in ' + theme);
  }
  await page.locator('#themeBtn').click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme + localStorage.getItem('nited-theme')), 'lightlight');
  assert.deepEqual(errors, []);
  await browser.close();
  console.log('PASS: totals, partial outage, cached values, links, 360/768/1440, both themes, contrast');
})().catch(e => { console.error(e); process.exit(1); });
