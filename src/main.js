import "./style.css";
import {
  atqaReaderValue,
  formatAtqa,
  parseAtqa,
  parseSak,
  parseUid,
  tagName,
  toHex,
  ChameleonError,
} from "./protocol.js";
import { ChameleonLink, bluetoothBlockReason } from "./link.js";

const PRESETS = {
  demo: {
    slot: "1",
    uid: "3A7F1C92",
    atqa: "0400",
    sak: "08",
    nick: "Demo",
  },
  esempio: {
    slot: "2",
    uid: "04A1B2C3D4E580",
    atqa: "4400",
    sak: "08",
    nick: "Esempio",
  },
};

const $ = (id) => document.getElementById(id);
const link = new ChameleonLink();
const logLines = [];
let busy = false;
let identity = null;
let activeSlot = null;

link.onLog = (line) => pushLog(line);
link.onDisconnect = () => {
  identity = null;
  setBanner("Connessione chiusa.", "error");
  renderConnection();
  setBusy(false);
};

function pushLog(line) {
  const stamp = new Date().toLocaleTimeString("it-IT", { hour12: false });
  logLines.push(`${stamp}  ${line}`);
  if (logLines.length > 40) logLines.shift();
  $("log").textContent = logLines.join("\n");
}

function setBanner(text, kind) {
  const banner = $("banner");
  banner.textContent = text || "";
  banner.className = `banner${kind ? ` ${kind}` : ""}`;
}

function setBusy(next) {
  busy = next;
  renderConnection();
}

function renderConnection() {
  const on = link.connected;
  $("conn-dot").classList.toggle("on", on);
  $("conn-label").textContent = busy ? "Operazione in corso" : on ? "Connesso" : "Disconnesso";
  if (on && identity) {
    const model = identity.model === 0 ? "Chameleon Ultra" : identity.model === 1 ? "Chameleon Lite" : "Chameleon";
    const ver = `${identity.version.major}.${identity.version.minor}`;
    const git = identity.git ? ` · ${identity.git}` : "";
    $("device-line").textContent = `${link.device?.name || model} · firmware ${ver}${git}`;
    $("mode-line").textContent = identity.reader
      ? "Modalità lettore. Cambia slot o Applica econfig passano il dispositivo in emulatore."
      : "Modalità emulatore.";
  } else if (on) {
    $("device-line").textContent = link.device?.name || "Chameleon";
    $("mode-line").textContent = "";
  } else {
    $("device-line").textContent = "Nessun dispositivo";
    $("mode-line").textContent = "";
  }
  $("active-pill").textContent = activeSlot ? `attivo ${activeSlot}` : "attivo —";
  const lock = busy || !on;
  $("btn-connect").disabled = busy || on;
  $("btn-connect-all").disabled = busy || on;
  $("btn-disconnect").disabled = busy || !on;
  $("btn-refresh").disabled = lock;
  $("btn-change").disabled = lock;
  $("btn-apply").disabled = lock;
  $("btn-save").disabled = lock;
}

function fillPreset(preset) {
  $("slot").value = preset.slot;
  $("uid").value = preset.uid;
  $("atqa").value = preset.atqa;
  $("sak").value = preset.sak;
  $("nick").value = preset.nick;
  refreshHints();
}

function refreshHints() {
  const uidRaw = $("uid").value.trim().replace(/[\s:]/g, "");
  const uidHint = $("uid-hint");
  if (!uidRaw) {
    uidHint.textContent = "4, 7 o 10 byte, rilevati dalla lunghezza (8, 14 o 20 cifre).";
  } else if (!/^[0-9a-fA-F]+$/.test(uidRaw) || uidRaw.length % 2 !== 0) {
    uidHint.textContent = "Solo cifre esadecimali, a coppie.";
  } else {
    const n = uidRaw.length / 2;
    uidHint.textContent =
      n === 4 || n === 7 || n === 10
        ? `Rilevati ${n} byte.`
        : `${n} byte. Il firmware accetta 4, 7 o 10.`;
  }

  const atqaRaw = $("atqa").value.trim().replace(/[\s:]/g, "");
  const atqaHint = $("atqa-hint");
  if (/^[0-9a-fA-F]{4}$/.test(atqaRaw)) {
    const bytes = Uint8Array.from([
      Number.parseInt(atqaRaw.slice(0, 2), 16),
      Number.parseInt(atqaRaw.slice(2), 16),
    ]);
    const reader = atqaReaderValue(bytes).toString(16).padStart(4, "0");
    atqaHint.textContent = `Byte ${atqaRaw.slice(0, 2).toUpperCase()} ${atqaRaw.slice(2).toUpperCase()} sul filo. Un lettore mostra 0x${reader}.`;
  } else {
    atqaHint.textContent = "Due byte sul filo. 0400 è l’ATQA che un lettore riassume come 0x0004. 4400 è 0x0044.";
  }
}

function readForm() {
  return {
    slot: Number($("slot").value),
    uid: parseUid($("uid").value),
    atqa: parseAtqa($("atqa").value),
    sak: parseSak($("sak").value),
    nick: $("nick").value,
  };
}

