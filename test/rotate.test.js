import { test } from "node:test";
import assert from "node:assert/strict";
import {
  entriesForCsv,
  generateUids,
  inferUidPattern,
  nextRotationUid,
  nearDuplicateUid,
  parseGenerateCount,
  parseNearProbability,
  parsePauseSeconds,
  parseIntervalSeconds,
  parseSeedUids,
  patternMask,
  readStoredSeeds,
  SEED_STORAGE_KEY,
  writeStoredSeeds,
  patternSummary,
  randomUid,
  rotationCsv,
  runBurstLoop,
  runUidRotation,
} from "../src/rotate.js";
import { toHex } from "../src/protocol.js";

function fixed(bytes) {
  return () => Uint8Array.from(bytes);
}

test("UID da 4 byte: niente 08 o 88 iniziale", () => {
  let n = 0;
  const samples = [
    [0x08, 0x11, 0x22, 0x33],
    [0x88, 0x11, 0x22, 0x33],
    [0x3a, 0x7f, 0x1c, 0x92],
  ];
  const uid = randomUid(4, () => {
    const next = samples[Math.min(n, samples.length - 1)];
    n += 1;
    return Uint8Array.from(next);
  });
  assert.equal(toHex(uid), "3A7F1C92");
  assert.equal(uid[0] === 0x08 || uid[0] === 0x88, false);

  for (let i = 0; i < 200; i += 1) {
    const drawn = randomUid(4);
    assert.equal(drawn.length, 4);
    assert.notEqual(drawn[0], 0x08);
    assert.notEqual(drawn[0], 0x88);
  }
});

test("UID da 7 byte: prefisso NXP 04", () => {
  const uid = randomUid(7, fixed([0x08, 0x88, 0x00, 0x11, 0x22, 0x33]));
  assert.equal(uid.length, 7);
  assert.equal(uid[0], 0x04);
  assert.equal(toHex(uid), "04088800112233");
  for (let i = 0; i < 50; i += 1) {
    assert.equal(randomUid(7)[0], 0x04);
    assert.equal(randomUid(7).length, 7);
  }
  assert.throws(() => randomUid(10), /4 o 7/);
});

test("l’intervallo è un numero di secondi maggiore di zero", () => {
  assert.equal(parseIntervalSeconds("30"), 30);
  assert.equal(parseIntervalSeconds(" 1,5 "), 1.5);
  assert.equal(parseIntervalSeconds(0.2), 0.2);
  for (const bad of ["0", "-3", "", "   ", "abc", "NaN", "Infinity"]) {
    assert.throws(() => parseIntervalSeconds(bad), /maggiore di zero|Indica/);
  }
  assert.throws(() => parseIntervalSeconds("86401"), /86400/);
});

test("il ciclo applica solo l’UID e rispetta ATQA e SAK", async () => {
  const applied = [];
  const atqa = Uint8Array.of(0x04, 0x00);
  const sak = Uint8Array.of(0x08);
  const signal = { stopped: false };
  await runUidRotation({
    signal,
    readPlan: () => ({ byteLength: 4, intervalMs: 30_000, slot: 2, atqa, sak }),
    apply: async (plan) => {
      applied.push({
        slot: plan.slot,
        uid: toHex(plan.uid),
        atqa: toHex(plan.atqa),
        sak: toHex(plan.sak),
      });
      if (applied.length === 2) signal.stopped = true;
    },
    sleep: async () => {},
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => 0x21 + applied.length * 10 + i),
  });
  assert.equal(applied.length, 2);
  assert.deepEqual(
    applied.map((row) => row.uid),
    ["21222324", "2B2C2D2E"],
  );
  for (const row of applied) {
    assert.equal(row.slot, 2);
    assert.equal(row.atqa, "0400");
    assert.equal(row.sak, "08");
  }
});

