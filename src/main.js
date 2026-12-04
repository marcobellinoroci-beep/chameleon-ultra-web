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
import {
  applyTemplateUid,
  cloneCard,
  parseGuiCard,
  readStoredCard,
  writeStoredCard,
} from "./card.js";
import {
  entriesForCsv,
  generateUids,
  inferUidPattern,
  parseGenerateCount,
  parseNearProbability,
  parsePauseSeconds,
  parseIntervalSeconds,
  parseSeedUids,
  nextRotationUid,
  patternMask,
  patternSummary,
  readStoredSeeds,
  writeStoredSeeds,
  rotationCsv,
  runBurstLoop,
  runUidRotation,
} from "./rotate.js";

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
const rotateLog = [];
const ROTATE_LOG_MAX = 500;
let rotateSeq = 0;
let busy = false;
let identity = null;
let activeSlot = null;
let slotsPayload = null;
let syncedSlotKey = "";
let rotating = false;
let bursting = false;
let rotateWriting = false;
let rotateGeneration = 0;
let rotateWait = null;
let rotateSkip = false;
let lastAppliedUid = null;
let burstPaintAt = 0;
let hfPaused = false;
let cardTemplate = null;
let cardOnDevice = false;
let burstCount = 0;
let burstStarted = 0;
let rotateNotice = false;
let rotateWarnShown = false;