function renderSlots(payload) {
  activeSlot = payload.active;
  $("active-pill").textContent = `attivo ${payload.active}`;
  const root = $("slots");
  root.replaceChildren();
  for (const row of payload.slots) {
    const article = document.createElement("article");
    article.className = `slot${row.slot === payload.active ? " active" : ""}`;
    const top = document.createElement("div");
    top.className = "slot-top";
    const title = document.createElement("h3");
    title.textContent = `Slot ${row.slot}`;
    top.append(title);
    if (row.slot === payload.active) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "attivo";
      top.append(badge);
    }
    article.append(top);

    const dl = document.createElement("dl");
    dl.className = "kv";
    const add = (k, v) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.append(dt, dd);
    };
    add("Tipo", tagName(row.hfType));
    add("HF", row.hfEnabled ? "abilitato" : "disabilitato");
    add("Nome", row.nick || "—");
    if (row.uid) {
      const atqa = formatAtqa(row.atqa);
      add("UID", toHex(row.uid));
      add("ATQA", `${atqa.raw} · lettore ${atqa.reader}`);
      add("SAK", toHex(row.sak));
      if (row.ats?.length) add("ATS", toHex(row.ats));
    } else if (!row.readError) {
      add("UID", "—");
    }
    article.append(dl);
    if (row.readError) {
      const p = document.createElement("p");
      p.className = "warn";
      p.textContent = row.readError;
      article.append(p);
    } else if (row.blockAntiColl && row.uid && row.uid.length === 4) {
      const p = document.createElement("p");
      p.className = "warn";
      p.textContent =
        "Anticollisione dal blocco 0 attiva: un lettore vede UID, ATQA e SAK del blocco 0. Per usare i valori qui sopra, sulla CLI: hf mf econfig --disable-block0.";
      article.append(p);
    }
    root.append(article);
  }
}

async function run(action) {
  if (busy) return;
  setBusy(true);
  setBanner("In corso…", "");
  try {
    await action();
  } catch (error) {
    if (error?.name === "NotFoundError") {
      setBanner("Selezione annullata.", "");
    } else if (error instanceof ChameleonError) {
      setBanner(error.message, "error");
    } else {
      const message = error?.message || "Errore sconosciuto";
      setBanner(message, "error");
    }
    pushLog(`! ${error?.message || error}`);
  } finally {
    setBusy(false);
  }
}

async function connectFlow(allDevices) {
  const block = bluetoothBlockReason();
  if (block) throw new ChameleonError(block);
  setBanner(
    allDevices
      ? "Scegli il Chameleon nell’elenco completo."
      : "Scegli ChameleonUltra nell’elenco Bluetooth.",
    "",
  );
  const name = await link.connect({ allDevices });
  identity = await link.readIdentity();
  renderConnection();
  const mode = identity.reader ? "lettore" : "emulatore";
  await refreshSlots({ announce: false });
  setBanner(`Connesso a ${name}. Modalità ${mode}. Slot attivo: ${activeSlot}.`, "ok");
}

$("btn-connect").addEventListener("click", () => run(() => connectFlow(false)));
$("btn-connect-all").addEventListener("click", () => run(() => connectFlow(true)));

$("btn-disconnect").addEventListener("click", () =>
  run(async () => {
    await link.disconnect();
    identity = null;
    setBanner("Disconnesso.", "ok");
  }),
);

async function refreshSlots({ announce = true } = {}) {
  const payload = await link.listSlots((n, total) => {
    setBanner(`Lettura slot ${n} di ${total}…`, "");
  });
  renderSlots(payload);
  if (announce) setBanner(`Slot aggiornati. Slot attivo: ${payload.active}.`, "ok");
  return payload;
}

$("btn-refresh").addEventListener("click", () => run(() => refreshSlots()));

$("btn-preset-demo").addEventListener("click", () => {
  fillPreset(PRESETS.demo);
  setBanner("Modulo compilato con lo slot 1 demo: UID 3A7F1C92, ATQA 0400, SAK 08.", "ok");
});

$("btn-preset-esempio").addEventListener("click", () => {
  fillPreset(PRESETS.esempio);
  setBanner("Modulo compilato con l'esempio a 7 byte: UID 04A1B2C3D4E580, ATQA 4400, SAK 08.", "ok");
});

function noteFormEdit() {
  const banner = $("banner");
  if (banner.classList.contains("ok")) setBanner("");
  refreshHints();
}

$("uid").addEventListener("input", noteFormEdit);
$("atqa").addEventListener("input", noteFormEdit);
$("sak").addEventListener("input", noteFormEdit);
$("nick").addEventListener("input", noteFormEdit);
$("slot").addEventListener("change", noteFormEdit);

$("btn-change").addEventListener("click", () =>
  run(async () => {
    const slot = Number($("slot").value);
    const notes = await link.changeSlot(slot);
    if (identity) identity.reader = false;
    await refreshSlots({ announce: false });
    renderConnection();
    setBanner(notes.join(" "), "ok");
  }),
);

$("btn-apply").addEventListener("click", () =>
  run(async () => {
    const form = readForm();
    const result = await link.applyEconfig(form);
    if (identity) identity.reader = false;
    await refreshSlots({ announce: false });
    renderConnection();
    const atqa = formatAtqa(form.atqa);
    const lines = [
      ...result.notes,
      `UID ${toHex(form.uid)}, ATQA ${atqa.raw} (lettore ${atqa.reader}), SAK ${toHex(form.sak)}.`,
    ];
    if (result.blockAntiColl && form.uid.length === 4) {
      lines.push(
        "Anticollisione dal blocco 0 attiva: il lettore userà il blocco 0. Sulla CLI: hf mf econfig --disable-block0.",
      );
    }
    setBanner(lines.join("\n"), "ok");
  }),
);

$("btn-save").addEventListener("click", () =>
  run(async () => {
    setBanner("Scrittura in flash…", "");
    await link.saveFlash();
    setBanner("Slot salvati in flash.", "ok");
  }),
);

function boot() {
  const block = bluetoothBlockReason();
  if (block) setBanner(block, "error");
  fillPreset(PRESETS.demo);
  renderConnection();
  if (import.meta.env.PROD && import.meta.env.VITE_SW === "1" && "serviceWorker" in navigator) {
    const base = import.meta.env.BASE_URL;
    navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).catch(() => {});
  }
}

boot();
