const THEME_KEY = 'smartPotTheme';
const LED_KEY = 'smartPotLedLevels';
const DEFAULT_LED_LEVELS = { red: 70, blue: 55, white: 80, farRed: 25 };
const TANK_HEIGHT_CM = 30;
const POLL_SECONDS = 4;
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

let soilChart, lampChart;
let busy = false, seconds = POLL_SECONDS, lastRows = [], currentUser = null;
let ledSaveTimer, ledSaveInFlight = false, ledSavePending = false;
let controlMode = 'manual', plantingDate = '';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const optionalNumber = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
function measured(value, min, max = Infinity) {
  const number = optionalNumber(value);
  return number !== null && number >= min && number <= max ? number : null;
}
const waterPercent = distance => distance === null ? null : clamp(((TANK_HEIGHT_CM - distance) / TANK_HEIGHT_CM) * 100, 0, 100);
const readingText = (value, unit) => value == null ? 'Belum ada data'
  : `${value.toLocaleString('id-ID', { maximumFractionDigits: 1 })} ${unit}`;
const POT_READINGS = [['soil', '%'], ['temperature', '°C'], ['lux', 'lux'], ['distance', 'cm']];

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
  if (hst <= 7) return { phase: 'Bibit', red: 45, blue: 45, white: 60, farRed: 0, schedule: '06.00–18.00' };
  if (hst <= 28) return { phase: 'Vegetatif', red: 50, blue: 30, white: 80, farRed: 0, schedule: '06.00–20.00' };
  if (hst <= 35) return { phase: 'Transisi uji', red: 50, blue: 30, white: 80, farRed: 25, schedule: '06.00–20.00' };
  return { phase: 'Panen/perpanjangan', red: 50, blue: 30, white: 80, farRed: 0, schedule: '06.00–18.00' };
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
  const pots = ['', '_2'].map((suffix, i) => ({
    soil: measured(row[`kelembapan_tanah${suffix}`], 0, 100),
    temperature: measured(row[`suhu_tanah${suffix}`], -55, 125),
    lux: measured(row[`intensitas_cahaya${suffix}`], 0),
    distance: measured(row[`jarak_lampu_${i + 1}`], 2, 400)
  }));
  return {
    id: row.id, date, pots,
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
  for (const [channel, raw] of Object.entries(levels)) {
    const value = clamp(Number(raw) || 0, 0, 100);
    $(`${channel}Slider`).value = value;
    $(`${channel}Level`).textContent = `${value}%`;
  }
}
function renderControlState() {
  $('ledMode').value = controlMode;
  $('plantingDate').value = plantingDate;
  const hst = hstFromDate(plantingDate);
  if (controlMode === 'hst' && hst) {
    const profile = profileForHst(hst);
    renderLedControls(profile);
    $('profileSummary').textContent = `HST ${hst} Â· ${profile.phase} Â· R/B/W/FR ${profile.red}/${profile.blue}/${profile.white}/${profile.farRed}% Â· ${profile.schedule} WIB`;
  } else {
    renderLedControls(readLedLevels());
    $('profileSummary').textContent = controlMode === 'hst'
      ? 'Tanggal tanam belum valid.' : 'Mode manual — mengikuti slider.';
  }
  const enabled = Boolean(currentUser);
  $('ledMode').disabled = !enabled;
  $('plantingDate').disabled = !enabled || controlMode !== 'hst';
  for (const channel of Object.keys(DEFAULT_LED_LEVELS)) {
    $(`${channel}Slider`).disabled = !enabled || controlMode === 'hst';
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
  plantingDate = data?.planting_date || '';
  localStorage.setItem(LED_KEY, JSON.stringify(levels));
  renderControlState();
}
async function saveLedSettings() {
  if (!currentUser) return;
  if (ledSaveInFlight) { ledSavePending = true; return; }
  ledSaveInFlight = true;
  try {
    do {
      ledSavePending = false;
      const levels = readLedLevels();
      const { error } = await requireSupabase().from('led_settings').upsert({
        user_id: currentUser.id, red: levels.red, blue: levels.blue,
        white: levels.white, far_red: levels.farRed, mode: controlMode,
        planting_date: plantingDate || null, updated_at: new Date().toISOString()
      });
      if (error) { alertUser(`Gagal menyimpan kontrol LED: ${error.message}`); break; }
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
    $(`${channel}Slider`).addEventListener('input', event => {
      const levels = readLedLevels();
      levels[channel] = Number(event.target.value);
      localStorage.setItem(LED_KEY, JSON.stringify(levels));
      $(`${channel}Level`).textContent = `${levels[channel]}%`;
      queueLedSave();
    });
  }
  $('ledMode').addEventListener('change', event => {
    controlMode = event.target.value === 'hst' ? 'hst' : 'manual';
    if (controlMode === 'hst' && !plantingDate) plantingDate = wibToday();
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
  function createPotChart(id, unit) {
    return new Chart($(id), {
      type: 'line',
      data: { labels: [], datasets: [
        { label: 'Pot A', borderColor: '#10b981', data: [], spanGaps: false, pointRadius: 2 },
        { label: 'Pot B', borderColor: '#a78bfa', data: [], spanGaps: false, pointRadius: 2 }
      ] },
      options: { responsive: true, maintainAspectRatio: false,
        plugins: { tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${ctx.parsed.y} ${unit}` } } },
        scales: { x: { ticks: { maxTicksLimit: 6 } }, y: { title: { display: true, text: unit } } } }
    });
  }
  soilChart = createPotChart('soilChart', '%');
  lampChart = createPotChart('lampChart', 'cm');
}
function updateCharts(rows) {
  const chronological = [...rows].reverse();
  const labels = chronological.map(row => chartFormatter.format(row.date));
  for (const [chart, key] of [[soilChart, 'soil'], [lampChart, 'distance']]) {
    if (!chart) continue;
    chart.data.labels = labels;
    chart.data.datasets.forEach((series, i) => {
      series.data = chronological.map(row => row.pots[i][key]);
    });
    chart.update('none');
  }
}
function renderTable(rows) {
  const body = $('historyBody');
  body.replaceChildren();
  if (!rows.length) {
    const cell = document.createElement('td'); cell.colSpan = 14;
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
  const header = ['created_at_wib', 'kelembapan_tanah', 'suhu_tanah_c', 'lux', 'tinggi_tanaman_cm',
    'tajuk_tengah_cm', 'tajuk_depan_cm', 'tajuk_belakang_cm', 'tajuk_kiri_cm', 'tajuk_kanan_cm',
    'jarak_air_cm', 'level_air_persen', 'hst', 'fase', 'mode_led', 'status_pompa', 'status_lampu',
    'pwm_red', 'pwm_blue', 'pwm_white', 'pwm_farred',
    'kelembapan_tanah_2', 'suhu_tanah_2_c', 'lux_2', 'jarak_lampu_1_cm', 'jarak_lampu_2_cm'];
  const lines = rows.map(row => [timeFormatter.format(row.date),
    row.pots[0].soil, row.pots[0].temperature, row.pots[0].lux, row.legacyHeight, ...row.legacyCanopy,
    row.legacyWater, waterPercent(row.legacyWater)?.toFixed(1), row.hst, row.phase, row.ledMode,
    row.pump, row.lamp, ...row.pwm, row.pots[1].soil, row.pots[1].temperature, row.pots[1].lux,
    row.pots[0].distance, row.pots[1].distance].map(csvCell).join(','));
  return '\uFEFF' + [header.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
}
function exportCsv() {
  if (!lastRows.length) return;
  const blob = new Blob([csvText(lastRows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = 'smartpot-logs.csv'; link.click();
  URL.revokeObjectURL(url);
}
async function fetchLogs() {
  // The additive schema lets the same query read pre-migration and historical rows.
  const response = await fetch(`${SUPABASE_URL}/rest/v1/smartpot_logs?select=*&order=created_at.desc,id.desc&limit=30`, {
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
    lastRows = rows; renderCards(rows[0]); updateCharts(rows); renderTable(rows);
    $('exportButton').disabled = rows.length === 0;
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
  if (user) await loadLedSettings();
}
function openAuthDialog() {
  $('authDialog').showModal(); $('authEmail').focus();
  if (!supabaseClient) $('authMessage').textContent = 'Supabase SDK belum termuat.';
}
function bindEvents() {
  $('refreshButton').onclick = refresh;
  $('exportButton').onclick = exportCsv;
  $('themeButton').onclick = toggleTheme;
  $('authButton').onclick = async () => {
    if (!currentUser) { openAuthDialog(); return; }
    await requireSupabase().auth.signOut(); currentUser = null; setLedAccess(null);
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
  bindEvents(); bindLedControls(); setLedAccess(null); refreshIcons(); renderCards(null); renderTable([]);
  try { initCharts(); } catch { alertUser('Grafik belum tersedia. Periksa pemuatan Chart.js.'); }
  syncAuth().catch(error => alertUser(`Login Supabase belum siap: ${error.message}`));
  setInterval(() => { seconds = Math.max(0, seconds - 1); $('countdown').textContent = seconds; }, 1000);
  setInterval(refresh, POLL_SECONDS * 1000);
  refresh();
}
init();