link.onLog = (line) => pushLog(line);
link.onDisconnect = () => {
  const wasRotating = rotating || bursting || rotateWriting;
  haltRotation();
  identity = null;
  cardOnDevice = false;
  setBanner(
    wasRotating
      ? "Connessione chiusa. Rotazione fermata: l’ultimo UID resta sullo slot."
      : "Connessione chiusa.",
    "error",
  );
  renderConnection();
  renderRotation();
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
  const moving = rotating || bursting;
  const lock = busy || !on || moving;
  $("btn-connect").disabled = busy || on || moving;
  $("btn-connect-all").disabled = busy || on || moving;
  $("btn-disconnect").disabled = busy || !on;
  $("btn-refresh").disabled = lock;
  $("btn-change").disabled = lock;
  $("btn-apply").disabled = lock;
  $("btn-save").disabled = lock;
  const intervalBad = intervalProblem($("rotate-interval").value) !== "";
  $("btn-rotate-play").disabled = lock || intervalBad;
  $("btn-rotate-burst").disabled = lock;
  $("btn-rotate-stop").disabled = !moving;
  $("btn-rotate-next").disabled = busy || !on || rotateWriting || bursting;
  $("btn-rotate-next").textContent = rotating ? "Prossimo" : "Genera ora";
  $("rotate-len").disabled = moving || !!cardTemplate;
  if ($("btn-card-load")) $("btn-card-load").disabled = moving || busy;
  if ($("btn-card-clear")) $("btn-card-clear").disabled = !cardTemplate || moving || busy;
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
  slotsPayload = payload;
  activeSlot = payload.active;
  $("active-pill").textContent = `attivo ${payload.active}`;
  if (!rotating) syncRotationLength(payload);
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
  if (busy || rotating || bursting) return;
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

$("btn-disconnect").addEventListener("click", () => {
  const wasRotating = rotating || bursting || rotateWriting;
  if (wasRotating) haltRotation();
  run(async () => {
    await link.disconnect();
    identity = null;
    if (!wasRotating) setBanner("Disconnesso.", "ok");
  });
});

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

function intervalProblem(value) {
  try {
    parseIntervalSeconds(value);
    return "";
  } catch (error) {
    return error.message;
  }
}

function refreshIntervalHint() {
  const hint = $("rotate-interval-hint");
  const problem = intervalProblem($("rotate-interval").value);
  hint.textContent = problem || "Maggiore di zero. Il valore si legge a ogni nuovo UID.";
  hint.classList.toggle("bad", problem !== "");
  renderConnection();
}

function syncRotationLength(payload) {
  const row = payload.slots.find((slot) => slot.slot === payload.active);
  const len = row?.uid?.length;
  const key = `${payload.active}:${len || "none"}`;
  if (key !== syncedSlotKey) {
    syncedSlotKey = key;
    if (len === 4 || len === 7) $("rotate-len").value = String(len);
  }
  const chosen = Number($("rotate-len").value);
  const hint = $("rotate-len-hint");
  if (row?.uid && (len === 4 || len === 7 || len === 10)) {
    const atqa = row.atqa ? formatAtqa(row.atqa).raw : "—";
    const sak = row.sak ? toHex(row.sak) : "—";
    hint.textContent = `Slot ${payload.active}: UID da ${len} byte, ATQA ${atqa}, SAK ${sak}. La rotazione usa ${chosen} byte e non modifica ATQA né SAK.`;
  } else {
    hint.textContent =
      "Nessun UID letto sullo slot attivo: si usano ATQA e SAK del modulo. 4 byte: il primo non è 08 né 88. 7 byte: il primo è 04.";
  }
}

function updateRotateExport() {
  const empty = rotateLog.length === 0;
  const selected = rotateLog.filter((entry) => entry.selected).length;
  $("btn-rotate-all").disabled = empty;
  $("btn-rotate-none").disabled = empty || selected === 0;
  $("btn-rotate-csv").disabled = empty;
  $("btn-rotate-csv").textContent = selected > 0 ? `Scarica CSV (${selected})` : "Scarica CSV";
}

function renderRotation() {
  const pill = $("rotate-pill");
  pill.textContent = hfPaused ? "pausa" : bursting ? "raffica" : rotateWriting ? "scrittura" : rotating ? "attiva" : "ferma";
  pill.classList.toggle("live", rotating || bursting || hfPaused);
  const list = $("rotate-log");
  list.replaceChildren();
  if (rotateLog.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "Nessun UID generato.";
    list.append(empty);
    updateRotateExport();
    return;
  }
  for (const entry of rotateLog) {
    const li = document.createElement("li");
    const label = document.createElement("label");
    label.className = "rotate-check";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = entry.selected;
    box.setAttribute("aria-label", `Seleziona ${entry.uid}`);
    box.addEventListener("change", () => {
      entry.selected = box.checked;
      updateRotateExport();
    });
    const uid = document.createElement("strong");
    uid.textContent = entry.uid;
    label.append(box, uid);
    const when = document.createElement("span");
    when.textContent = entry.stamp;
    li.append(label, when);
    list.append(li);
  }
  updateRotateExport();
}

function rememberRotatedUid(uid, plan, mode) {
  const hex = toHex(uid);
  const atqa = formatAtqa(plan.atqa);
  const sak = toHex(plan.sak);
  $("rotate-uid").textContent = hex;
  lastAppliedUid = uid;
  appendRotateEntry(uid, atqa.raw, sak);
  if (mode === "burst") {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - burstPaintAt > 200) {
      burstPaintAt = now;
      renderRotation();
    }
    return;
  }
  renderRotation();
  if (slotsPayload) {
    const row = slotsPayload.slots.find((slot) => slot.slot === plan.slot);
    if (row) {
      row.uid = uid;
      renderSlots(slotsPayload);
    }
  }
  if (mode === "once") {
    setBanner(`UID ${hex} applicato allo slot ${plan.slot}. La rotazione resta ferma.`, "ok");
    return;
  }
  if (!rotating) {
    setBanner(`Rotazione ferma. Ultimo UID ${hex} lasciato sullo slot ${plan.slot}.`, "ok");
    return;
  }
  const warn =
    rotateNotice && !rotateWarnShown && uid.length === 4
      ? "\nAnticollisione dal blocco 0 attiva: un lettore può vedere il blocco 0, non questo UID."
      : "";
  if (warn) rotateWarnShown = true;
  setBanner(
    `UID ${hex} sullo slot ${plan.slot}. ATQA ${atqa.raw}, SAK ${toHex(plan.sak)}. Prossimo tra ${plan.intervalMs / 1000} s.${warn}`,
    "ok",
  );
}

function haltRotation() {
  rotateGeneration += 1;
  rotating = false;
  bursting = false;
  rotateWriting = false;
  rotateSkip = false;
  if (rotateWait) {
    clearTimeout(rotateWait.id);
    const finish = rotateWait.finish;
    rotateWait = null;
    finish();
  }
  renderRotation();
  renderConnection();
}