test("Stop durante l’attesa non programma un altro UID", async () => {
  const signal = { stopped: false };
  const applied = [];
  let release = () => {};
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const loop = runUidRotation({
    signal,
    readPlan: () => ({
      byteLength: 7,
      intervalMs: 30_000,
      slot: 1,
      atqa: Uint8Array.of(0x44, 0x00),
      sak: Uint8Array.of(0x08),
    }),
    apply: async ({ uid }) => {
      applied.push(toHex(uid));
    },
    sleep: () => waiting,
    randomBytes: fixed([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]),
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(applied, ["04AABBCCDDEEFF"]);
  signal.stopped = true;
  release();
  const last = await loop;
  assert.equal(toHex(last), "04AABBCCDDEEFF");
  assert.equal(applied.length, 1);
});

test("il CSV usa le righe selezionate, oppure tutte se non c’è selezione", () => {
  // Il registro tiene il più recente in cima. Il CSV esce dal più vecchio.
  const entries = [
    { selected: true, timestamp: "2026-12-03T20:01:00.000Z", uid: "11223344", length: 4, atqa: "0400", sak: "08" },
    { selected: true, timestamp: "2026-12-03T20:00:30.000Z", uid: "04AABBCCDDEEFF", length: 7, atqa: "4400", sak: "08" },
    { selected: false, timestamp: "2026-12-03T20:00:00.000Z", uid: "3A7F1C92", length: 4, atqa: "0400", sak: "08" },
  ];
  const picked = entriesForCsv(entries);
  assert.deepEqual(picked.map((row) => row.uid), ["04AABBCCDDEEFF", "11223344"]);
  assert.equal(
    rotationCsv(picked),
    "timestamp,uid,length(bytes),atqa,sak\r\n" +
      "2026-12-03T20:00:30.000Z,04AABBCCDDEEFF,7,4400,08\r\n" +
      "2026-12-03T20:01:00.000Z,11223344,4,0400,08\r\n",
  );
  const all = entries.map((row) => ({ ...row, selected: false }));
  assert.deepEqual(
    entriesForCsv(all).map((row) => row.uid),
    ["3A7F1C92", "04AABBCCDDEEFF", "11223344"],
  );
  assert.equal(rotationCsv([]), "timestamp,uid,length(bytes),atqa,sak\r\n");
  assert.match(rotationCsv([{ timestamp: "t", uid: "AA", length: 4, atqa: "04,00", sak: "08" }]), /"04,00"/);
});

test("ogni posizione uguale in tutti gli esempi resta fissa", () => {
  const seeds = parseSeedUids(
    [
      "0499D83A402390",
      "0433CA3A402391",
      "04347C32402390",
      "04051F52402395",
      "04AA7C32402390",
      "04BBCC3A402391",
      "0471DF52402391",
      "042EDA3A402391",
    ].join("\n"),
  );
  const pattern = inferUidPattern(seeds);
  assert.equal(pattern.length, 7);
  assert.deepEqual(pattern.fixed, [0x04, null, null, null, 0x40, 0x23, null]);
  assert.equal(patternSummary(pattern).includes("04xxxxxx4023xx"), true);
  let salt = 0;
  const drawn = generateUids(
    pattern,
    3,
    (n) => {
      salt += 1;
      return Uint8Array.from({ length: n }, (_, i) => (salt * 17 + i) & 0xff);
    },
    seeds,
  );
  for (const uid of drawn) {
    assert.equal(uid[0], 0x04);
    assert.equal(uid[4], 0x40);
    assert.equal(uid[5], 0x23);
    assert.equal(uid.length, 7);
  }
  const sharedTail = inferUidPattern(parseSeedUids("3A111111 4B111122"));
  assert.deepEqual(sharedTail.fixed, [null, 0x11, 0x11, null]);
});

test("un solo esempio tiene il primo byte, 04 se gli esempi sono NXP", () => {
  const seven = inferUidPattern(parseSeedUids("04A1B2C3D4E580"));
  assert.deepEqual(seven.fixed, [0x04, null, null, null, null, null, null]);
  const four = inferUidPattern(parseSeedUids("3A7F1C92"));
  assert.deepEqual(four.fixed, [0x3a, null, null, null]);
  const reserved = inferUidPattern(parseSeedUids("08AABBCC"));
  assert.deepEqual(reserved.fixed, [null, null, null, null]);
  let calls = 0;
  const samples = [
    [0x08, 0x01, 0x02, 0x03],
    [0x88, 0x01, 0x02, 0x03],
    [0x11, 0x22, 0x33, 0x44],
  ];
  const uid = generateUids(reserved, 1, () => {
    const next = samples[Math.min(calls, samples.length - 1)];
    calls += 1;
    return Uint8Array.from(next);
  })[0];
  assert.equal(toHex(uid), "11223344");
  assert.throws(() => parseSeedUids("04A1B2C3D4E580 3A7F1C92"), /stessa lunghezza/);
  assert.throws(() => parseGenerateCount("0"), /maggiore di zero/);
});

test("la rotazione rispetta i byte fissi, anche se non sono iniziali", () => {
  const pattern = inferUidPattern(parseSeedUids("04A1B200000001 04A1B200000002"));
  const uid = nextRotationUid({ byteLength: 7, pattern }, (n) => new Uint8Array(n).fill(0xab));
  assert.equal(toHex(uid), "04A1B2000000AB");
  const classic = inferUidPattern(parseSeedUids("3A7F1C92"));
  const uid4 = nextRotationUid({ byteLength: 4, pattern: classic }, (n) => new Uint8Array(n).fill(0x11));
  assert.equal(toHex(uid4), "3A111111");
});

test("a volte l’UID è una quasi-copia di un esempio", () => {
  const seeds = parseSeedUids(
    ["0499D83A402390", "0433CA3A402391", "04347C32402390", "042EDA3A402391"].join(" "),
  );
  const pattern = inferUidPattern(seeds);
  assert.equal(patternMask(pattern), "04xxxxxx4023xx");
  assert.equal(parseNearProbability("25"), 0.25);
  assert.equal(parsePauseSeconds("0"), 0);
  assert.equal(parsePauseSeconds("1,5"), 1.5);
  assert.throws(() => parsePauseSeconds("-1"), /pausa/);
  assert.equal(parseNearProbability("0"), 0);
  assert.throws(() => parseNearProbability("101"), /0 e 100/);

  const script = [0, 0, 0, 0x11];
  let cursor = 0;
  const randomBytes = (n) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) out[i] = script[cursor++] ?? 0;
    return out;
  };
  const near = nearDuplicateUid(pattern, seeds, randomBytes);
  assert.equal(toHex(near), "0411D83A402390");
  assert.equal(near[0], 0x04);
  assert.equal(near[4], 0x40);
  assert.equal(near[5], 0x23);

  const forced = generateUids(pattern, 1, (n) => new Uint8Array(n).fill(0x11), seeds, {
    seeds,
    nearProbability: 1,
    roll: () => 0,
  });
  const source = seeds.map((uid) => toHex(uid));
  assert.equal(source.includes(toHex(forced[0])), false);
  let distance = 0;
  const bytes = forced[0];
  for (const seed of seeds) {
    let diff = 0;
    for (let i = 0; i < seed.length; i += 1) if (seed[i] !== bytes[i]) diff += 1;
    if (diff > 0 && (distance === 0 || diff < distance)) distance = diff;
  }
  assert.equal(distance >= 1 && distance <= 2, true);
  for (let i = 0; i < pattern.fixed.length; i += 1) {
    if (pattern.fixed[i] != null) assert.equal(bytes[i], pattern.fixed[i]);
  }

  const plain = generateUids(pattern, 1, (n) => new Uint8Array(n).fill(0x11), seeds, {
    seeds,
    nearProbability: 1,
    roll: () => 1,
  });
  assert.equal(toHex(plain[0]), "04111111402311");
});

