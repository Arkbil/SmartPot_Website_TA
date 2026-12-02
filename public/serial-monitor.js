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