function waitOrStop(ms, generation) {
  if (generation === rotateGeneration && rotateSkip) {
    rotateSkip = false;
    return Promise.resolve();
  }
  const maxSlice = 2_147_483_647;
  return new Promise((resolve) => {
    const step = (left) => {
      if (generation !== rotateGeneration) {
        resolve();
        return;
      }
      const slice = Math.min(left, maxSlice);
      const id = setTimeout(() => {
        if (rotateWait?.id === id) rotateWait = null;
        if (generation !== rotateGeneration) {
          resolve();
          return;
        }
        if (left - slice > 0) step(left - slice);
        else resolve();
      }, slice);
      rotateWait = {
        id,
        finish: () => {
          clearTimeout(id);
          resolve();
        },
      };
    };
    step(ms);
  });
}

function appendRotateEntry(uid, atqaHex, sakHex) {
  const when = new Date();
  rotateSeq += 1;
  rotateLog.unshift({
    id: rotateSeq,
    uid: toHex(uid),
    length: uid.length,
    atqa: atqaHex,
    sak: sakHex,
    timestamp: when.toISOString(),
    stamp: when.toLocaleTimeString("it-IT", { hour12: false }),
    selected: false,
  });
  if (rotateLog.length > ROTATE_LOG_MAX) rotateLog.pop();
}

function currentSeeds() {
  const raw = $("seed-uids").value;
  if (!String(raw).trim()) return null;
  return parseSeedUids(raw);
}

function readNearProbability() {
  return parseNearProbability($("near-probability").value);
}

function refreshSeedHint() {
  const hint = $("seed-hint");
  const raw = $("seed-uids").value;
  if (!String(raw).trim()) {
    hint.textContent = "Opzionali. Restano salvati su questo dispositivo. Con più esempi resta fisso ogni byte uguale in tutti; con un solo esempio solo il primo. Anche Play segue lo schema.";
    hint.classList.remove("bad");
    $("btn-seed-clear").disabled = true;
    return;
  }
  try {
    const pattern = inferUidPattern(parseSeedUids(raw));
    hint.textContent = `${patternSummary(pattern)} Play userà questo schema.`;
    hint.classList.remove("bad");
  } catch (error) {
    hint.textContent = error.message;
    hint.classList.add("bad");
  }
  $("btn-seed-clear").disabled = false;
}

function rememberSeeds() {
  writeStoredSeeds(localStorage, $("seed-uids").value);
}

function restoreSeeds() {
  const stored = readStoredSeeds(localStorage);
  if (stored) $("seed-uids").value = stored;
}

function clearSeeds() {
  $("seed-uids").value = "";
  rememberSeeds();
  refreshSeedHint();
  setBanner("Esempi cancellati da questo dispositivo.", "ok");
}

function atqaSakForLog() {
  if (cardTemplate) {
    return { atqa: formatAtqa(cardTemplate.atqa).raw, sak: toHex(cardTemplate.sak) };
  }
  const row = slotsPayload?.slots.find((slot) => slot.slot === slotsPayload.active);
  let atqa = row?.atqa;
  let sak = row?.sak;
  if (!atqa || !sak) {
    atqa = parseAtqa($("atqa").value);
    sak = parseSak($("sak").value);
  }
  return { atqa: formatAtqa(atqa).raw, sak: toHex(sak) };
}

function generateFromSeeds() {
  try {
    const seeds = parseSeedUids($("seed-uids").value);
    const count = parseGenerateCount($("seed-count").value);
    const pattern = inferUidPattern(seeds);
    const uids = generateUids(pattern, count, undefined, seeds, {
      seeds,
      nearProbability: readNearProbability(),
    });
    const tag = atqaSakForLog();
    for (const uid of uids) appendRotateEntry(uid, tag.atqa, tag.sak);
    $("rotate-len").value = String(pattern.length);
    if (slotsPayload) syncRotationLength(slotsPayload);
    renderRotation();
    refreshSeedHint();
    setBanner(
      `Generati ${uids.length} UID da ${pattern.length} byte, schema ${patternMask(pattern)}. Sono nel registro, non scritti sul Chameleon.`,
      "ok",
    );
  } catch (error) {
    refreshSeedHint();
    setBanner(error.message, "error");
  }
}

