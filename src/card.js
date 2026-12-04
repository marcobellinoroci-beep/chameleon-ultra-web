/**
 * ChameleonUltraGUI card export → MIFARE Classic 1K emulator image.
 * Block writes use the same payload as `hf mf eload` (opcode 4000).
 */

import { parseUid } from "./protocol.js";

export const CARD_STORAGE_KEY = "cu-hf-card-template";
export const CLASSIC_1K_BLOCKS = 64;
export const BLOCK_BYTES = 16;
/** Protocol: 1 <= N <= 31 blocks per MF1_WRITE_EMU_BLOCK_DATA. */
export const EMU_BLOCKS_PER_CMD = 31;
const TAG_MIFARE_1K = 1001;

function bytesOf(block) {
  return Uint8Array.from(block);
}

/**
 * 4-byte block 0: UID in bytes 0–3, BCC = XOR of those four in byte 4.
 * Bytes 5–15 stay as in the template (SAK, ATQA, manufacturer).
 * 7-byte block 0 (NXP MF1S50 7-byte UID): UID in bytes 0–6, no BCC in the
 * block. Bytes 7–15 stay as in the template (often SAK|0x80, ATQA, manufacturer).
 */
export function block0WithUid(templateBlock, uid) {
  if (templateBlock.length !== BLOCK_BYTES) {
    throw new Error("Il blocco 0 deve essere di 16 byte.");
  }
  const block = new Uint8Array(BLOCK_BYTES);
  for (let i = 0; i < BLOCK_BYTES; i += 1) block[i] = templateBlock[i];
  if (uid.length === 4) {
    block.set(uid, 0);
    block[4] = uid[0] ^ uid[1] ^ uid[2] ^ uid[3];
    return block;
  }
  if (uid.length === 7) {
    block.set(uid, 0);
    return block;
  }
  throw new Error("Il modello accetta UID da 4 o 7 byte.");
}

/** Copy of the dump with only block 0 patched. Blocks 1–63 are new arrays with the same bytes. */
export function blocksWithUid(blocks, uid) {
  const next = blocks.map((block) => {
    const copy = new Uint8Array(BLOCK_BYTES);
    for (let i = 0; i < BLOCK_BYTES; i += 1) copy[i] = block[i];
    return copy;
  });
  next[0] = block0WithUid(blocks[0], uid);
  return next;
}

/** Independent copy. Later UID writes must read this, never replace it. */
export function cloneCard(card) {
  return {
    name: card.name,
    uid: Uint8Array.from(card.uid),
    sak: Uint8Array.from(card.sak),
    atqa: Uint8Array.from(card.atqa),
    ats: Uint8Array.from(card.ats),
    blocks: card.blocks.map((block) => Uint8Array.from(block)),
  };
}

/**
 * One UID on top of the stored template.
 * The block image is built first. `prepareSlot` may reload the slot from
 * flash and drop the previous RAM dump, so the full 64 blocks are written
 * after that, every time. The template itself is left unchanged.
 */
export async function applyTemplateUid(template, uid, { prepareSlot, writeBlocks, writeAntiColl }) {
  const blocks = blocksWithUid(template.blocks, uid);
  if (prepareSlot) await prepareSlot();
  await writeBlocks(blocks);
  await writeAntiColl({
    uid,
    atqa: template.atqa,
    sak: template.sak,
    ats: template.ats,
  });
  return blocks;
}

export function emuWriteChunks(blocks, max = EMU_BLOCKS_PER_CMD) {
  const chunks = [];
  for (let start = 0; start < blocks.length; start += max) {
    chunks.push({ start, blocks: blocks.slice(start, start + max) });
  }
  return chunks;
}

export function parseGuiCard(source) {
  let obj = source;
  if (typeof source === "string") {
    try {
      obj = JSON.parse(source);
    } catch {
      throw new Error("Il JSON della scheda non è valido.");
    }
  }
  if (!obj || typeof obj !== "object") throw new Error("Scheda non riconosciuta.");
  if (obj.tag != null && Number(obj.tag) !== TAG_MIFARE_1K) {
    throw new Error("Serve un MIFARE Classic 1K (tag 1001).");
  }
  if (!Array.isArray(obj.data) || obj.data.length !== CLASSIC_1K_BLOCKS) {
    throw new Error("La scheda deve avere 64 blocchi da 16 byte.");
  }
  const blocks = obj.data.map((row, index) => {
    if (!Array.isArray(row) || row.length !== BLOCK_BYTES) {
      throw new Error(`Blocco ${index} non è di 16 byte.`);
    }
    if (row.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw new Error(`Blocco ${index} contiene un byte non valido.`);
    }
    return bytesOf(row);
  });
  const uid = parseUid(String(obj.uid ?? ""));
  if (!Array.isArray(obj.atqa) || obj.atqa.length !== 2) {
    throw new Error("ATQA mancante: servono due byte.");
  }
  const atqa = bytesOf(obj.atqa);
  const sak = Uint8Array.of(Number(obj.sak) & 0xff);
  const ats = Array.isArray(obj.ats) ? bytesOf(obj.ats) : new Uint8Array(0);
  return {
    name: String(obj.name || "Scheda").slice(0, 32),
    uid,
    sak,
    atqa,
    ats,
    blocks,
  };
}

export function serializeCard(card) {
  return JSON.stringify({
    name: card.name,
    uid: [...card.uid].map((b) => b.toString(16).padStart(2, "0")).join(""),
    sak: card.sak[0],
    atqa: [...card.atqa],
    ats: [...card.ats],
    tag: TAG_MIFARE_1K,
    blocks: card.blocks.map((block) => [...block]),
  });
}

export function readStoredCard(storage) {
  try {
    const raw = storage.getItem(CARD_STORAGE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    return parseGuiCard({
      name: saved.name,
      uid: saved.uid,
      sak: saved.sak,
      atqa: saved.atqa,
      ats: saved.ats,
      tag: saved.tag,
      data: saved.blocks,
    });
  } catch {
    return null;
  }
}

export function writeStoredCard(storage, card) {
  try {
    if (!card) storage.removeItem(CARD_STORAGE_KEY);
    else storage.setItem(CARD_STORAGE_KEY, serializeCard(card));
    return true;
  } catch {
    return false;
  }
}
