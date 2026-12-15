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
  assert.match(homeBody, /id="history"[^>]*>\s*<article class="[^"]*lg:col-span-2"[^>]*>[^]*?id="heightChart"/);
  assert.ok(homeBody.indexOf('id="heightChart"') < homeBody.indexOf('id="soilChart"'));
  assert.match(homeBody, /id="manualHeightForm"/);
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
  assert.equal(old.pots[0].height, null);
  assert.equal(old.pots[1].height, null);
  const fresh = normalizeLog({ ...base, created_at: '2026-12-05T01:00:05.123Z',
    kelembapan_tanah: null, kelembapan_tanah_2: 0,
    suhu_tanah: -2, suhu_tanah_2: 27, intensitas_cahaya: 0, intensitas_cahaya_2: 120,
    jarak_air: null, jarak_lampu_1: 39.7, jarak_lampu_2: null,
    tinggi_tanaman_1: 0, tinggi_tanaman_2: 12.345 });
  assert.equal(fresh.pots[0].soil, null);
  assert.equal(fresh.pots[0].temperature, -2);
  assert.equal(fresh.pots[0].lux, 0);
  assert.equal(fresh.pots[1].soil, 0);
  assert.equal(fresh.pots[1].temperature, 27);
  assert.equal(fresh.pots[1].lux, 120);
  assert.equal(fresh.pots[0].distance, 39.7);
  assert.equal(fresh.pots[1].distance, null);
  assert.equal(fresh.pots[0].height, 15.3);
  assert.equal(fresh.pots[1].height, null);
  assert.equal(fresh.pots[1].firmwareHeight, 12.345);
  const paired = normalizeLog({ ...base, jarak_lampu_1: 0, jarak_lampu_2: 37.3 });
  assert.equal(paired.pots[0].height, 55);
  assert.equal(paired.pots[1].height, 17.7);
  assert.equal(fresh.legacyWater, null);
  assert.equal(readingText(0, 'lux'), '0 lux');
  assert.equal(readingText(null, 'cm'), 'Belum ada data');
  assert.match(csvText([fresh, old]), /"jarak_lampu_1_cm","jarak_lampu_2_cm"/);
  assert.match(csvText([fresh]), /"tinggi_tanaman_1_cm","tinggi_tanaman_2_cm","id","created_at_iso"/);
  assert.match(csvText([fresh]), /,"0","27","120","39\.7","","15\.3","",""/);
  const [header, latest, oldest] = csvText([fresh, old]).trim().split('\r\n')
    .map(line => line.replace(/^\uFEFF?"|"$/g, '').split('","'));
  const field = (row, name) => row[header.indexOf(name)];
  assert.equal(field(latest, 'perlakuan_pot_a'), 'pembanding_tanpa_far_red');
  assert.equal(field(latest, 'perlakuan_pot_b'), 'perlakuan_dengan_far_red');
  assert.equal(field(latest, 'jeda_dari_log_sebelumnya_detik'), '5.123');
  assert.equal(field(oldest, 'jeda_dari_log_sebelumnya_detik'), '');
  assert.equal(field(latest, 'tinggi_tanaman_1_cm'), '15.3');
  assert.equal(field(latest, 'acuan_sensor_ke_tanah_cm'), '55');
  assert.equal(field(latest, 'tinggi_tanaman_2_firmware_cm'), '12.345');
  assert.equal(field(latest, 'status_tinggi_tanaman_pot_a'), 'ada');
  assert.equal(field(oldest, 'tinggi_tanaman_1_cm'), '');
  assert.equal(field(oldest, 'status_tinggi_tanaman_pot_a'), 'tidak_tersedia');
  assert.equal(field(latest, 'status_jarak_lampu_pot_b'), 'tidak_tersedia');
});

