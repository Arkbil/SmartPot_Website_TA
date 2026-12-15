const THEME_KEY = 'smartPotTheme';
const LED_KEY = 'smartPotLedLevels';
const DEFAULT_LED_LEVELS = { red: 70, blue: 55, white: 80, farRed: 25 };
const TANK_HEIGHT_CM = 30;
const SENSOR_TO_SOIL_CM = 55;
const POLL_SECONDS = 2;
const HISTORY_LIMIT = 30;
const CHART_WINDOW_MS = 30_000;
const CHART_WINDOW_COUNT = 30;
const LOG_PAGE_SIZE = 1_000;
const CSV_CHECKPOINT = '2026-12-11T20:47:31+07:00';
const HST_PROFILES = [
  { from: 1, phase: 'Bibit', red: 45, blue: 45, white: 60, farRed: 0, schedule: '06.00–18.00' },
  { from: 8, phase: 'Vegetatif', red: 50, blue: 30, white: 80, farRed: 0, schedule: '06.00–20.00' },
  { from: 29, phase: 'Transisi uji', red: 50, blue: 30, white: 80, farRed: 25, schedule: '06.00–20.00' },
  { from: 36, phase: 'Panen/perpanjangan', red: 50, blue: 30, white: 80, farRed: 0, schedule: '06.00–18.00' }
];
const EXPERIMENT_PROFILES = [
  { id: 'P1', days: '1–5', age: '15–19 hari', red: 75, blue: 80, white: 85, farRed: 100 },
  { id: 'P2', days: '6–10', age: '20–24 hari', red: 80, blue: 85, white: 95, farRed: 100 },
  { id: 'P3', days: '11–14', age: '25–28 hari', red: 90, blue: 95, white: 100, farRed: 100 }
];
const ESP32_STALE_MS = 20_000; // Firmware biasanya mengirim data setiap 5 detik.
const TELEMETRY_FETCH_TIMEOUT_MS = 8_000;
const $ = id => document.getElementById(id);
const supabaseClient = window.supabase?.createClient
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY)
  : null;
const timeFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit'
});
const chartFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit'
});
const wibDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit'
});

const charts = new Map();
let busy = false, exporting = false, seconds = POLL_SECONDS, currentUser = null;
let chartsBusy = false;
let ledSaveTimer, ledSaveInFlight = false, ledSavePending = false;
let controlMode = 'manual', plantingDate = '', selectedProfile = '';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const optionalNumber = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
function measured(value, min, max = Infinity) {
  const number = optionalNumber(value);
  return number !== null && number >= min && number <= max ? number : null;
}
const waterPercent = distance => distance === null ? null : clamp(((TANK_HEIGHT_CM - distance) / TANK_HEIGHT_CM) * 100, 0, 100);
const readingText = (value, unit) => value == null ? 'Belum ada data'
  : `${value.toLocaleString('id-ID', { maximumFractionDigits: 1 })} ${unit}`;
const POT_READINGS = [
  ['soil', '%', 'soilChart', 100],
  ['temperature', '°C', 'temperatureChart', 40],
  ['lux', 'lux', 'luxChart', 500],
  ['distance', 'cm', 'lampChart', SENSOR_TO_SOIL_CM],
  ['height', 'cm', 'heightChart', 50]
];

