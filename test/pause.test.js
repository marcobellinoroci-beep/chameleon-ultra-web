import { test } from "node:test";
import assert from "node:assert/strict";
import {
  hfReaderSeesCard,
  initialRadioState,
  planRadioRestore,
  planRadioSilence,
  runRadioPlan,
  stepRadio,
} from "../src/pause.js";
import { builders, SENSE } from "../src/protocol.js";
import { applyTemplateUid, parseGuiCard } from "../src/card.js";

function factory() {
  const hfOn = [true, true, false, false, false, false, false, false];
  const lfOn = [true, false, true, false, false, false, false, false];
  return { active: 1, hfOn, lfOn };
}

test("spegnere solo l’HF dello slot attivo lascia la carta visibile", () => {
  const state = initialRadioState(factory());
  const stillThere = stepRadio(state, { op: "disable", slot: 1, sense: "hf" });
  assert.equal(hfReaderSeesCard(stillThere), true);
  assert.equal(stillThere.nfct, true);

  const onlyHf = initialRadioState({
    active: 2,
    hfOn: [true, true, false, false, false, false, false, false],
    lfOn: [false, false, false, false, false, false, false, false],
  });
  const hopped = stepRadio(onlyHf, { op: "disable", slot: 2, sense: "hf" });
  assert.equal(hopped.active, 1);
  assert.equal(hfReaderSeesCard(hopped), true);
});

test("la pausa spegne il radio: un lettore HF non vede nessuna carta", () => {
  const saved = factory();
  const before = initialRadioState(saved);
  assert.equal(hfReaderSeesCard(before), true);
  const commands = planRadioSilence(saved);
  const silent = runRadioPlan(before, commands);
  assert.equal(silent.nfct, false);
  assert.equal(silent.lfSense, false);
  assert.equal(hfReaderSeesCard(silent), false);
  assert.equal(silent.hfOn.some(Boolean), false);
  assert.equal(silent.lfOn.some(Boolean), false);
  assert.equal(silent.active, saved.active);

  const hfOff = commands.find((cmd) => cmd.op === "disable" && cmd.sense === "hf");
  const built = builders.setSlotEnable(hfOff.slot, SENSE.HF, false);
  assert.equal(built.cmd, 1006);
  assert.deepEqual([...built.data], [hfOff.slot - 1, SENSE.HF, 0]);
  const activate = commands[commands.length - 1];
  assert.equal(activate.op, "activate");
  assert.equal(builders.setActiveSlot(activate.slot).cmd, 1003);

  const back = runRadioPlan(silent, planRadioRestore(saved));
  assert.deepEqual(back.hfOn, saved.hfOn);
  assert.deepEqual(back.lfOn, saved.lfOn);
  assert.equal(back.active, saved.active);
  assert.equal(hfReaderSeesCard(back), true);
});

test("a fine pausa la scheda e l’UID di prima tornano identici", async () => {
  const card = parseGuiCard({
    name: "Nuovo",
    uid: "04 90 DB 7A 5B 19 90",
    sak: 8,
    atqa: [68, 0],
    ats: [],
    tag: 1001,
    data: Array.from({ length: 64 }, (_, block) => Array.from({ length: 16 }, (_, i) => (block + i) & 0xff)),
  });
  const uid = Uint8Array.from([0x04, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66]);
  const snapshot = card.blocks.map((block) => [...block]);
  let memory = null;
  const image = await applyTemplateUid(card, uid, {
    prepareSlot: async () => {
      memory = null;
    },
    writeBlocks: async (blocks) => {
      memory = blocks.map((block) => Uint8Array.from(block));
    },
    writeAntiColl: async (anti) => {
      assert.deepEqual([...anti.uid], [...uid]);
      assert.deepEqual([...anti.atqa], [68, 0]);
      assert.equal(anti.sak[0], 8);
    },
  });
  for (let block = 1; block < 64; block += 1) {
    assert.deepEqual([...memory[block]], [...card.blocks[block]]);
    assert.deepEqual([...image[block]], [...card.blocks[block]]);
  }
  assert.deepEqual([...memory[0].slice(0, 7)], [...uid]);
  assert.deepEqual([...memory[0].slice(7)], snapshot[0].slice(7));
  for (let block = 0; block < 64; block += 1) {
    assert.deepEqual([...card.blocks[block]], snapshot[block]);
  }
});