test('Five sensor charts have fixed scales and preserve gaps and elapsed time', () => {
  const script = readFileSync(path.join(__dirname, 'public', 'dashboard.js'), 'utf8');
  const { initCharts, updateCharts, normalizeLog, charts, POLL_SECONDS } = runInNewContext(
    script.replace(/\binit\(\);\s*$/, '({ initCharts, updateCharts, normalizeLog, charts, POLL_SECONDS });'),
    { window: {}, document: { getElementById: id => id }, Chart: class {
      constructor(id, { data, options }) { Object.assign(this, { id, data, options }); }
      update() {}
    } }
  );
  const base = { status_pompa: false, status_lampu: false,
    pwm_red: 0, pwm_blue: 0, pwm_white: 0, pwm_farred: 0 };
  const previous = normalizeLog({ ...base, created_at: '2026-12-05T01:00:00Z' });
  const recent = normalizeLog({ ...base, created_at: '2026-12-05T01:00:13Z', jarak_lampu_1: 60, intensitas_cahaya: 600 });
  initCharts();
  updateCharts([recent, previous]);
  assert.equal(POLL_SECONDS, 2);
  assert.equal(charts.size, 5);
  const maxValues = { soil: 100, temperature: 40, lux: 500, distance: 55, height: 50 };
  for (const [key, chart] of charts) {
    assert.equal(chart.options.scales.y.min, 0);
    assert.equal(chart.options.scales.y.max, maxValues[key]);
    assert.equal(chart.data.datasets[0].spanGaps, false);
    assert.equal(chart.data.datasets[0].data[1].x - chart.data.datasets[0].data[0].x, 13_000);
  }
  assert.equal(charts.get('height').data.datasets[0].data[0].y, null);
  assert.equal(charts.get('height').data.datasets[0].data[1].y, 0);
  assert.equal(charts.get('height').data.datasets[1].data[1].y, null);
  assert.equal(charts.get('lux').data.datasets[0].data[1].y, 600);
});

test('Charts average valid readings per pot in complete 30-second windows', async () => {
  const script = readFileSync(path.join(__dirname, 'public', 'dashboard.js'), 'utf8');
  const queries = [];
  const status = {};
  const now = Date.parse('2026-12-05T01:01:12Z');
  const base = { status_pompa: false, status_lampu: false,
    pwm_red: 0, pwm_blue: 0, pwm_white: 0, pwm_farred: 0 };
  const rows = [
    { id: 4, created_at: '2026-12-05T01:00:58Z', kelembapan_tanah: 60, intensitas_cahaya_2: 30 },
    { id: 3, created_at: '2026-12-05T01:00:34Z', kelembapan_tanah: 0, intensitas_cahaya_2: 0 },
    { id: 2, created_at: '2026-12-05T01:00:30Z', kelembapan_tanah_2: 40 },
    { id: 1, created_at: '2026-12-05T01:00:29Z', kelembapan_tanah: 90 }
  ];
  let nextDelay;
  const { initCharts, refreshCharts, scheduleCharts, charts } = runInNewContext(
    script.replace(/\binit\(\);\s*$/, '({ initCharts, refreshCharts, scheduleCharts, charts });'), {
      window: {}, document: { getElementById: () => status },
      Chart: class {
        constructor(id, { data }) { this.data = data; }
        update() {}
      },
      Date: class extends Date { static now() { return now; } },
      setTimeout(callback, delay) { nextDelay = delay; },
      SUPABASE_URL: 'https://example.test', SUPABASE_PUBLISHABLE_KEY: 'test',
      fetch: async url => {
        queries.push(new URL(url).searchParams);
        return { ok: true, json: async () => queries.length === 1 ? rows.map(row => ({ ...base, ...row })) : [] };
      },
      URLSearchParams, AbortSignal
    }
  );
  initCharts();
  await refreshCharts();
  scheduleCharts();
  assert.equal(nextDelay, 18_000);
  assert.deepEqual(queries[0].getAll('created_at'),
    ['gte.2026-12-05T00:46:00.000Z', 'lt.2026-12-05T01:01:00.000Z']);
  const series = (key, pot) => charts.get(key).data.datasets[pot].data;
  assert.equal(series('soil', 0).length, 30);
  assert.deepEqual(Array.from(series('soil', 0).slice(-3), point => point.y), [null, 90, 30]);
  assert.equal(series('soil', 1).at(-1).y, 40);
  assert.equal(series('lux', 1).at(-1).y, 15);
  assert.equal(series('lux', 0).at(-1).y, null);
  assert.equal(series('soil', 0).at(-1).x, Date.parse('2026-12-05T01:01:00Z'));
  assert.equal(status.textContent, '');
});