function wibToday() {
  const parts = Object.fromEntries(wibDateFormatter.formatToParts(new Date())
    .filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function hstFromDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
  const start = Date.parse(`${date}T00:00:00Z`);
  const today = Date.parse(`${wibToday()}T00:00:00Z`);
  if (!Number.isFinite(start) || start > today) return null;
  return Math.floor((today - start) / 86400000) + 1;
}
function profileForHst(hst) {
  return HST_PROFILES.findLast(profile => hst >= profile.from) ?? HST_PROFILES[0];
}

function renderHstProfiles() {
  const rows = HST_PROFILES.map((profile, index) => {
    const next = HST_PROFILES[index + 1];
    const range = next ? `${profile.from}–${next.from - 1}` : `≥ ${profile.from}`;
    const row = document.createElement('tr');
    for (const value of [range, profile.phase, profile.red, profile.blue, profile.white, profile.farRed, profile.schedule]) {
      const cell = row.insertCell();
      cell.className = 'whitespace-nowrap border-t border-slate-200 px-2 py-2 dark:border-slate-700';
      cell.textContent = value;
    }
    return row;
  });
  $('hstProfileRows').replaceChildren(...rows);
}

function renderExperimentProfiles() {
  const rows = EXPERIMENT_PROFILES.map(profile => {
    const row = document.createElement('tr');
    for (const value of [profile.id, profile.days, profile.age, profile.red, profile.blue, profile.white, profile.farRed]) {
      const cell = row.insertCell();
      cell.className = 'whitespace-nowrap px-2 py-2';
      cell.textContent = value;
    }
    return row;
  });
  $('experimentProfileRows').replaceChildren(...rows);
}

function normalizeLog(row) {
  const pwm = ['pwm_red', 'pwm_blue', 'pwm_white', 'pwm_farred'].map(key => row[key]);
  const date = new Date(row.created_at);
  if (typeof row.created_at !== 'string' || Number.isNaN(date.getTime()) ||
      !pwm.every(value => Number.isInteger(value) && value >= 0 && value <= 255) ||
      typeof row.status_pompa !== 'boolean' || typeof row.status_lampu !== 'boolean') {
    throw new Error('Ada log sensor dengan format tidak valid.');
  }
  const legacyWater = measured(row.jarak_air, 0);
  const pots = ['', '_2'].map((suffix, i) => {
    const distance = measured(row[`jarak_lampu_${i + 1}`], i === 0 ? 0 : 2, 400);
    return {
      soil: measured(row[`kelembapan_tanah${suffix}`], 0, 100),
      temperature: measured(row[`suhu_tanah${suffix}`], -55, 125),
      lux: measured(row[`intensitas_cahaya${suffix}`], 0),
      distance,
      height: distance === null ? null : Number(Math.max(0, SENSOR_TO_SOIL_CM - distance).toFixed(3)),
      firmwareHeight: measured(row[`tinggi_tanaman_${i + 1}`], 0)
    };
  });
  return {
    id: row.id, date, timestamp: row.created_at, pots,
    pump: row.status_pompa, lamp: row.status_lampu, pwm,
    legacyHeight: measured(row.tinggi_tanaman, 0),
    legacyWater,
    legacyCanopy: ['tengah', 'depan', 'belakang', 'kiri', 'kanan']
      .map(position => measured(row[`jarak_tajuk_${position}`], 0)),
    hst: Number.isInteger(row.hst) ? row.hst : null,
    phase: typeof row.fase_tanaman === 'string' ? row.fase_tanaman : '-',
    ledMode: typeof row.mode_led === 'string' ? row.mode_led : '-'
  };
}

function refreshIcons() { if (window.lucide?.createIcons) window.lucide.createIcons(); }
function readLedLevels() {
  try { return { ...DEFAULT_LED_LEVELS, ...JSON.parse(localStorage.getItem(LED_KEY) || '{}') }; }
  catch { return { ...DEFAULT_LED_LEVELS }; }
}
function renderLedControls(levels = readLedLevels()) {
  for (const channel of Object.keys(DEFAULT_LED_LEVELS)) {
    const value = clamp(Number(levels[channel]) || 0, 0, 100);
    $(`${channel}Slider`).value = value;
    $(`${channel}Level`).value = value;
  }
}
function renderControlState() {
  $('ledMode').value = controlMode;
  $('plantingDate').value = plantingDate;
  $('hstProfiles').hidden = controlMode !== 'hst';
  $('experimentProfilePicker').hidden = controlMode !== 'profile';
  $('experimentProfile').value = selectedProfile;
  const hst = hstFromDate(plantingDate);
  if (controlMode === 'hst' && hst) {
    const profile = profileForHst(hst);
    renderLedControls(profile);
    $('profileSummary').textContent = `HST ${hst} Â· ${profile.phase} Â· R/B/W/FR ${profile.red}/${profile.blue}/${profile.white}/${profile.farRed}% Â· ${profile.schedule} WIB`;
  } else {
    renderLedControls(readLedLevels());
    $('profileSummary').textContent = controlMode === 'hst'
      ? 'Tanggal tanam belum valid.' : 'Mode manual — mengikuti slider.';
    if (controlMode === 'profile') {
      $('profileSummary').textContent = selectedProfile
        ? `Profil dipilih · ${selectedProfile}` : 'Pilih P1, P2, atau P3 untuk menerapkan setelan.';
    }
  }
  const enabled = Boolean(currentUser);
  $('ledMode').disabled = !enabled;
  $('plantingDate').disabled = !enabled || controlMode !== 'hst';
  $('experimentProfile').disabled = !enabled || controlMode !== 'profile';
  for (const channel of Object.keys(DEFAULT_LED_LEVELS)) {
    $(`${channel}Slider`).disabled = !enabled || controlMode !== 'manual';
    $(`${channel}Level`).disabled = !enabled || controlMode !== 'manual';
  }
}
function setLedAccess(user) {
  const enabled = Boolean(user);
  const status = $('ledStorageStatus');
  status.className = `inline-flex w-fit items-center gap-2 rounded-full px-3 py-1.5 text-sm font-bold ${enabled ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`;
  status.textContent = enabled ? 'Tersimpan di Supabase' : 'Login untuk kontrol';
  $('authButton').textContent = enabled ? 'Logout' : 'Login admin';
  renderControlState();
}
function requireSupabase() {
  if (!supabaseClient) throw new Error('Supabase SDK belum termuat. Cek koneksi internet.');
  return supabaseClient;
}
async function loadLedSettings() {
  if (!currentUser) return;
  const { data, error } = await requireSupabase().from('led_settings')
    .select('red,blue,white,far_red,mode,planting_date').eq('user_id', currentUser.id).maybeSingle();
  if (error) throw error;
  const levels = data ? { red: data.red, blue: data.blue, white: data.white, farRed: data.far_red }
    : { ...DEFAULT_LED_LEVELS };
  controlMode = data?.mode === 'hst' ? 'hst' : 'manual';
  const storedProfile = localStorage.getItem(`smartPotExperimentProfile:${currentUser.id}`);
  const profile = EXPERIMENT_PROFILES.find(candidate => candidate.id === storedProfile);
  selectedProfile = '';
  if (data && controlMode === 'manual' && profile &&
      Object.keys(DEFAULT_LED_LEVELS).every(channel => Number(levels[channel]) === profile[channel])) {
    selectedProfile = profile.id;
    controlMode = 'profile';
  }
  plantingDate = data?.planting_date || '';
  localStorage.setItem(LED_KEY, JSON.stringify(levels));
  renderControlState();
}
async function saveLedSettings() {
  if (!currentUser) return;
  if (controlMode === 'profile' && !selectedProfile) return;
  if (ledSaveInFlight) { ledSavePending = true; return; }
  ledSaveInFlight = true;
  try {
    do {
      ledSavePending = false;
      if (controlMode === 'profile' && !selectedProfile) break;
      const levels = readLedLevels();
      const profileKey = `smartPotExperimentProfile:${currentUser.id}`;
      const profileId = controlMode === 'profile' ? selectedProfile : '';
      const { error } = await requireSupabase().from('led_settings').upsert({
        user_id: currentUser.id, red: levels.red, blue: levels.blue,
        white: levels.white, far_red: levels.farRed, mode: controlMode === 'hst' ? 'hst' : 'manual',
        planting_date: plantingDate || null, updated_at: new Date().toISOString()
      });
      if (error) { alertUser(`Gagal menyimpan kontrol LED: ${error.message}`); break; }
      localStorage.setItem(profileKey, profileId);
    } while (ledSavePending && currentUser);
  } catch (error) { alertUser(`Gagal menyimpan LED: ${error.message}`); }
  finally { ledSaveInFlight = false; }
}
function queueLedSave(delay = 350) {
  clearTimeout(ledSaveTimer);
  ledSaveTimer = setTimeout(saveLedSettings, delay);
}
function bindLedControls() {
  for (const channel of Object.keys(DEFAULT_LED_LEVELS)) {
    const slider = $(`${channel}Slider`);
    const number = $(`${channel}Level`);
    function commit(value) {
      const levels = readLedLevels();
      levels[channel] = value;
      localStorage.setItem(LED_KEY, JSON.stringify(levels));
      slider.value = number.value = value;
      queueLedSave();
    }
    slider.addEventListener('input', () => commit(Number(slider.value)));
    number.addEventListener('change', () => {
      if (number.value === '' || !Number.isFinite(number.valueAsNumber)) {
        number.value = slider.value;
        return;
      }
      commit(clamp(Math.round(number.valueAsNumber), 0, 100));
    });
    number.addEventListener('keydown', event => {
      if (event.key === 'Enter') number.blur();
    });
  }
  $('ledMode').addEventListener('change', event => {
    controlMode = event.target.value;
    selectedProfile = '';
    if (controlMode === 'profile') $('experimentProfiles').open = true;
    if (controlMode === 'hst' && !plantingDate) plantingDate = wibToday();
    renderControlState();
    if (controlMode !== 'profile') queueLedSave(0);
  });
  $('experimentProfile').addEventListener('change', event => {
    if (!currentUser || controlMode !== 'profile') return;
    const profile = EXPERIMENT_PROFILES.find(candidate => candidate.id === event.target.value);
    if (!profile) return;
    selectedProfile = profile.id;
    const { red, blue, white, farRed } = profile;
    localStorage.setItem(LED_KEY, JSON.stringify({ red, blue, white, farRed }));
    renderControlState();
    queueLedSave(0);
  });
  $('plantingDate').addEventListener('change', event => {
    plantingDate = event.target.value;
    renderControlState();
    queueLedSave(0);
  });
}

function alertUser(message) {
  const box = $('alert');
  box.textContent = message;
  box.className = 'mb-6 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300';
}
function clearAlert() { $('alert').className = 'mb-6 hidden'; }
function setConnection(state) {
  const el = $('connectionStatus');
  const labels = {
    online: 'ESP32 · Terhubung',
    stale: 'ESP32 · Offline',
    empty: 'ESP32 · Belum ada data',
    error: 'ESP32 · Status tidak diketahui'
  };
  if (el.textContent === labels[state]) return;
  const color = state === 'online' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
    : state === 'stale' ? 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300'
    : state === 'error' ? 'bg-amber-100 text-amber-900 dark:bg-amber-500/15 dark:text-amber-300'
    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
  el.textContent = labels[state];
  el.className = `inline-flex items-center rounded-full px-3 py-1.5 text-sm font-semibold ${color}`;
}
function connectionFromTelemetry(latest, now = Date.now()) {
  if (!latest) return 'empty';
  return now - latest.date.getTime() >= ESP32_STALE_MS ? 'stale' : 'online';
}
function renderCards(latest) {
  for (let i = 0; i < 2; i++) {
    for (const [key, unit] of POT_READINGS) {
      $(`${key}Value${i + 1}`).textContent = readingText(latest?.pots[i][key], unit);
    }
  }
  $('pumpStatus').textContent = latest ? (latest.pump ? 'ON' : 'OFF') : 'Belum ada data';
  $('pumpText').textContent = latest ? 'Status pada telemetri terakhir.' : 'Menunggu telemetri.';
  $('lastUpdated').textContent = latest
    ? `Telemetri ESP32 terakhir: ${timeFormatter.format(latest.date)} WIB`
    : 'Telemetri ESP32 terakhir: belum tersedia.';
}
function initCharts() {
  for (const [key, unit, id, max] of POT_READINGS) {
    const chart = new Chart($(id), {
      type: 'line',
      data: { labels: [], datasets: [
        { label: 'Pot A', borderColor: '#10b981', data: [], spanGaps: false, pointRadius: 2 },
        { label: 'Pot B', borderColor: '#a78bfa', data: [], spanGaps: false, pointRadius: 2 }
      ] },
      options: { responsive: true, maintainAspectRatio: false,
        plugins: { tooltip: { callbacks: {
          title: items => chartFormatter.format(items[0].parsed.x),
          label: ctx => `${ctx.dataset.label}: ${readingText(ctx.parsed.y, unit)}`
        } } },
        scales: {
          x: { type: 'linear', ticks: { maxTicksLimit: 6, callback: value => chartFormatter.format(value) } },
          y: { min: 0, max, title: { display: true, text: unit } }
        } }
    });
    charts.set(key, chart);
  }
}
function updateCharts(rows) {
  const chronological = [...rows].reverse();
  for (const [key, chart] of charts) {
    chart.data.datasets.forEach((series, i) => {
      series.data = chronological.map(row => ({ x: row.date.getTime(), y: row.pots[i][key] }));
    });
    chart.update('none');
  }
}
function averageChartRows(rows, end) {
  const start = end - CHART_WINDOW_COUNT * CHART_WINDOW_MS;
  const windows = Array.from({ length: CHART_WINDOW_COUNT }, () =>
    [0, 1].map(() => Object.fromEntries(POT_READINGS.map(([key]) => [key, { sum: 0, count: 0 }]))));
  for (const row of rows) {
    const readings = windows[Math.floor((row.date.getTime() - start) / CHART_WINDOW_MS)];
    if (!readings) continue;
    row.pots.forEach((pot, index) => {
      for (const [key] of POT_READINGS) {
        if (pot[key] === null) continue;
        readings[index][key].sum += pot[key];
        readings[index][key].count++;
      }
    });
  }
  return windows.map((pots, index) => ({
    date: new Date(start + (index + 1) * CHART_WINDOW_MS),
    pots: pots.map(pot => Object.fromEntries(Object.entries(pot).map(([key, { sum, count }]) =>
      [key, count ? sum / count : null])))
  })).reverse();
}
async function refreshCharts() {
  if (!charts.size || chartsBusy) return;
  chartsBusy = true;
  const end = Math.floor(Date.now() / CHART_WINDOW_MS) * CHART_WINDOW_MS;
  try {
    const range = [end - CHART_WINDOW_COUNT * CHART_WINDOW_MS, end].map(ms => new Date(ms).toISOString());
    const rows = await fetchLogRange(range);
    updateCharts(averageChartRows(rows, end));
    $('chartStatus').textContent = rows.length ? '' : 'Belum ada log dalam 15 menit terakhir.';
  } catch (error) {
    $('chartStatus').textContent = `Gagal memperbarui tren: ${error.message}`;
  } finally {
    chartsBusy = false;
  }
}
function scheduleCharts() {
  setTimeout(() => {
    refreshCharts();
    scheduleCharts();
  }, CHART_WINDOW_MS - Date.now() % CHART_WINDOW_MS);
}
function renderTable(rows) {
  const body = $('historyBody');
  body.replaceChildren();
  if (!rows.length) {
    const cell = document.createElement('td'); cell.colSpan = 16;
    cell.className = 'px-4 py-8 text-center text-slate-500'; cell.textContent = 'Belum ada log sensor.';
    const tr = document.createElement('tr'); tr.append(cell); body.append(tr); return;
  }
  for (const row of rows) {
    const values = [timeFormatter.format(row.date),
      ...row.pots.flatMap(pot => POT_READINGS.map(([key, unit]) => readingText(pot[key], unit))),
      row.hst ? `${row.hst} / ${row.phase}` : row.phase,
      row.pump ? 'ON' : 'OFF', row.pwm.join('/'),
      readingText(row.legacyWater, 'cm'), readingText(row.legacyHeight, 'cm')];
    const tr = document.createElement('tr'); tr.className = 'border-t border-slate-100 dark:border-slate-800';
    for (const value of values) {
      const td = document.createElement('td'); td.className = 'whitespace-nowrap px-4 py-3';
      td.textContent = value; tr.append(td);
    }
    body.append(tr);
  }
}
function csvCell(value) { return `"${String(value ?? '').replaceAll('"', '""')}"`; }
function csvText(rows) {
  const statusColumns = ['kelembapan', 'suhu', 'lux', 'jarak_lampu', 'tinggi_tanaman'];
  const header = ['created_at_wib', 'kelembapan_tanah', 'suhu_tanah_c', 'lux', 'tinggi_tanaman_cm',
    'tajuk_tengah_cm', 'tajuk_depan_cm', 'tajuk_belakang_cm', 'tajuk_kiri_cm', 'tajuk_kanan_cm',
    'jarak_air_cm', 'level_air_persen', 'hst', 'fase', 'mode_led', 'status_pompa', 'status_lampu',
    'pwm_red', 'pwm_blue', 'pwm_white', 'pwm_farred',
    'kelembapan_tanah_2', 'suhu_tanah_2_c', 'lux_2', 'jarak_lampu_1_cm', 'jarak_lampu_2_cm',
    'tinggi_tanaman_1_cm', 'tinggi_tanaman_2_cm', 'id', 'created_at_iso',
    'perlakuan_pot_a', 'perlakuan_pot_b', 'jeda_dari_log_sebelumnya_detik',
    ...['a', 'b'].flatMap(pot => statusColumns.map(metric => `status_${metric}_pot_${pot}`)),
    'acuan_sensor_ke_tanah_cm', 'tinggi_tanaman_1_firmware_cm', 'tinggi_tanaman_2_firmware_cm'];
  const lines = rows.map((row, index) => [timeFormatter.format(row.date),
    row.pots[0].soil, row.pots[0].temperature, row.pots[0].lux, row.legacyHeight, ...row.legacyCanopy,
    row.legacyWater, waterPercent(row.legacyWater)?.toFixed(1), row.hst, row.phase, row.ledMode,
    row.pump, row.lamp, ...row.pwm, row.pots[1].soil, row.pots[1].temperature, row.pots[1].lux,
    row.pots[0].distance, row.pots[1].distance, row.pots[0].height, row.pots[1].height,
    row.id, row.timestamp, 'pembanding_tanpa_far_red', 'perlakuan_dengan_far_red',
    rows[index + 1] ? (row.date - rows[index + 1].date) / 1000 : null,
    ...row.pots.flatMap(pot => POT_READINGS.map(([key]) => pot[key] === null ? 'tidak_tersedia' : 'ada')),
    SENSOR_TO_SOIL_CM, ...row.pots.map(pot => pot.firmwareHeight)
  ].map(csvCell).join(','));
  return '\uFEFF' + [header.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
}
function csvRange(selection, from, to, now = Date.now()) {
  const checkpoint = Date.parse(CSV_CHECKPOINT);
  const custom = selection === 'custom';
  const start = selection === 'all' ? checkpoint
    : custom ? Date.parse(`${from}+07:00`) : now - Number(selection) * 3_600_000;
  const end = custom ? Date.parse(`${to}+07:00`) : now;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    throw new Error('Pilih waktu mulai dan akhir yang valid. Waktu akhir harus setelah waktu mulai.');
  }
  if (end <= checkpoint) throw new Error('Pilih waktu akhir setelah checkpoint eksperimen.');
  return [new Date(Math.max(start, checkpoint)).toISOString(), new Date(end).toISOString()];
}
async function fetchLogRange([from, to], reportCount) {
  const rows = [];
  let cursor;
  for (;;) {
    const query = new URLSearchParams();
    query.append('created_at', `gte.${from}`);
    query.append('created_at', `lt.${to}`);
    if (cursor) {
      const timestamp = JSON.stringify(cursor.timestamp);
      query.set('or', `(created_at.lt.${timestamp},and(created_at.eq.${timestamp},id.lt.${cursor.id}))`);
    }
    const page = await fetchLogs(LOG_PAGE_SIZE, query);
    if (!page.length) return rows;
    const next = page.at(-1);
    if (!/^\d+$/.test(String(next.id)) || (cursor && next.id === cursor.id)) {
      throw new Error('Urutan log Supabase tidak valid.');
    }
    rows.push(...page);
    cursor = next;
    reportCount?.(rows.length);
  }
}
async function exportCsv(beforeReplacement = false) {
  if (exporting) return;
  exporting = true;
  const button = $('exportButton');
  const presetButton = $('exportBeforeReplacement');
  const status = $('exportStatus');
  button.disabled = presetButton.disabled = true;
  status.textContent = 'Mengambil log…';
  try {
    const range = beforeReplacement
      ? csvRange('all', '', '', Date.parse($('plantReplacementTime').dateTime))
      : csvRange($('exportRange').value, $('exportFrom').value, $('exportTo').value);
    const rows = await fetchLogRange(range, count => { status.textContent = `Mengambil log… ${count} baris.`; });
    if (!rows.length) { status.textContent = 'Tidak ada log pada rentang ini.'; return; }
    downloadCsv(beforeReplacement ? 'smartpot-logs-sebelum-pergantian-pot-a.csv' : 'smartpot-logs.csv', csvText(rows));
    status.textContent = `${rows.length} log diekspor.`;
  } catch (error) {
    status.textContent = `Gagal mengekspor CSV: ${error.message}`;
  } finally {
    exporting = false;
    button.disabled = presetButton.disabled = false;
  }
}
function downloadCsv(filename, text) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
  URL.revokeObjectURL(url);
}
function manualHeightPayload(time, potA, potB) {
  const measuredAt = Date.parse(`${time}+07:00`);
  const heights = [potA, potB].map(value => value === '' ? null : Number(value));
  if (!Number.isFinite(measuredAt)) throw new Error('Isi waktu pengukuran.');
  if (heights.every(value => value === null)) throw new Error('Isi tinggi minimal satu pot.');
  if (heights.some(value => value !== null && measured(value, 0, 9999.99) === null)) {
    throw new Error('Masukkan tinggi yang valid dalam cm.');
  }
  return { measured_at: new Date(measuredAt).toISOString(), height_a_cm: heights[0], height_b_cm: heights[1] };
}
function manualHeightQuery() {
  return requireSupabase().from('smartpot_manual_height').select('id,measured_at,height_a_cm,height_b_cm');
}
function manualHeightError(error) {
  return ['42P01', 'PGRST205'].includes(error.code)
    ? 'Tabel pengukuran manual belum disiapkan. Jalankan supabase-manual-height.sql.'
    : error.message;
}
function resetManualHeightTime() {
  $('manualHeightTime').value = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 16);
}
async function loadManualHeights() {
  const user = currentUser;
  const { data, error } = await manualHeightQuery()
    .order('measured_at', { ascending: false }).order('id', { ascending: false }).limit(10);
  if (user !== currentUser) return;
  if (error) throw error;
  const body = $('manualHeightRows');
  body.replaceChildren();
  for (const row of data) {
    const tr = document.createElement('tr');
    tr.className = 'border-t border-slate-200 dark:border-slate-800';
    for (const value of [timeFormatter.format(new Date(row.measured_at)), row.height_a_cm, row.height_b_cm]) {
      const td = document.createElement('td');
      td.className = 'whitespace-nowrap py-2 pr-3';
      td.textContent = typeof value === 'number' ? value.toLocaleString('id-ID', { maximumFractionDigits: 2 }) : value ?? '—';
      tr.append(td);
    }
    body.append(tr);
  }
}
async function saveManualHeight(event) {
  event.preventDefault();
  const user = currentUser;
  const button = $('manualHeightSave');
  const status = $('manualHeightStatus');
  if (!user || button.disabled) return;
  button.disabled = true;
  try {
    const payload = manualHeightPayload($('manualHeightTime').value, $('manualHeightA').value, $('manualHeightB').value);
    const { error } = await requireSupabase().from('smartpot_manual_height').insert(payload);
    if (user !== currentUser) return;
    if (error) throw error;
    $('manualHeightForm').reset();
    resetManualHeightTime();
    status.textContent = 'Pengukuran manual tersimpan.';
    try { await loadManualHeights(); }
    catch { if (user === currentUser) status.textContent += ' Riwayat gagal dimuat ulang.'; }
  } catch (error) {
    if (user === currentUser) status.textContent = manualHeightError(error);
  } finally {
    button.disabled = false;
  }
}
async function exportManualHeight() {
  const user = currentUser;
  const button = $('manualHeightExport');
  const status = $('manualHeightStatus');
  if (!user || button.disabled) return;
  button.disabled = true;
  try {
    const lines = ['id,waktu_ukur_wib,waktu_ukur_iso,tinggi_manual_pot_a_cm,tinggi_manual_pot_b_cm'];
    let before;
    for (;;) {
      let query = manualHeightQuery().order('id', { ascending: false }).limit(LOG_PAGE_SIZE);
      if (before !== undefined) query = query.lt('id', before);
      const { data, error } = await query;
      if (user !== currentUser) return;
      if (error) throw error;
      if (!data.length) break;
      for (const row of data) {
        lines.push([row.id, timeFormatter.format(new Date(row.measured_at)), row.measured_at,
          row.height_a_cm, row.height_b_cm].map(csvCell).join(','));
      }
      before = data.at(-1).id;
    }
    if (lines.length === 1) { status.textContent = 'Belum ada pengukuran manual.'; return; }
    downloadCsv('smartpot-tinggi-manual.csv', '\uFEFF' + lines.join('\r\n') + '\r\n');
    status.textContent = `${lines.length - 1} pengukuran manual diekspor.`;
  } catch (error) {
    if (user === currentUser) status.textContent = manualHeightError(error);
  } finally {
    button.disabled = false;
  }
}
function refreshManualHeightAccess() {
  const user = currentUser;
  $('manualHeightForm').hidden = !user;
  $('manualHeightStatus').textContent = user ? '' : 'Login untuk mencatat tinggi tanaman.';
  if (!user) {
    $('manualHeightForm').reset();
    $('manualHeightRows').replaceChildren();
  } else if ($('manualHeightDetails').open) {
    if (!$('manualHeightTime').value) resetManualHeightTime();
    loadManualHeights().catch(error => {
      if (user === currentUser) $('manualHeightStatus').textContent = manualHeightError(error);
    });
  }
}
async function fetchLogs(limit = HISTORY_LIMIT, query = new URLSearchParams()) {
  // The additive schema lets the same query read pre-migration and historical rows.
  query.set('select', '*');
  query.set('order', 'created_at.desc,id.desc');
  query.set('limit', limit);
  const response = await fetch(`${SUPABASE_URL}/rest/v1/smartpot_logs?${query}`, {
    cache: 'no-store', signal: AbortSignal.timeout(TELEMETRY_FETCH_TIMEOUT_MS),
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' }
  });
  if (!response.ok) throw new Error(`Supabase merespons HTTP ${response.status}. Periksa smartpot_logs dan akses SELECT.`);
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error('Format respons smartpot_logs tidak valid.');
  return rows.map(normalizeLog);
}
async function refresh() {
  if (busy) return;
  busy = true; $('refreshButton').disabled = true;
  let rows;
  try {
    rows = await fetchLogs();
    setConnection(connectionFromTelemetry(rows[0]));
    renderCards(rows[0]); renderTable(rows);
    clearAlert();
  } catch (error) {
    if (!rows) setConnection('error');
    alertUser(error.name === 'TimeoutError' ? 'Supabase tidak merespons dalam 8 detik.' : error.message);
  }
  finally { busy = false; $('refreshButton').disabled = false; seconds = POLL_SECONDS; $('countdown').textContent = seconds; }
}
function toggleTheme() {
  const dark = document.documentElement.classList.toggle('dark');
  localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
  $('themeButton').innerHTML = `<i data-lucide="${dark ? 'moon' : 'sun'}" class="h-4 w-4"></i>`;
  refreshIcons();
}
async function syncAuth() {
  if (!supabaseClient) { setLedAccess(null); return; }
  const { data: { user } } = await supabaseClient.auth.getUser();
  currentUser = user; setLedAccess(user);
  refreshManualHeightAccess();
  if (user) await loadLedSettings();
}
function openAuthDialog() {
  $('authDialog').showModal(); $('authEmail').focus();
  if (!supabaseClient) $('authMessage').textContent = 'Supabase SDK belum termuat.';
}
function bindEvents() {
  $('refreshButton').onclick = refresh;
  $('exportButton').onclick = () => exportCsv();
  $('exportBeforeReplacement').onclick = () => exportCsv(true);
  $('exportCheckpoint').textContent = `Mulai ekspor: ${timeFormatter.format(new Date(CSV_CHECKPOINT))} WIB.`;
  $('exportRange').onchange = event => { $('exportCustom').hidden = event.target.value !== 'custom'; };
  $('manualHeightDetails').ontoggle = () => {
    if ($('manualHeightDetails').open) refreshManualHeightAccess();
  };
  $('manualHeightForm').onsubmit = saveManualHeight;
  $('manualHeightExport').onclick = exportManualHeight;
  $('themeButton').onclick = toggleTheme;
  $('authButton').onclick = async () => {
    if (!currentUser) { openAuthDialog(); return; }
    await requireSupabase().auth.signOut(); currentUser = null; setLedAccess(null);
    refreshManualHeightAccess();
  };
  $('closeAuth').onclick = () => $('authDialog').close();
  $('authForm').onsubmit = async event => {
    event.preventDefault(); $('authSubmit').disabled = true; $('authMessage').textContent = '';
    try {
      const { error } = await requireSupabase().auth.signInWithPassword({
        email: $('authEmail').value.trim(), password: $('authPassword').value
      });
      if (error) { $('authMessage').textContent = `Login gagal: ${error.message}`; return; }
      $('authPassword').value = ''; $('authDialog').close(); await syncAuth();
    } catch (error) { $('authMessage').textContent = `Login gagal: ${error.message}`; }
    finally { $('authSubmit').disabled = false; }
  };
}
function init() {
  document.documentElement.classList.toggle('dark', (localStorage.getItem(THEME_KEY) || 'dark') === 'dark');
  renderHstProfiles();
  renderExperimentProfiles();
  bindEvents(); bindLedControls(); setLedAccess(null); refreshIcons(); renderCards(null); renderTable([]);
  try { initCharts(); } catch { alertUser('Grafik belum tersedia. Periksa pemuatan Chart.js.'); }
  syncAuth().catch(error => alertUser(`Login Supabase belum siap: ${error.message}`));
  setInterval(() => { seconds = Math.max(0, seconds - 1); $('countdown').textContent = seconds; }, 1000);
  setInterval(refresh, POLL_SECONDS * 1000);
  refresh();
  refreshCharts();
  scheduleCharts();
}
init();
