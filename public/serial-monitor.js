(() => {
  const toggle = document.getElementById('serial-toggle');
  const clear = document.getElementById('serial-clear');
  const status = document.getElementById('serial-status');
  const output = document.getElementById('serial-output');
  let reader;
  let disconnectRequested = false;

  if (!window.isSecureContext || !navigator.serial) {
    status.textContent = 'Gunakan Chrome atau Edge desktop melalui HTTPS atau localhost.';
    return;
  }

  function append(text) {
    if (!text) return;
    const follow = output.scrollHeight - output.clientHeight - output.scrollTop < 24;
    output.append(text);
    if (follow) output.scrollTop = output.scrollHeight;
  }

  async function connect() {
    toggle.disabled = true;
    status.textContent = 'Pilih port ESP32…';
    disconnectRequested = false;
    let port;
    let opened = false;
    let finalStatus = 'Koneksi serial berakhir. Sambungkan kembali untuk melanjutkan.';

    try {
      port = await navigator.serial.requestPort();
      await port.open({ baudRate: 115200 });
      opened = true;
      reader = port.readable.getReader();
      const decoder = new TextDecoder();
      toggle.textContent = 'Putuskan';
      toggle.disabled = false;
      status.textContent = 'Terhubung. Menunggu keluaran ESP32…';
      let receivedData = false;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value?.length && !receivedData) {
          receivedData = true;
          status.textContent = 'Terhubung · 115200 baud. Log tampil lokal di browser.';
        }
        append(decoder.decode(value, { stream: true }));
      }
      append(decoder.decode());
      if (disconnectRequested) finalStatus = 'Port serial diputus.';
    } catch (error) {
      if (!port && error.name === 'NotFoundError') {
        finalStatus = 'Pemilihan port dibatalkan.';
      } else if (disconnectRequested) {
        finalStatus = 'Port serial diputus.';
      } else {
        finalStatus = opened
          ? 'Pembacaan serial terhenti. Cek kabel USB lalu sambungkan lagi.'
          : 'Port gagal dibuka. Cek kabel data dan tutup Arduino IDE atau aplikasi lain yang memakai port.';
      }
    } finally {
      toggle.disabled = true;
      reader?.releaseLock();
      reader = undefined;
      if (opened) await port.close().catch(() => {});
      toggle.textContent = 'Sambungkan ESP32';
      status.textContent = finalStatus;
      toggle.disabled = false;
    }
  }

  toggle.addEventListener('click', () => {
    if (!reader) {
      void connect();
      return;
    }
    toggle.disabled = true;
    disconnectRequested = true;
    status.textContent = 'Memutus port serial…';
    void reader.cancel().catch(() => {});
  });
  clear.addEventListener('click', () => { output.textContent = ''; });
  status.textContent = 'Belum terhubung. Sambungkan ESP32 lewat kabel USB data.';
  toggle.disabled = false;
})();