test('LED controls synchronize percentages and save experiment profiles in firmware-compatible manual mode', async () => {
  const script = readFileSync(path.join(__dirname, 'public', 'dashboard.js'), 'utf8');
  const elements = new Map();
  const storage = new Map();
  let saves = 0;
  let savedSettings;
  const element = id => {
    if (!elements.has(id)) elements.set(id, { listeners: {},
      addEventListener(event, callback) { this.listeners[event] = callback; } });
    return elements.get(id);
  };
  const controls = runInNewContext(script.replace(/\binit\(\);\s*$/,
    'currentUser = { id: "test" }; ({ bindLedControls, renderControlState, readLedLevels, profileForHst, renderHstProfiles, saveLedSettings, loadLedSettings });'), {
    SUPABASE_URL: 'https://example.test', SUPABASE_PUBLISHABLE_KEY: 'test',
    window: { supabase: { createClient: () => ({ from: () => ({
      upsert(values) { savedSettings = values; return {}; },
      select: () => ({ eq: () => ({ maybeSingle: () => ({ data: savedSettings }) }) })
    }) }) } }, document: { getElementById: element, createElement() {
      return { cells: [], insertCell() { const cell = {}; this.cells.push(cell); return cell; } };
    } },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    clearTimeout() {}, setTimeout() { saves++; }
  });
  controls.bindLedControls();
  controls.renderControlState();
  const red = element('redLevel');
  Object.assign(red, { value: '104', valueAsNumber: 104 });
  red.listeners.change();
  assert.equal(red.value, 100);
  assert.equal(element('redSlider').value, 100);
  assert.equal(controls.readLedLevels().red, 100);
  assert.equal(saves, 1);
  red.value = '';
  red.listeners.change();
  assert.equal(red.value, 100);
  assert.equal(saves, 1);
  element('ledMode').listeners.change({ target: { value: 'hst' } });
  assert.equal(red.disabled, true);
  assert.equal(element('redSlider').disabled, true);
  assert.equal(controls.readLedLevels().red, 100);

  const profileRows = element('hstProfileRows');
  profileRows.replaceChildren = (...rows) => { profileRows.rows = rows; };
  controls.renderHstProfiles();
  assert.deepEqual(profileRows.rows.map(row => row.cells.map(cell => cell.textContent)), [
    ['1–7', 'Bibit', 45, 45, 60, 0, '06.00–18.00'],
    ['8–28', 'Vegetatif', 50, 30, 80, 0, '06.00–20.00'],
    ['29–35', 'Transisi uji', 50, 30, 80, 25, '06.00–20.00'],
    ['≥ 36', 'Panen/perpanjangan', 50, 30, 80, 0, '06.00–18.00']
  ]);
  assert.deepEqual([7, 8, 28, 29, 35, 36].map(hst => controls.profileForHst(hst).from), [1, 8, 8, 29, 29, 36]);
  assert.equal(saves, 2);

  element('ledMode').listeners.change({ target: { value: 'profile' } });
  assert.equal(element('hstProfiles').hidden, true);
  assert.equal(element('experimentProfile').disabled, false);
  await controls.saveLedSettings();
  assert.equal(savedSettings, undefined);
  element('experimentProfile').listeners.change({ target: { value: 'P2' } });
  assert.equal(element('whiteLevel').value, 95);
  assert.equal(element('whiteLevel').disabled, true);
  assert.equal(saves, 3);
  await controls.saveLedSettings();
  assert.equal(savedSettings.mode, 'manual');
  assert.deepEqual([savedSettings.red, savedSettings.blue, savedSettings.white, savedSettings.far_red], [80, 85, 95, 100]);
  await controls.loadLedSettings();
  assert.equal(element('ledMode').value, 'profile');
  assert.equal(element('experimentProfile').value, 'P2');
});