function rotationContext() {
  if (!slotsPayload) throw new ChameleonError("Aggiorna gli slot, poi avvia la rotazione.");
  const seeds = currentSeeds();
  const pattern = seeds ? inferUidPattern(seeds) : null;
  let byteLength = pattern ? pattern.length : Number($("rotate-len").value);
  if (cardTemplate) byteLength = cardTemplate.uid.length;
  if (pattern && pattern.length !== byteLength) {
    throw new ChameleonError("Gli esempi devono avere la stessa lunghezza dell’UID della scheda modello.");
  }
  if (byteLength !== 4 && byteLength !== 7) {
    throw new ChameleonError("Scegli un UID da 4 o 7 byte.");
  }
  if (pattern || cardTemplate) $("rotate-len").value = String(byteLength);
  const row = slotsPayload.slots.find((slot) => slot.slot === slotsPayload.active);
  let atqa = cardTemplate ? cardTemplate.atqa : row?.atqa;
  let sak = cardTemplate ? cardTemplate.sak : row?.sak;
  const ats = cardTemplate ? cardTemplate.ats : new Uint8Array(0);
  if (!atqa || !sak) {
    atqa = parseAtqa($("atqa").value);
    sak = parseSak($("sak").value);
  }
  return {
    slot: slotsPayload.active,
    byteLength,
    atqa: Uint8Array.from(atqa),
    sak: Uint8Array.from(sak),
    ats: Uint8Array.from(ats),
    blockAntiColl: row?.blockAntiColl === true,
    pattern,
    seeds,
    nearProbability: readNearProbability(),
  };
}

function rotationPlan() {
  const seconds = parseIntervalSeconds($("rotate-interval").value);
  return { ...rotationContext(), intervalMs: seconds * 1000 };
}

function skipRotationWait() {
  if (rotateWait) {
    clearTimeout(rotateWait.id);
    const finish = rotateWait.finish;
    rotateWait = null;
    rotateSkip = false;
    finish();
    return;
  }
  rotateSkip = true;
}

async function applyOneNow() {
  if (busy || rotating || bursting || rotateWriting) return;
  let plan;
  try {
    plan = rotationContext();
  } catch (error) {
    setBanner(error.message, "error");
    return;
  }
  rotateWriting = true;
  renderConnection();
  renderRotation();
  try {
    const uid = nextRotationUid(plan, undefined, lastAppliedUid);
    const result = await writeUidToDevice(plan, uid);
    if (identity) identity.reader = false;
    if (result.blockAntiColl && uid.length === 4) {
      pushLog("! Anticollisione dal blocco 0 attiva: un lettore può ignorare l’UID ruotato.");
    }
    rememberRotatedUid(uid, plan, "once");
  } catch (error) {
    const message = error instanceof ChameleonError ? error.message : error?.message || "Errore di scrittura";
    setBanner(message, "error");
    pushLog(`! ${message}`);
  } finally {
    rotateWriting = false;
    renderConnection();
    renderRotation();
  }
}

function renderCard() {
  const pill = $("card-pill");
  const summary = $("card-summary");
  if (!pill || !summary) return;
  if (!cardTemplate) {
    pill.textContent = "nessuna";
    summary.textContent = "Nessuna scheda. La rotazione cambia UID, ATQA e SAK dello slot, senza i settori.";
    return;
  }
  const atqa = formatAtqa(cardTemplate.atqa);
  pill.textContent = cardOnDevice ? "sullo slot" : "pronta";
  summary.textContent = `${cardTemplate.name}: MIFARE Classic 1K, 64 blocchi. UID ${toHex(cardTemplate.uid)}, ATQA ${atqa.raw}, SAK ${toHex(cardTemplate.sak)}. Resta in memoria per Genera, Play e Raffica: a ogni UID si riscrive il dump e cambia solo il blocco 0.`;
}

async function writeUidToDevice(plan, uid) {
  if (!cardTemplate) {
    return link.applyEconfig({
      slot: plan.slot,
      uid,
      atqa: plan.atqa,
      sak: plan.sak,
      nick: "",
    });
  }
  await applyTemplateUid(cardTemplate, uid, {
    prepareSlot: () => link.ensureClassicSlot(plan.slot),
    writeBlocks: (blocks) =>
      link.writeMf1EmuBlocks(blocks, 0, (start, count) => {
        if (bursting) return;
        setBanner(`Scrittura blocchi ${start + 1}–${start + count} di ${blocks.length}…`, "");
      }),
    writeAntiColl: (anti) => link.writeEconfigUid(anti),
  });
  cardOnDevice = true;
  renderCard();
  return { blockAntiColl: false, notes: ["Scheda modello riscritta dal file: solo il blocco 0 è nuovo."] };
}

