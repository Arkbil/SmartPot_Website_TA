(() => {
  const toggle = document.getElementById('serial-toggle');
  const clear = document.getElementById('serial-clear');
  const status = document.getElementById('serial-status');
  const output = document.getElementById('serial-output');
  const maxCharacters = 64 * 1024;
  let reader;
  let disconnectRequested = false;

  if (!window.isSecureContext || !navigator.serial) {
    status.textContent = 'Gunakan Chrome atau Edge desktop melalui HTTPS atau localhost.';
    return;
  }

  function append(text) {
    if (!text) return;
    const follow = output.scrollHeight - output.clientHeight - output.scrollTop < 24;
    output.textContent = (output.textContent + text).slice(-maxCharacters);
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
      <p class="mt-2 text-sm text-slate-600 dark:text-slate-300">Cari [DIAG BOOT] untuk kondisi saat menyala dan [DIAG] untuk ringkasan sensor serta hasil POST telemetri terbaru.</p>
      <p id="serial-wifi-status" role="status" class="my-2 text-sm text-slate-600 dark:text-slate-300"></p>
      <pre id="serial-wifi-output" tabindex="0" aria-label="Log ESP32 lewat Wi-Fi" class="h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-slate-700 bg-slate-950 p-4 font-mono text-xs text-slate-100"></pre>
    </div>
  `);
  const status = document.getElementById('serial-wifi-status');
  const output = document.getElementById('serial-wifi-output');
  const client = typeof supabaseClient === 'undefined' ? null : supabaseClient;
  const formatter = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'medium'
  });
  let userId = null;
  let pending = false;

  function showStatus(text) {
    if (status.textContent !== text) status.textContent = text;
  }

  async function refresh() {
    if (!userId || pending || document.hidden) return;
    const readingFor = userId;
    pending = true;
    try {
      const { data, error } = await client.from('smartpot_serial_log')
        .select('logged_at,content').eq('id', 1).abortSignal(AbortSignal.timeout(8000)).maybeSingle();
      if (userId !== readingFor) return;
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
      const date = new Date(data.logged_at);
      const recent = Date.now() - date.getTime() < 30_000;
      showStatus(`${recent ? 'Log diterima' : 'Belum ada log baru'} · ${formatter.format(date)} WIB`);
      if (output.textContent !== data.content) {
        const position = output.scrollTop;
        const follow = !output.textContent || output.scrollHeight - output.clientHeight - position < 24;
        output.textContent = data.content;
        output.scrollTop = follow ? output.scrollHeight : position;
      }
    } catch {
      if (userId === readingFor) showStatus('Log Wi-Fi tidak dapat dibaca. Periksa koneksi Supabase.');
    } finally {
      pending = false;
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
    output.textContent = '';
    showStatus(userId ? 'Mengambil log ESP32…' : 'Login untuk melihat log ESP32 lewat Wi-Fi.');
    if (userId) setTimeout(refresh, 0);
  });
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 5000);
})();