test('CSV converts WIB bounds and paginates independently of the dashboard', async () => {
  const script = readFileSync(path.join(__dirname, 'public', 'dashboard.js'), 'utf8');
  const button = { disabled: false, textContent: 'Ekspor CSV' };
  const presetButton = { disabled: false };
  const status = { textContent: '' };
  const elements = { exportButton: button, exportBeforeReplacement: presetButton,
    plantReplacementTime: { dateTime: '2026-12-14T14:00:00+07:00' },
    exportStatus: status, exportRange: { value: 'custom' },
    exportFrom: { value: '2026-12-11T20:00' }, exportTo: { value: '2026-12-11T21:00' } };
  const row = { created_at: '2026-12-11T13:50:00.123456+00:00', status_pompa: false, status_lampu: false,
    pwm_red: 0, pwm_blue: 0, pwm_white: 0, pwm_farred: 0 };
  const queries = [];
  let downloaded = false;
  let filename;
  const { fetchLogs, exportCsv, csvRange } = runInNewContext(script.replace(/\binit\(\);\s*$/,
    '({ fetchLogs, exportCsv, csvRange });'), {
    window: {}, SUPABASE_URL: 'https://example.test', SUPABASE_PUBLISHABLE_KEY: 'test',
    fetch: async url => {
      const query = new URL(url).searchParams;
      queries.push(query);
      const id = { 2: 6, 3: 5, 5: 6, 6: 1, 9: 6 }[queries.length];
      const records = id ? [{
        ...row, id, created_at: id === 1 ? '2026-12-11T13:47:31.291965+00:00' : row.created_at
      }] : [];
      return { ok: true, json: async () => records };
    },
    document: { getElementById: id => elements[id], createElement: () => ({ click() {
      downloaded = true;
      filename = this.download;
    } }) },
    AbortSignal, Blob, URL, URLSearchParams
  });
  assert.deepEqual([...csvRange('0.25', '', '', Date.parse('2026-12-11T14:15:00Z'))],
    ['2026-12-11T14:00:00.000Z', '2026-12-11T14:15:00.000Z']);
  assert.deepEqual([...csvRange('1', '', '', Date.parse('2026-12-11T14:15:00Z'))],
    ['2026-12-11T13:47:31.000Z', '2026-12-11T14:15:00.000Z']);
  assert.throws(() => csvRange('custom', '2026-12-11T20:00', '2026-12-11T20:30'), /setelah checkpoint/);
  assert.throws(() => csvRange('custom', '2026-12-05T09:00', '2026-12-05T08:00'), /waktu mulai dan akhir/);
  await fetchLogs();
  await exportCsv();
  assert.deepEqual(queries.map(query => query.get('limit')), ['30', '1000', '1000', '1000']);
  assert.equal(queries[0].has('created_at'), false);
  for (const query of queries.slice(1)) {
    assert.deepEqual(query.getAll('created_at'), ['gte.2026-12-11T13:47:31.000Z', 'lt.2026-12-11T14:00:00.000Z']);
  }
  assert.equal(queries[2].get('or'), `(created_at.lt."${row.created_at}",and(created_at.eq."${row.created_at}",id.lt.6))`);
  assert.match(queries[3].get('or'), /id\.lt\.5\)\)$/);
  assert.equal(downloaded, true);
  assert.equal(button.disabled, false);
  assert.equal(status.textContent, '2 log diekspor.');
  elements.exportRange.value = 'all';
  assert.deepEqual([...csvRange('all', '', '', Date.parse('2026-12-11T14:15:00Z'))],
    ['2026-12-11T13:47:31.000Z', '2026-12-11T14:15:00.000Z']);
  downloaded = false;
  await exportCsv();
  assert.equal(downloaded, true);
  assert.equal(status.textContent, '2 log diekspor.');
  assert.equal(queries[4].getAll('created_at').length, 2);
  assert.equal(queries[4].get('created_at'), 'gte.2026-12-11T13:47:31.000Z');
  assert.deepEqual(queries[5].getAll('created_at'), queries[4].getAll('created_at'));
  assert.match(queries[5].get('or'), /id\.lt\.6\)\)$/);
  downloaded = false;
  await exportCsv();
  assert.equal(downloaded, false);
  assert.equal(status.textContent, 'Tidak ada log pada rentang ini.');
  elements.exportRange.value = 'custom';
  await exportCsv(true);
  assert.equal(filename, 'smartpot-logs-sebelum-pergantian-pot-a.csv');
  assert.equal(button.disabled, false);
  assert.equal(presetButton.disabled, false);
  assert.equal(status.textContent, '1 log diekspor.');
  for (const query of queries.slice(8)) {
    assert.deepEqual(query.getAll('created_at'), ['gte.2026-12-11T13:47:31.000Z', 'lt.2026-12-14T07:00:00.000Z']);
  }
});