async function installCard(card) {
  cardTemplate = cloneCard(card);
  cardOnDevice = false;
  writeStoredCard(localStorage, cardTemplate);
  $("rotate-len").value = String(cardTemplate.uid.length);
  renderCard();
  renderConnection();
  if (!link.connected || !slotsPayload) {
    setBanner(
      `Scheda «${cardTemplate.name}» salvata su questo dispositivo. Verrà scritta sullo slot attivo appena il Chameleon è connesso.`,
      "ok",
    );
    return;
  }
  setBusy(true);
  try {
    await applyTemplateUid(cardTemplate, cardTemplate.uid, {
      prepareSlot: () => link.ensureClassicSlot(slotsPayload.active),
      writeBlocks: (blocks) =>
        link.writeMf1EmuBlocks(blocks, 0, (start, count) => {
          setBanner(`Scrittura blocchi ${start + 1}–${start + count} di ${blocks.length}…`, "");
        }),
      writeAntiColl: (anti) => link.writeEconfigUid(anti),
    });
    cardOnDevice = true;
    renderCard();
    setBanner(
      `Scheda «${card.name}» scritta sullo slot ${slotsPayload.active}. 64 blocchi, UID ${toHex(card.uid)}.`,
      "ok",
    );
  } catch (error) {
    cardOnDevice = false;
    renderCard();
    setBanner(error.message || "Scrittura della scheda non riuscita.", "error");
  } finally {
    setBusy(false);
  }
}

function clearCard() {
  cardTemplate = null;
  cardOnDevice = false;
  writeStoredCard(localStorage, null);
  renderCard();
  renderConnection();
  setBanner("Scheda modello rimossa. Lo slot sul Chameleon non è stato cancellato.", "ok");
}

async function restoreEmulatedCard(plan) {
  const uid = lastAppliedUid;
  if (!uid) return;
  if (cardTemplate) {
    await applyTemplateUid(cardTemplate, uid, {
      prepareSlot: () => link.ensureClassicSlot(plan.slot),
      writeBlocks: (blocks) => link.writeMf1EmuBlocks(blocks, 0),
      writeAntiColl: (anti) => link.writeEconfigUid(anti),
    });
    cardOnDevice = true;
    renderCard();
    return;
  }
  await link.writeEconfigUid({
    uid,
    atqa: plan.atqa,
    sak: plan.sak,
    ats: plan.ats || new Uint8Array(0),
  });
}

async function pauseHf(plan, generation) {
  const seconds = parsePauseSeconds($("rfid-pause").value);
  if (seconds <= 0 || generation !== rotateGeneration || !link.connected) return;
  hfPaused = true;
  renderRotation();
  let saved = null;
  try {
    saved = await link.readRadioEnables();
    await link.silenceForPause(saved);
    if (generation !== rotateGeneration || !link.connected) return;
    setBanner(`Nessuna carta per ${seconds} s: il lettore non riceve risposta.`, "");
    await waitOrStop(seconds * 1000, generation);
  } finally {
    if (saved && link.connected) {
      try {
        await link.restoreRadio(saved);
        if (link.connected) await restoreEmulatedCard(plan);
      } catch (error) {
        hfPaused = false;
        renderRotation();
        if (generation === rotateGeneration) throw error;
        setBanner(`Pausa interrotta, ma il ripristino della carta è fallito. ${error.message || error}`, "error");
        return;
      }
    }
    hfPaused = false;
    if (generation === rotateGeneration) renderRotation();
  }
}

