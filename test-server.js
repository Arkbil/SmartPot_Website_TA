const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const port = 20000 + (process.pid % 10000);
const baseUrl = `http://127.0.0.1:${port}`;

async function waitUntilReady(child) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Server berhenti dengan kode ${child.exitCode}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Server tidak siap dalam 4 detik');
}

test('Render web service HTTP contract', async t => {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore'
  });
  t.after(() => child.kill());
  await waitUntilReady(child);

  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /^text\/html/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  const homeBody = await home.text();
  assert.match(homeBody, /Smart Pot/i);
  assert.match(homeBody, /id="connectionStatus" role="status"/);
  assert.match(homeBody, /id="serial-monitor"/);
  assert.match(homeBody, /Jarak lampu 1/);
  assert.match(homeBody, /Jarak lampu 2/);
  assert.match(homeBody, /src="\.\/serial-monitor\.js"/);

  const serial = await fetch(`${baseUrl}/serial-monitor.js`);
  assert.equal(serial.status, 200);
  assert.match(serial.headers.get('content-type'), /^text\/javascript/);
  assert.match(await serial.text(), /Log ESP32 lewat Wi-Fi/);

  const script = await fetch(`${baseUrl}/dashboard.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /^text\/javascript/);
  const scriptBody = await script.text();
  assert.doesNotMatch(scriptBody, /thingspeak/i);
  assert.doesNotMatch(scriptBody, /\bconst\s+supabase\s*=/);
  assert.match(scriptBody, /\bconst\s+supabaseClient\s*=/);

  assert.equal((await fetch(`${baseUrl}/missing`)).status, 404);
  assert.equal((await fetch(`${baseUrl}/`, { method: 'POST' })).status, 405);
});

test('ESP32 status is based on telemetry age and distinguishes a failed fetch', () => {
  const badge = { textContent: '' };
  const script = readFileSync(path.join(__dirname, 'public', 'dashboard.js'), 'utf8');
  const { connectionFromTelemetry, setConnection } = runInNewContext(
    script.replace(/\binit\(\);\s*$/, '({ connectionFromTelemetry, setConnection });'),
    { window: {}, document: { getElementById: () => badge } }
  );
  const latest = { date: new Date('2026-12-02T01:00:00Z') };
  const lastSeen = latest.date.getTime();
  setConnection(connectionFromTelemetry(latest, lastSeen + 19_999));
  assert.match(badge.textContent, /ESP32.*Terhubung/);
  setConnection(connectionFromTelemetry(latest, lastSeen + 20_000));
  assert.match(badge.textContent, /ESP32.*Offline/);
  setConnection(connectionFromTelemetry(undefined));
  assert.match(badge.textContent, /Belum ada data/);
  setConnection('error');
  assert.match(badge.textContent, /Status tidak diketahui/);
});

test('Two-pot telemetry preserves zero, missing sensors and legacy data separately', () => {
  const script = readFileSync(path.join(__dirname, 'public', 'dashboard.js'), 'utf8');
  const { normalizeLog, readingText, csvText } = runInNewContext(
    script.replace(/\binit\(\);\s*$/, '({ normalizeLog, readingText, csvText });'),
    { window: {} }
  );
  const base = { created_at: '2026-12-05T01:00:00Z', status_pompa: false, status_lampu: false,
    pwm_red: 0, pwm_blue: 0, pwm_white: 0, pwm_farred: 0 };
  const old = normalizeLog({ ...base, kelembapan_tanah: 38, jarak_air: 20, tinggi_tanaman: 6 });
  assert.equal(old.pots[0].soil, 38);
  assert.equal(old.pots[0].distance, null);
  assert.equal(old.pots[1].soil, null);
  assert.equal(old.legacyWater, 20);
  assert.equal(old.legacyHeight, 6);
  const fresh = normalizeLog({ ...base, kelembapan_tanah: null, kelembapan_tanah_2: 0,
    suhu_tanah: -2, suhu_tanah_2: 27, intensitas_cahaya: 0, intensitas_cahaya_2: 120,
    jarak_air: null, jarak_lampu_1: 41.25, jarak_lampu_2: null });
  assert.equal(fresh.pots[0].soil, null);
  assert.equal(fresh.pots[0].temperature, -2);
  assert.equal(fresh.pots[0].lux, 0);
  assert.equal(fresh.pots[1].soil, 0);
  assert.equal(fresh.pots[1].temperature, 27);
  assert.equal(fresh.pots[1].lux, 120);
  assert.equal(fresh.pots[0].distance, 41.25);
  assert.equal(fresh.pots[1].distance, null);
  assert.equal(fresh.legacyWater, null);
  assert.equal(readingText(0, 'lux'), '0 lux');
  assert.equal(readingText(null, 'cm'), 'Belum ada data');
  assert.match(csvText([fresh, old]), /"jarak_lampu_1_cm","jarak_lampu_2_cm"/);
  assert.match(csvText([fresh]), /,"0","27","120","41\.25",""/);
});

test('Serial Monitor reads USB text and releases the port on disconnect', async () => {
  const elements = new Map();
  for (const id of ['toggle', 'clear', 'status', 'output']) {
    elements.set(`serial-${id}`, {
      textContent: '', scrollTop: 0, scrollHeight: 0, clientHeight: 0,
      addEventListener(type, callback) { this[type] = callback; }
    });
  }
  let controller;
  let closed = false;
  const port = {
    readable: new ReadableStream({ start(stream) { controller = stream; } }),
    async open(options) { assert.equal(options.baudRate, 115200); },
    async close() {
      assert.equal(this.readable.locked, false);
      closed = true;
    }
  };
  runInNewContext(readFileSync(path.join(__dirname, 'public', 'serial-monitor.js'), 'utf8'), {
    document: { getElementById: id => elements.get(id) },
    window: { isSecureContext: true },
    navigator: { serial: { requestPort: async () => port } },
    TextDecoder
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const toggle = elements.get('serial-toggle');
  const output = elements.get('serial-output');
  toggle.click();
  await tick();
  const bytes = new TextEncoder().encode('✓ [WIFI] Terhubung\n');
  controller.enqueue(bytes.slice(0, 1));
  controller.enqueue(bytes.slice(1));
  await tick();
  assert.equal(output.textContent, '✓ [WIFI] Terhubung\n');
  elements.get('serial-clear').click();
  assert.equal(output.textContent, '');
  toggle.click();
  await tick();
  assert.equal(closed, true);
  assert.equal(toggle.disabled, false);
});

test('Wi-Fi Serial Monitor preserves diagnostic snapshots and clears them on logout', async () => {
  const status = { textContent: '', insertAdjacentHTML() {} };
  const output = { textContent: '', scrollHeight: 400, clientHeight: 180, scrollTop: 0 };
  const firstSnapshot = '[DIAG BOOT] Uptime 0 s\nSuhu Pot B: konversi belum selesai\n' +
    '[DIAG] Uptime 15 s\nUltrasonik B: aktif | ECHO timeout / tidak ada pulsa\n' +
    'POST terakhir: HTTP 201 | suhu_tanah_2=null | jarak_lampu_2=null\n';
  const nextSnapshot = firstSnapshot.replace('Uptime 15 s', 'Uptime 30 s');
  let authChanged;
  let refreshOnInterval;
  let reads = 0;
  const request = {
    select() { return this; }, eq() { return this; }, abortSignal() { return this; },
    async maybeSingle() {
      reads++;
      const content = reads === 1 ? firstSnapshot : nextSnapshot;
      return { data: { logged_at: new Date().toISOString(), content }, error: null };
    }
  };
  runInNewContext(readFileSync(path.join(__dirname, 'public', 'serial-monitor.js'), 'utf8'), {
    document: {
      getElementById: id => id === 'serial-wifi-output' ? output : status,
      addEventListener() {}, hidden: false
    },
    window: { isSecureContext: false }, navigator: {}, setTimeout, AbortSignal,
    setInterval(callback) { refreshOnInterval = callback; },
    supabaseClient: {
      auth: { onAuthStateChange(callback) { authChanged = callback; } },
      from(table) { assert.equal(table, 'smartpot_serial_log'); return request; }
    }
  });
  assert.equal(reads, 0);
  assert.match(status.textContent, /Login/);
  authChanged('SIGNED_IN', { user: { id: 'test-user' } });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(reads, 1);
  assert.equal(output.textContent, firstSnapshot);
  assert.equal(output.scrollTop, output.scrollHeight);
  output.scrollTop = 15;
  await refreshOnInterval();
  assert.equal(output.textContent, nextSnapshot);
  assert.equal(output.scrollTop, 15);
  authChanged('SIGNED_OUT', null);
  assert.equal(output.textContent, '');
  assert.match(status.textContent, /Login/);
});