test('Manual height saves zero for one pot, keeps the other null, and reloads records', async () => {
  const script = readFileSync(path.join(__dirname, 'public', 'dashboard.js'), 'utf8');
  const makeNode = () => ({ children: [], append(node) { this.children.push(node); },
    replaceChildren() { this.children = []; } });
  const elements = {
    manualHeightA: { value: '0' }, manualHeightB: { value: '' },
    manualHeightTime: { value: '2026-12-11T21:20' },
    manualHeightSave: {}, manualHeightStatus: {}, manualHeightRows: makeNode(),
    manualHeightForm: { reset() { elements.manualHeightA.value = ''; } }, manualHeightExport: {}
  };
  let saved;
  let csv;
  let csvReads = 0;
  let filename;
  const client = {
    from(table) {
      assert.equal(table, 'smartpot_manual_height');
      let limit;
      return {
        async insert(payload) { saved = payload; return {}; },
        select() { return this; }, order() { return this; }, lt() { return this; },
        limit(size) { limit = size; return this; },
        then(resolve) {
          const data = limit === 10 || csvReads++ === 0 ? [{ id: 1, ...saved }] : [];
          return resolve({ data });
        }
      };
    }
  };
  const { manualHeightPayload, saveManualHeight, exportManualHeight } = runInNewContext(
    script.replace(/\binit\(\);\s*$/, 'currentUser = {id: "owner"}; ({ manualHeightPayload, saveManualHeight, exportManualHeight });'),
    { window: { supabase: { createClient: () => client } }, SUPABASE_URL: '', SUPABASE_PUBLISHABLE_KEY: '',
      document: { getElementById: id => elements[id], createElement: tag => tag === 'a'
        ? { click() { filename = this.download; } } : makeNode() },
      Blob, URL: { createObjectURL(blob) { csv = blob; return 'blob:test'; }, revokeObjectURL() {} }
    }
  );
  assert.throws(() => manualHeightPayload('2026-12-11T21:20', '', ''), /minimal satu pot/);
  assert.throws(() => manualHeightPayload('2026-12-11T21:20', '-1', ''), /valid/);
  await saveManualHeight({ preventDefault() {} });
  assert.deepEqual({ ...saved }, {
    measured_at: '2026-12-11T14:20:00.000Z', height_a_cm: 0, height_b_cm: null
  });
  assert.equal(elements.manualHeightStatus.textContent, 'Pengukuran manual tersimpan.');
  assert.deepEqual(elements.manualHeightRows.children[0].children.slice(1).map(td => td.textContent), ['0', '—']);
  await exportManualHeight();
  assert.equal(filename, 'smartpot-tinggi-manual.csv');
  assert.match(await csv.text(), /"2026-12-11T14:20:00.000Z","0",""/);
});

