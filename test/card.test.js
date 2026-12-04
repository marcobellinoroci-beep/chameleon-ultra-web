import { test } from "node:test";
import assert from "node:assert/strict";
import {
  block0WithUid,
  blocksWithUid,
  emuWriteChunks,
  parseGuiCard,
  readStoredCard,
  writeStoredCard,
} from "../src/card.js";
import { builders } from "../src/protocol.js";
import { toHex } from "../src/protocol.js";

const block0 = Uint8Array.from([
  4, 71, 197, 122, 91, 25, 144, 136, 0, 68, 162, 204, 53, 175, 165, 29,
]);

test("il blocco 0 da 7 byte cambia solo l’UID e lascia il resto", () => {
  const uid = Uint8Array.from([0x04, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
  const next = block0WithUid(block0, uid);
  assert.equal(toHex(next.slice(0, 7)), "04AABBCCDDEEFF");
  assert.deepEqual([...next.slice(7)], [...block0.slice(7)]);
});

test("il blocco 0 da 4 byte ricalcola il BCC e tiene i byte 5–15", () => {
  const template = Uint8Array.from([
    0x11, 0x22, 0x33, 0x44, 0x00, 0x08, 0x04, 0x00, 9, 10, 11, 12, 13, 14, 15, 16,
  ]);
  const uid = Uint8Array.from([0xaa, 0xbb, 0xcc, 0xdd]);
  const next = block0WithUid(template, uid);
  assert.equal(toHex(next.slice(0, 4)), "AABBCCDD");
  assert.equal(next[4], 0xaa ^ 0xbb ^ 0xcc ^ 0xdd);
  assert.deepEqual([...next.slice(5)], [...template.slice(5)]);
});

test("i blocchi 1–63 restano identici", () => {
  const trailer = Uint8Array.from(Array.from({ length: 16 }, () => 0xff));
  const blocks = [block0, trailer];
  const uid = Uint8Array.from([0x04, 1, 2, 3, 4, 5, 6]);
  const next = blocksWithUid(blocks, uid);
  assert.deepEqual([...next[1]], [...trailer]);
  assert.notDeepEqual([...next[0]], [...block0]);
  assert.deepEqual([...next[0].slice(7)], [...block0.slice(7)]);
});

test("eload spezza 64 blocchi in comandi da al massimo 31", () => {
  const blocks = Array.from({ length: 64 }, (_, n) => Uint8Array.from(Array.from({ length: 16 }, () => n)));
  const chunks = emuWriteChunks(blocks);
  assert.deepEqual(
    chunks.map((chunk) => [chunk.start, chunk.blocks.length]),
    [
      [0, 31],
      [31, 31],
      [62, 2],
    ],
  );
  const payload = builders.mf1WriteEmuBlocks(31, chunks[1].blocks);
  assert.equal(payload.cmd, 4000);
  assert.equal(payload.data[0], 31);
  assert.equal(payload.data.length, 1 + 31 * 16);
  assert.equal(payload.data[1], 31);
});

test("il JSON della GUI si legge e si salva in locale", () => {
  const card = parseGuiCard({
    name: "Nuovo",
    uid: "04 90 DB 7A 5B 19 90",
    sak: 8,
    atqa: [68, 0],
    ats: [],
    tag: 1001,
    data: Array.from({ length: 64 }, (_, n) => Array.from({ length: 16 }, () => (n === 0 ? 4 : 0))),
  });
  assert.equal(card.name, "Nuovo");
  assert.equal(toHex(card.uid), "0490DB7A5B1990");
  assert.equal(toHex(card.atqa), "4400");
  assert.equal(card.sak[0], 8);
  assert.equal(card.blocks.length, 64);
  const memory = new Map();
  const storage = {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key),
  };
  assert.equal(writeStoredCard(storage, card), true);
  const loaded = readStoredCard(storage);
  assert.equal(loaded.name, "Nuovo");
  assert.equal(toHex(loaded.uid), "0490DB7A5B1990");
  assert.equal(loaded.blocks[3][0], 0);
  assert.equal(writeStoredCard(storage, null), true);
  assert.equal(readStoredCard(storage), null);
});
