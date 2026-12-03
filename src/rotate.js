/**
 * Random MIFARE Classic UID rotation.
 * Pure helpers: no DOM, no Bluetooth, no network. The page drives the loop
 * with async timers so Stop and a disconnect can interrupt a wait.
 */

const MAX_INTERVAL_SECONDS = 24 * 60 * 60;

/** localStorage key for the example UIDs. Survives tab close and the installed PWA. */
export const SEED_STORAGE_KEY = "cu-hf-seed-uids";

export function readStoredSeeds(storage) {
  try {
    const value = storage.getItem(SEED_STORAGE_KEY);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

export function writeStoredSeeds(storage, text) {
  try {
    const value = String(text ?? "");
    if (!value.trim()) storage.removeItem(SEED_STORAGE_KEY);
    else storage.setItem(SEED_STORAGE_KEY, value);
    return true;
  } catch {
    return false;
  }
}

function cryptoRandom(size) {
  const bytes = new Uint8Array(size);
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    cryptoObj.getRandomValues(bytes);
    return bytes;
  }
  for (let i = 0; i < size; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return bytes;
}

function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function drawUid(byteLength, randomBytes) {
  if (byteLength === 7) {
    const uid = new Uint8Array(7);
    uid[0] = 0x04;
    uid.set(randomBytes(6), 1);
    return uid;
  }
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const uid = Uint8Array.from(randomBytes(4));
    if (uid[0] !== 0x08 && uid[0] !== 0x88) return uid;
  }
  const uid = Uint8Array.from(randomBytes(4));
  if (uid[0] === 0x08 || uid[0] === 0x88) uid[0] = 0x04;
  return uid;
}

/**
 * 4-byte UID: any first byte except 0x08 and 0x88 (cascade / reserved).
 * 7-byte UID: first byte 0x04, the NXP manufacturer prefix.
 * `previous` is skipped when the source can produce another value.
 */
export function randomUid(byteLength, randomBytes = cryptoRandom, previous = null) {
  const length = Number(byteLength);
  if (length !== 4 && length !== 7) {
    throw new Error("La rotazione usa UID da 4 o 7 byte");
  }
  let uid = drawUid(length, randomBytes);
  for (let attempt = 0; attempt < 8 && bytesEqual(uid, previous); attempt += 1) {
    uid = drawUid(length, randomBytes);
  }
  return uid;
}

function hex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function parseOneSeed(part) {
  const clean = part.replace(/[:\-]/g, "");
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error(`UID non valido: ${part}`);
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  if (bytes.length !== 4 && bytes.length !== 7) {
    throw new Error(`UID da 4 o 7 byte: ${part}`);
  }
  return bytes;
}

/** One or more UIDs, separated by spaces, commas or new lines. */
export function parseSeedUids(text) {
  const parts = String(text ?? "")
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) throw new Error("Inserisci almeno un UID di esempio.");
  const uids = parts.map(parseOneSeed);
  const length = uids[0].length;
  if (uids.some((uid) => uid.length !== length)) {
    throw new Error("Gli esempi devono avere tutti la stessa lunghezza, 4 oppure 7 byte.");
  }
  return uids;
}

export function parseGenerateCount(value) {
  const text = String(value ?? "").trim();
  if (!/^[0-9]+$/.test(text)) throw new Error("Indica quanti UID generare: un intero maggiore di zero.");
  const count = Number(text);
  if (count < 1) throw new Error("Indica quanti UID generare: un intero maggiore di zero.");
  if (count > 100) throw new Error("Puoi generarne al massimo 100 per volta.");
  return count;
}

function sameEverywhere(uids, index) {
  const byte = uids[0][index];
  return uids.every((uid) => uid[index] === byte) ? byte : null;
}

/**
 * Each byte position that is identical in every example stays fixed.
 * Positions that differ are random. One example, or several identical copies,
 * would freeze the whole UID, so only the first byte is kept.
 * A fixed 4-byte first byte of 08 or 88 is dropped. If every 7-byte example
 * starts with 04, that byte stays because it is shared.
 * `fixed[i]` is the locked byte, or null when that position is random.
 */
export function inferUidPattern(uids) {
  if (!uids?.length) throw new Error("Inserisci almeno un UID di esempio.");
  const length = uids[0].length;
  if (length !== 4 && length !== 7) throw new Error("Gli esempi devono essere UID da 4 o 7 byte.");
  if (uids.some((uid) => uid.length !== length)) {
    throw new Error("Gli esempi devono avere tutti la stessa lunghezza, 4 oppure 7 byte.");
  }
  const identical = uids.every((uid) => bytesEqual(uid, uids[0]));
  const fixed = Array.from({ length }, () => null);
  if (identical) {
    const first = uids[0][0];
    if (!(length === 4 && (first === 0x08 || first === 0x88))) fixed[0] = first;
  } else {
    for (let i = 0; i < length; i += 1) fixed[i] = sameEverywhere(uids, i);
    if (length === 4 && (fixed[0] === 0x08 || fixed[0] === 0x88)) fixed[0] = null;
  }
  return { length, fixed };
}