test('Serial Monitor reads USB text and releases the port on disconnect', async () => {
  const elements = new Map();
  for (const id of ['toggle', 'clear', 'status', 'output']) {
    elements.set(`serial-${id}`, {
      textContent: '', scrollTop: 0, scrollHeight: 0, clientHeight: 0,
      append(text) { this.textContent += text; },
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
  const older = { addEventListener() {} };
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
      getElementById: id => ({ 'serial-wifi-output': output, 'serial-wifi-older': older })[id] || status,
      addEventListener() {}, hidden: false
    },
    window: { isSecureContext: false }, navigator: {}, setTimeout, AbortSignal,
    setInterval(callback) { refreshOnInterval = callback; },
    supabaseClient: {
      auth: { onAuthStateChange(callback) { authChanged = callback; } },
      from(table) {
        if (table === 'smartpot_serial_history') return {
          select() { return this; }, order() { return this; }, limit() { return this; },
          abortSignal() { return Promise.resolve({ error: { code: 'PGRST205' } }); }
        };
        assert.equal(table, 'smartpot_serial_log');
        return request;
      }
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

test('Wi-Fi Serial Monitor loads earlier batches and appends all new raw text', async () => {
  const status = { textContent: '', insertAdjacentHTML() {} };
  const output = { textContent: '', scrollHeight: 400, clientHeight: 180, scrollTop: 0,
    append(text) { this.textContent += text; }, prepend(text) { this.textContent = text + this.textContent; } };
  const older = { addEventListener(_, callback) { this.click = callback; } };
  let authChanged;
  let refresh;
  const queries = [];
  const batch = id => ({ id, logged_at: new Date().toISOString(), content: `[${id}] raw\n` });
  runInNewContext(readFileSync(path.join(__dirname, 'public', 'serial-monitor.js'), 'utf8'), {
    document: {
      getElementById: id => ({ 'serial-wifi-output': output, 'serial-wifi-older': older })[id] || status,
      addEventListener() {}, hidden: false
    },
    window: { isSecureContext: false }, navigator: {}, setTimeout, AbortSignal,
    setInterval(callback) { refresh = callback; },
    supabaseClient: {
      auth: { onAuthStateChange(callback) { authChanged = callback; } },
      from(table) {
        assert.equal(table, 'smartpot_serial_history');
        const query = {};
        return {
          select() { return this; }, limit() { return this; },
          order(_, options) { query.ascending = options.ascending; return this; },
          lt(_, id) { query.before = id; return this; },
          gt(_, id) { query.after = id; return this; },
          async abortSignal() {
            queries.push(query);
            const data = query.before ? [batch(1)] : query.after ? [batch(52), batch(53)]
              : Array.from({ length: 50 }, (_, index) => batch(51 - index));
            return { data, error: null };
          }
        };
      }
    }
  });
  authChanged('SIGNED_IN', { user: { id: 'test-user' } });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(older.hidden, false);
  assert.match(output.textContent, /^\[2\] raw\n/);
  await refresh();
  await older.click();
  assert.deepEqual(queries.map(({ ascending, before, after }) => [ascending, before, after]),
    [[false, undefined, undefined], [true, undefined, 51], [false, 2, undefined]]);
  assert.equal(output.textContent, Array.from({ length: 53 }, (_, index) => batch(index + 1).content).join(''));
  assert.equal(older.hidden, true);
  authChanged('SIGNED_OUT', null);
  assert.equal(output.textContent, '');
});