async function startRotation() {
  if (busy || rotating || bursting) return;
  refreshIntervalHint();
  if (intervalProblem($("rotate-interval").value)) return;
  const generation = rotateGeneration;
  let plan;
  try {
    plan = rotationPlan();
  } catch (error) {
    setBanner(error.message, "error");
    return;
  }
  rotating = true;
  rotateNotice = false;
  rotateWarnShown = false;
  renderConnection();
  renderRotation();
  const prefixNote = plan.pattern ? ` Schema dagli esempi: ${patternMask(plan.pattern)}.` : "";
  setBanner(`Rotazione avviata sullo slot ${plan.slot}.${prefixNote}`, "");
  const fixed = plan;
  const signal = { get stopped() { return generation !== rotateGeneration; } };
  try {
    await runUidRotation({
      signal,
      readPlan: () => {
        const seconds = parseIntervalSeconds($("rotate-interval").value);
        return {
          slot: fixed.slot,
          byteLength: fixed.byteLength,
          atqa: fixed.atqa,
          sak: fixed.sak,
          blockAntiColl: fixed.blockAntiColl,
          ats: fixed.ats,
          intervalMs: seconds * 1000,
          pattern: fixed.pattern,
          seeds: fixed.seeds,
          nearProbability: readNearProbability(),
        };
      },
      apply: async (next) => {
        rotateWriting = true;
        renderRotation();
        try {
          const result = await writeUidToDevice(next, next.uid);
          if (identity) identity.reader = false;
          if (!rotateNotice && (result.blockAntiColl || next.blockAntiColl) && next.uid.length === 4) {
            rotateNotice = true;
            pushLog("! Anticollisione dal blocco 0 attiva: un lettore può ignorare l’UID ruotato.");
          }
        } finally {
          rotateWriting = false;
          if (generation === rotateGeneration) renderRotation();
        }
      },
      onApplied: (uid, next) => {
        rememberRotatedUid(uid, next);
      },
      sleep: async (ms) => {
        await waitOrStop(ms, generation);
        if (generation !== rotateGeneration) return;
        await pauseHf(fixed, generation);
      },
    });
  } catch (error) {
    if (generation !== rotateGeneration) return;
    haltRotation();
    const message = error instanceof ChameleonError ? error.message : error?.message || "Errore di scrittura";
    setBanner(`Rotazione ferma. ${message} L’ultimo UID applicato resta sullo slot.`, "error");
    pushLog(`! ${message}`);
    return;
  }
  if (generation === rotateGeneration) haltRotation();
}

function burstRate() {
  const elapsed = (performance.now() - burstStarted) / 1000;
  if (elapsed <= 0 || burstCount <= 0) return 0;
  return burstCount / elapsed;
}