(() => {
  const usbStatus = document.getElementById('serial-status');
  if (!usbStatus?.insertAdjacentHTML) return;
  usbStatus.insertAdjacentHTML('beforebegin', `
    <div class="mb-5 border-b border-slate-200 pb-5 dark:border-slate-700">
      <h3 class="font-bold">Log ESP32 lewat Wi-Fi</h3>
      <p class="mt-2 text-sm text-slate-600 dark:text-slate-300">Keluaran firmware sesuai urutan diterima. Baris [SENSOR] memuat ADC mentah dan bacaan kedua pot.</p>
      <p id="serial-wifi-status" role="status" class="my-2 text-sm text-slate-600 dark:text-slate-300"></p>
      <button id="serial-wifi-older" type="button" hidden class="mb-2 min-h-11 rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold disabled:opacity-50 dark:border-slate-600">Muat log lebih lama</button>
      <pre id="serial-wifi-output" tabindex="0" aria-label="Log ESP32 lewat Wi-Fi" class="h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-slate-700 bg-slate-950 p-4 font-mono text-xs text-slate-100"></pre>
    </div>
  `);
  const status = document.getElementById('serial-wifi-status');
  const output = document.getElementById('serial-wifi-output');
  const older = document.getElementById('serial-wifi-older');
  const client = typeof supabaseClient === 'undefined' ? null : supabaseClient;
  const formatter = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'medium'
  });
  let userId = null;
  let authVersion = 0;
  let pending = false;
  let oldestId = null, newestId = null;
  const pageSize = 50;

  function showStatus(text) {
    if (status.textContent !== text) status.textContent = text;
  }

  async function refresh(loadOlder = false) {
    if (!userId || pending || document.hidden) return;
    const readingFor = authVersion;
    pending = true;
    older.disabled = true;
    try {
      let query = client.from('smartpot_serial_history').select('id,logged_at,content');
      if (loadOlder) query = query.lt('id', oldestId);
      else if (newestId !== null) query = query.gt('id', newestId);
      const ascending = !loadOlder && newestId !== null;
      const { data: batches, error: historyError } = await query.order('id', { ascending })
        .limit(pageSize).abortSignal(AbortSignal.timeout(8000));
      if (authVersion !== readingFor) return;
      if (historyError && !['42P01', 'PGRST205'].includes(historyError.code)) throw historyError;
      if (batches?.length) {
        const rows = ascending ? batches : [...batches].reverse();
        const text = rows.map(row => row.content).join('');
        const follow = !output.textContent || output.scrollHeight - output.clientHeight - output.scrollTop < 24;
        if (loadOlder) {
          const height = output.scrollHeight;
          output.prepend(text);
          output.scrollTop += output.scrollHeight - height;
          oldestId = rows[0].id;
        } else {
          if (newestId === null) {
            output.textContent = '';
            oldestId = rows[0].id;
            older.hidden = batches.length < pageSize;
          }
          output.append(text);
          if (follow) output.scrollTop = output.scrollHeight;
          newestId = rows.at(-1).id;
          showStatus(`Log terakhir diterima ${formatter.format(new Date(rows.at(-1).logged_at))} WIB`);
        }
        if (loadOlder) older.hidden = batches.length < pageSize;
        return;
      }
      if (loadOlder) { older.hidden = true; return; }
      if (newestId !== null) return;

      const { data, error } = await client.from('smartpot_serial_log')
        .select('logged_at,content').eq('id', 1).abortSignal(AbortSignal.timeout(8000)).maybeSingle();
      if (authVersion !== readingFor) return;
      if (error) {
        showStatus(['42P01', 'PGRST205'].includes(error.code)
          ? 'Penyimpanan log Wi-Fi belum disiapkan di Supabase.'
          : 'Log Wi-Fi tidak dapat dibaca. Coba lagi atau periksa koneksi Supabase.');
        return;
      }
      if (!data || !Number.isFinite(Date.parse(data.logged_at))) {
        output.textContent = '';
        showStatus('Menunggu log pertama dari firmware ESP32 yang mendukung log Wi-Fi.');
        return;
      }
      showStatus(`Cuplikan firmware lama · ${formatter.format(new Date(data.logged_at))} WIB`);
      if (output.textContent !== data.content) {
        const position = output.scrollTop;
        const follow = !output.textContent || output.scrollHeight - output.clientHeight - position < 24;
        output.textContent = data.content;
        output.scrollTop = follow ? output.scrollHeight : position;
      }
    } catch {
      if (authVersion === readingFor) showStatus('Log Wi-Fi tidak dapat dibaca. Periksa koneksi Supabase.');
    } finally {
      pending = false;
      older.disabled = false;
      if (authVersion !== readingFor && userId) setTimeout(refresh, 0);
    }
  }

  if (!client) {
    showStatus('Supabase belum tersedia. Muat ulang dashboard untuk mencoba lagi.');
    return;
  }
  showStatus('Login untuk melihat log ESP32 lewat Wi-Fi.');
  client.auth.onAuthStateChange((_event, session) => {
    const nextUser = session?.user?.id || null;
    if (nextUser === userId) return;
    userId = nextUser;
    authVersion++;
    oldestId = null;
    newestId = null;
    older.hidden = true;
    output.textContent = '';
    showStatus(userId ? 'Mengambil log ESP32…' : 'Login untuk melihat log ESP32 lewat Wi-Fi.');
    if (userId) setTimeout(refresh, 0);
  });
  older.addEventListener('click', () => refresh(true));
  document.addEventListener('visibilitychange', () => refresh());
  setInterval(refresh, 5000);
})();