/** `04xxxxxx4023xx`: locked bytes in hex, xx where the position varies. */
export function patternMask(pattern) {
  let mask = "";
  for (let i = 0; i < pattern.length; i += 1) {
    mask += pattern.fixed[i] == null ? "xx" : pattern.fixed[i].toString(16).padStart(2, "0");
  }
  return mask.replace(/[a-f]/g, (ch) => ch.toUpperCase());
}

export function patternSummary(pattern) {
  const free = pattern.fixed.filter((byte) => byte == null).length;
  return `UID da ${pattern.length} byte. Schema ${patternMask(pattern)}. ${free} byte casuali.`;
}

function fillFromPattern(pattern, randomBytes) {
  const uid = new Uint8Array(pattern.length);
  const freeAt = [];
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern.fixed[i] == null) freeAt.push(i);
    else uid[i] = pattern.fixed[i];
  }
  if (freeAt.length > 0) {
    const drawn = randomBytes(freeAt.length);
    freeAt.forEach((index, i) => {
      uid[index] = drawn[i];
    });
  }
  return uid;
}

/** One UID that keeps every locked position. 4-byte results never start with 08 or 88. */
export function uidFromPattern(pattern, randomBytes = cryptoRandom, avoid = []) {
  const free = pattern.fixed.filter((byte) => byte == null).length;
  if (free <= 0) throw new Error("Lo schema copre tutto l’UID: non resta nulla da variare.");
  const banned = new Set(avoid.map((uid) => hex(uid)));
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const uid = fillFromPattern(pattern, randomBytes);
    if (pattern.length === 4 && (uid[0] === 0x08 || uid[0] === 0x88)) continue;
    if (banned.has(hex(uid))) continue;
    return uid;
  }
  throw new Error("Non riesco a generare un UID diverso dagli esempi.");
}

/** Percent 0–100. Default use in the page is 25, inside the 20–30 range. */
export function parseNearProbability(value) {
  const text = String(value ?? "")
    .trim()
    .replace("%", "")
    .replace(",", ".");
  if (!text) throw new Error("Indica la probabilità di quasi-copia, da 0 a 100.");
  const percent = Number(text);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new Error("La quasi-copia è una percentuale fra 0 e 100.");
  }
  return percent / 100;
}

function mutableIndexes(pattern) {
  const indexes = [];
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern.fixed[i] == null) indexes.push(i);
  }
  return indexes;
}

function pickDifferentByte(original, index, length, randomBytes) {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const next = randomBytes(1)[0];
    if (next === original) continue;
    if (length === 4 && index === 0 && (next === 0x08 || next === 0x88)) continue;
    return next;
  }
  let next = (original ^ 0xff) & 0xff;
  if (next === original) next = (original + 1) & 0xff;
  if (length === 4 && index === 0 && (next === 0x08 || next === 0x88)) next = 0x11;
  return next;
}

/**
 * Copy one example and change 1 or 2 bytes that the pattern does not lock.
 * Never returns an example unchanged, and never uses 08/88 as a 4-byte first byte.
 */
export function nearDuplicateUid(pattern, seeds, randomBytes = cryptoRandom, avoid = []) {
  const mutable = mutableIndexes(pattern);
  if (!seeds?.length || mutable.length === 0) {
    throw new Error("Nessuna posizione libera per una quasi-copia.");
  }
  const banned = new Set(avoid.map((uid) => hex(uid)));
  for (const seed of seeds) banned.add(hex(seed));
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const base = seeds[randomBytes(1)[0] % seeds.length];
    const changes = Math.min(mutable.length, 1 + (randomBytes(1)[0] % 2));
    const pool = mutable.slice();
    const chosen = [];
    for (let i = 0; i < changes; i += 1) {
      const at = randomBytes(1)[0] % pool.length;
      chosen.push(pool.splice(at, 1)[0]);
    }
    const uid = new Uint8Array(base);
    for (const index of chosen) {
      uid[index] = pickDifferentByte(base[index], index, pattern.length, randomBytes);
    }
    if (pattern.length === 4 && (uid[0] === 0x08 || uid[0] === 0x88)) continue;
    if (bytesEqual(uid, base) || banned.has(hex(uid))) continue;
    return uid;
  }
  throw new Error("Non riesco a generare una quasi-copia diversa dagli esempi.");
}

function defaultRoll(randomBytes) {
  return randomBytes(1)[0] / 256;
}

/**
 * With probability `nearProbability`, edit 1–2 unlocked bytes of a random example.
 * Otherwise use the per-position schema. Both paths skip exact copies of the examples.
 */