test("la raffica attende ogni scrittura e si ferma sull’ultimo UID", async () => {
  const applied = [];
  const logged = [];
  let yields = 0;
  const signal = { stopped: false };
  const last = await runBurstLoop({
    signal,
    nextUid: () => applied.length + 1,
    apply: async (uid) => {
      applied.push(uid);
      if (uid === 3) signal.stopped = true;
    },
    onApplied: (uid) => logged.push(uid),
    yieldNow: async () => {
      yields += 1;
    },
  });
  assert.deepEqual(applied, [1, 2, 3]);
  assert.deepEqual(logged, [1, 2, 3]);
  assert.equal(yields, 2);
  assert.equal(last, 3);
});

test("gli esempi si salvano e si rileggono dallo storage locale", () => {
  const memory = new Map();
  const storage = {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key),
  };
  assert.equal(readStoredSeeds(storage), "");
  assert.equal(writeStoredSeeds(storage, "04A1B2C3D4E580\n3A7F1C92"), true);
  assert.equal(readStoredSeeds(storage), "04A1B2C3D4E580\n3A7F1C92");
  assert.equal(memory.get(SEED_STORAGE_KEY), "04A1B2C3D4E580\n3A7F1C92");
  assert.equal(writeStoredSeeds(storage, "   "), true);
  assert.equal(readStoredSeeds(storage), "");
  assert.equal(memory.has(SEED_STORAGE_KEY), false);
  const broken = {
    getItem() {
      throw new Error("bloccato");
    },
    setItem() {
      throw new Error("bloccato");
    },
    removeItem() {
      throw new Error("bloccato");
    },
  };
  assert.equal(readStoredSeeds(broken), "");
  assert.equal(writeStoredSeeds(broken, "04A1B2C3D4E580"), false);
});

test("un errore di scrittura ferma il ciclo e conserva l’ultimo UID riuscito", async () => {
  const signal = { stopped: false };
  const applied = [];
  await assert.rejects(
    runUidRotation({
      signal,
      readPlan: () => ({
        byteLength: 4,
        intervalMs: 1000,
        slot: 3,
        atqa: Uint8Array.of(0x04, 0x00),
        sak: Uint8Array.of(0x08),
      }),
      apply: async ({ uid }) => {
        applied.push(toHex(uid));
        if (applied.length === 2) throw new Error("Nessuna risposta al comando 4001 (timeout)");
      },
      sleep: async () => {},
      randomBytes: (n) => Uint8Array.from({ length: n }, () => 0x42),
    }),
    /timeout/,
  );
  assert.deepEqual(applied, ["42424242", "42424242"]);
});