async function startBurst() {
  if (busy || rotating || bursting) return;
  let plan;
  try {
    plan = rotationContext();
  } catch (error) {
    setBanner(error.message, "error");
    return;
  }
  const generation = rotateGeneration;
  bursting = true;
  burstCount = 0;
  burstStarted = performance.now();
  burstPaintAt = 0;
  rotateNotice = false;
  renderConnection();
  renderRotation();
  setBanner(`Raffica avviata sullo slot ${plan.slot}.`, "");
  let ats = new Uint8Array(0);
  let prepared = false;
  const signal = { get stopped() { return generation !== rotateGeneration || !link.connected; } };
  try {
    await runBurstLoop({
      signal,
      nextUid: () => nextRotationUid({ ...plan, nearProbability: readNearProbability() }, undefined, lastAppliedUid),
      apply: async (uid) => {
        rotateWriting = true;
        if (cardTemplate) {
          await writeUidToDevice(plan, uid);
          prepared = true;
        } else if (!prepared) {
          const result = await link.applyEconfig({
            slot: plan.slot,
            uid,
            atqa: plan.atqa,
            sak: plan.sak,
            nick: "",
          });
          ats = await link.readOpenAts();
          prepared = true;
          if (result.blockAntiColl && uid.length === 4) {
            pushLog("! Anticollisione dal blocco 0 attiva: un lettore può ignorare l’UID ruotato.");
          }
        } else {
          await link.writeEconfigUid({ uid, atqa: plan.atqa, sak: plan.sak, ats });
        }
        if (identity) identity.reader = false;
        rotateWriting = false;
      },
      onApplied: (uid) => {
        burstCount += 1;
        rememberRotatedUid(uid, { ...plan, intervalMs: 0 }, "burst");
        const rate = burstRate();
        if (burstCount === 1 || burstCount % 20 === 0) {
          setBanner(`Raffica: ${burstCount} UID, circa ${rate.toFixed(1)} al secondo.`, "");
        }
      },
      yieldNow: async () => {
        await pauseHf(plan, generation);
        if (generation !== rotateGeneration) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });
  } catch (error) {
    rotateWriting = false;
    if (generation !== rotateGeneration) return;
    haltRotation();
    const message = error instanceof ChameleonError ? error.message : error?.message || "Errore di scrittura";
    setBanner(`Raffica ferma. ${message} L’ultimo UID applicato resta sullo slot.`, "error");
    pushLog(`! ${message}`);
    renderRotation();
    return;
  }
  const stoppedHere = generation === rotateGeneration;
  if (stoppedHere) {
    bursting = false;
    rotateWriting = false;
  }
  renderRotation();
  if (slotsPayload) {
    const row = slotsPayload.slots.find((slot) => slot.slot === plan.slot);
    if (row && lastAppliedUid) {
      row.uid = lastAppliedUid;
      renderSlots(slotsPayload);
    }
  }
  const rate = burstRate();
  const hex = $("rotate-uid").textContent;
  if (stoppedHere || generation !== rotateGeneration) {
    setBanner(
      `Raffica ferma. ${burstCount} UID, circa ${rate.toFixed(1)} al secondo. Ultimo UID ${hex}.`,
      "ok",
    );
  }
  renderConnection();
}

$("btn-rotate-play").addEventListener("click", () => {
  startRotation();
});

$("btn-rotate-burst").addEventListener("click", () => {
  startBurst();
});

$("btn-rotate-next").addEventListener("click", () => {
  if (busy || rotateWriting) return;
  if (rotating) {
    skipRotationWait();
    return;
  }
  applyOneNow();
});

$("btn-rotate-stop").addEventListener("click", () => {
  if (!rotating && !bursting && !rotateWriting) return;
  haltRotation();
  const uid = $("rotate-uid").textContent;
  setBanner(
    uid && uid !== "—"
      ? `Rotazione ferma. Ultimo UID ${uid} lasciato sullo slot.`
      : "Rotazione ferma.",
    "ok",
  );
});

function downloadRotationCsv() {
  if (rotateLog.length === 0) return;
  const rows = entriesForCsv(rotateLog);
  const csv = rotationCsv(rows);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const linkEl = document.createElement("a");
  linkEl.href = url;
  linkEl.download = "uid-rotazione.csv";
  linkEl.rel = "noopener";
  document.body.append(linkEl);
  linkEl.click();
  linkEl.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

$("btn-rotate-all").addEventListener("click", () => {
  for (const entry of rotateLog) entry.selected = true;
  renderRotation();
});

$("btn-rotate-none").addEventListener("click", () => {
  for (const entry of rotateLog) entry.selected = false;
  renderRotation();
});

$("btn-rotate-csv").addEventListener("click", downloadRotationCsv);

$("btn-card-load").addEventListener("click", () => {
  const text = $("card-json").value.trim();
  if (!text) {
    setBanner("Incolla il JSON della scheda oppure apri un file.", "error");
    return;
  }
  try {
    const card = parseGuiCard(text);
    installCard(card);
  } catch (error) {
    setBanner(error.message, "error");
  }
});

$("btn-card-file").addEventListener("click", () => $("card-file").click());
$("card-file").addEventListener("change", () => {
  const file = $("card-file").files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const text = String(reader.result || "");
    $("card-json").value = text;
    try {
      installCard(parseGuiCard(text));
    } catch (error) {
      setBanner(error.message, "error");
    }
  };
  reader.readAsText(file);
});

$("btn-card-clear").addEventListener("click", () => {
  if (rotating || bursting) return;
  clearCard();
});

$("btn-seed-generate").addEventListener("click", generateFromSeeds);
$("btn-seed-clear").addEventListener("click", clearSeeds);
$("seed-uids").addEventListener("input", () => {
  rememberSeeds();
  refreshSeedHint();
});
$("rotate-interval").addEventListener("input", refreshIntervalHint);
$("rotate-len").addEventListener("change", () => {
  if (slotsPayload) syncRotationLength({ ...slotsPayload, active: slotsPayload.active });
  else renderRotation();
});

function boot() {
  const block = bluetoothBlockReason();
  if (block) setBanner(block, "error");
  fillPreset(PRESETS.demo);
  cardTemplate = readStoredCard(localStorage);
  renderCard();
  restoreSeeds();
  refreshIntervalHint();
  refreshSeedHint();
  renderRotation();
  renderConnection();
  if (import.meta.env.PROD && import.meta.env.VITE_SW === "1" && "serviceWorker" in navigator) {
    const base = import.meta.env.BASE_URL;
    navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).catch(() => {});
  }
}

boot();