export function chooseGeneratedUid({
  pattern,
  seeds = [],
  nearProbability = 0,
  randomBytes = cryptoRandom,
  roll,
  avoid = [],
  byteLength,
  previous = null,
}) {
  const pool = avoid.slice();
  if (previous) pool.push(previous);
  for (const seed of seeds) pool.push(seed);
  const chance = Number(nearProbability) || 0;
  if (pattern && seeds.length > 0 && chance > 0) {
    const unit = roll ? roll() : defaultRoll(randomBytes);
    if (unit < chance) {
      try {
        return nearDuplicateUid(pattern, seeds, randomBytes, pool);
      } catch {
        /* schema fill below */
      }
    }
  }
  if (pattern) return uidFromPattern(pattern, randomBytes, pool);
  return randomUid(byteLength, randomBytes, previous);
}

export function generateUids(pattern, count, randomBytes = cryptoRandom, avoid = [], options = {}) {
  const total = parseGenerateCount(count);
  const pool = avoid.slice();
  const out = [];
  for (let i = 0; i < total; i += 1) {
    const uid = chooseGeneratedUid({
      pattern,
      seeds: options.seeds || [],
      nearProbability: options.nearProbability || 0,
      randomBytes,
      roll: options.roll,
      avoid: pool,
    });
    pool.push(uid);
    out.push(uid);
  }
  return out;
}

/**
 * Burst loop: generate, await the write, then the next UID. No interval.
 * Stop during a write lets that write finish and does not start another.
 * `yieldNow` gives the page a turn to paint and to see Stop.
 */
export async function runBurstLoop({ signal, nextUid, apply, onApplied, yieldNow }) {
  let last = null;
  while (!signal.stopped) {
    const uid = nextUid();
    await apply(uid);
    last = uid;
    if (onApplied) onApplied(uid);
    if (signal.stopped) break;
    if (yieldNow) await yieldNow();
  }
  return last;
}

/** Rotation UID: pattern from the seeds when Play found examples, otherwise the usual random UID. */
export function nextRotationUid(plan, randomBytes = cryptoRandom, previous = null) {
  return chooseGeneratedUid({
    pattern: plan.pattern,
    seeds: plan.seeds || [],
    nearProbability: plan.nearProbability || 0,
    randomBytes,
    roll: plan.roll,
    avoid: plan.seeds || [],
    byteLength: plan.byteLength,
    previous,
  });
}

/** Seconds HF emulation stays off between UIDs. 0 disables the pause. */
export function parsePauseSeconds(value) {
  const text = String(value ?? "")
    .trim()
    .replace(",", ".");
  if (!text) throw new Error("Indica la pausa RFID in secondi.");
  const seconds = Number(text);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error("La pausa deve essere 0 oppure un numero di secondi maggiore di zero.");
  }
  if (seconds > MAX_INTERVAL_SECONDS) {
    throw new Error("La pausa massima è 86400 secondi (24 ore).");
  }
  return seconds;
}

/** Seconds the current UID stays applied. Must be a finite number greater than 0. */
export function parseIntervalSeconds(value) {
  const text = String(value ?? "")
    .trim()
    .replace(",", ".");
  if (!text) throw new Error("Indica l’intervallo in secondi.");
  const seconds = Number(text);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error("L’intervallo deve essere un numero di secondi maggiore di zero.");
  }
  if (seconds > MAX_INTERVAL_SECONDS) {
    throw new Error("L’intervallo massimo è 86400 secondi (24 ore).");
  }
  return seconds;
}

/**
 * Applies a new UID, waits, then repeats until `signal.stopped` is true.
 * Stop during `sleep` or during `apply` finishes the current write, if one
 * is already running, and does not start another. The returned UID is the
 * last one successfully applied.
 */
export async function runUidRotation({ signal, readPlan, apply, onApplied, sleep, randomBytes, previousUid = null }) {
  let previous = previousUid;
  while (!signal.stopped) {
    const plan = readPlan();
    const uid = nextRotationUid(plan, randomBytes, previous);
    await apply({ ...plan, uid });
    previous = uid;
    if (onApplied) onApplied(uid, plan);
    if (signal.stopped) break;
    await sleep(plan.intervalMs);
  }
  return previous;
}

export const ROTATION_CSV_HEADER = "timestamp,uid,length(bytes),atqa,sak";

/**
 * Selected rows, or every row when nothing is selected.
 * The log is newest-first; the CSV is oldest-first.
 */
export function entriesForCsv(entries) {
  const selected = entries.filter((entry) => entry.selected);
  const rows = selected.length > 0 ? selected : entries;
  return rows.slice().reverse();
}

function csvField(value) {
  const text = String(value ?? "");
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** Client-side CSV. No network. Caller chooses which rows (see entriesForCsv). */
export function rotationCsv(entries) {
  const lines = [ROTATION_CSV_HEADER];
  for (const entry of entries) {
    lines.push(
      [entry.timestamp, entry.uid, entry.length, entry.atqa, entry.sak].map(csvField).join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}
