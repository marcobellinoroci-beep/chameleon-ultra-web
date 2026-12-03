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

/**
 * Default inference: the first byte is the manufacturer and stays fixed.
 * Every following byte is random. Examples must share that first byte.
 * A 4-byte manufacturer of 08 or 88 is not kept (those values are not a
 * single-size UID). A 7-byte example that starts with 04 keeps 04.
 */
export function inferUidPattern(uids) {
  if (!uids?.length) throw new Error("Inserisci almeno un UID di esempio.");
  const length = uids[0].length;
  if (length !== 4 && length !== 7) throw new Error("Gli esempi devono essere UID da 4 o 7 byte.");
  if (uids.some((uid) => uid.length !== length)) {
    throw new Error("Gli esempi devono avere tutti la stessa lunghezza, 4 oppure 7 byte.");
  }
  const manufacturer = uids[0][0];
  if (uids.some((uid) => uid[0] !== manufacturer)) {
    throw new Error("Gli esempi devono avere lo stesso primo byte, quello del produttore.");
  }
  const invalid4 = length === 4 && (manufacturer === 0x08 || manufacturer === 0x88);
  const prefix = invalid4 ? new Uint8Array(0) : Uint8Array.of(manufacturer);
  return { length, prefix };
}

export function patternSummary(pattern) {
  const free = pattern.length - pattern.prefix.length;
  if (!pattern.prefix.length) {
    return `UID da ${pattern.length} byte. Il primo byte 08 o 88 non si tiene: viene sorteggiato un primo byte ammesso, gli altri sono casuali.`;
  }
  return `UID da ${pattern.length} byte. Primo byte fisso ${hex(pattern.prefix)} (produttore). ${free} byte casuali.`;
}

function fillFromPattern(pattern, randomBytes) {
  const uid = new Uint8Array(pattern.length);
  uid.set(pattern.prefix, 0);
  const free = pattern.length - pattern.prefix.length;
  if (free > 0) uid.set(randomBytes(free), pattern.prefix.length);
  return uid;
}

/** One UID that keeps the prefix. 4-byte results never start with 08 or 88. */
export function uidFromPattern(pattern, randomBytes = cryptoRandom, avoid = []) {
  const free = pattern.length - pattern.prefix.length;
  if (free <= 0) throw new Error("Il prefisso copre tutto l’UID: non resta nulla da variare.");
  const banned = new Set(avoid.map((uid) => hex(uid)));
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const uid = fillFromPattern(pattern, randomBytes);
    if (pattern.length === 4 && (uid[0] === 0x08 || uid[0] === 0x88)) continue;
    if (banned.has(hex(uid))) continue;
    return uid;
  }
  throw new Error("Non riesco a generare un UID diverso dagli esempi.");
}

export function generateUids(pattern, count, randomBytes = cryptoRandom, avoid = []) {
  const total = parseGenerateCount(count);
  const pool = avoid.slice();
  const out = [];
  for (let i = 0; i < total; i += 1) {
    const uid = uidFromPattern(pattern, randomBytes, pool);
    pool.push(uid);
    out.push(uid);
  }
  return out;
}

/** Rotation UID: pattern from the seeds when Play found examples, otherwise the usual random UID. */
export function nextRotationUid(plan, randomBytes = cryptoRandom, previous = null) {
  if (plan.pattern) {
    const avoid = previous ? [previous] : [];
    return uidFromPattern(plan.pattern, randomBytes, avoid);
  }
  return randomUid(plan.byteLength, randomBytes, previous);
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
