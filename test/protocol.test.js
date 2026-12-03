import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chooseWriteMode, copyCharacteristicBytes, deviceRequestOptions } from "../src/link.js";
import {
  CMD,
  NUS_SERVICE,
  STATUS,
  SENSE,
  TAG_MIFARE_1024,
  builders,
  buildFrame,
  createParser,
  parseAllNicks,
  parseAntiColl,
  parseAtqa,
  parseEnabled,
  parseMf1Config,
  parseSak,
  parseSlotInfo,
  parseUid,
  atqaReaderValue,
  toHex,
} from "../src/protocol.js";

function pyFrame(cmd, dataHex, status = 0) {
  const script = `
import struct
def lrc_calc(array):
    ret = 0
    for b in array:
        ret = (ret + b) & 0xFF
    return (0x100 - ret) & 0xFF
data = bytes.fromhex("${dataHex}")
cmd = ${cmd}
status = ${status}
frame = bytearray(struct.pack(f"!BBHHHB{len(data)}sB", 0x11, 0, cmd, status, len(data), 0, data, 0))
frame[struct.calcsize("!B")] = lrc_calc(frame[:struct.calcsize("!B")])
frame[struct.calcsize("!BBHHH")] = lrc_calc(frame[:struct.calcsize("!BBHHH")])
frame[struct.calcsize(f"!BBHHHB{len(data)}s")] = lrc_calc(frame[:struct.calcsize(f"!BBHHHB{len(data)}s")])
print(frame.hex())
`;
  const run = spawnSync("python3", ["-c", script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
}

function frameHex(cmd, data) {
  return toHex(buildFrame(cmd, data)).toLowerCase();
}

test("i frame coincidono con make_data_frame_bytes della CLI", () => {
  assert.equal(frameHex(CMD.GET_APP_VERSION, new Uint8Array()), pyFrame(1000, ""));
  assert.equal(frameHex(CMD.SET_ACTIVE_SLOT, Uint8Array.of(1)), pyFrame(1003, "01"));
  assert.equal(
    frameHex(CMD.SET_SLOT_TAG_TYPE, Uint8Array.of(0, 0x03, 0xe9)),
    pyFrame(1004, "0003e9"),
  );
  assert.equal(
    frameHex(CMD.SET_SLOT_ENABLE, Uint8Array.of(0, SENSE.HF, 1)),
    pyFrame(1006, "000201"),
  );
  assert.equal(frameHex(CMD.SLOT_DATA_CONFIG_SAVE, new Uint8Array()), pyFrame(1009, ""));
  const anticoll = builders.setAntiColl(
    parseUid("3A7F1C92"),
    parseAtqa("0400"),
    parseSak("08"),
  );
  assert.equal(frameHex(anticoll.cmd, anticoll.data), pyFrame(4001, "043a7f1c9204000800"));
  const anticoll7 = builders.setAntiColl(
    parseUid("04A1B2C3D4E580"),
    parseAtqa("4400"),
    parseSak("08"),
  );
  assert.equal(
    frameHex(anticoll7.cmd, anticoll7.data),
    pyFrame(4001, "0704a1b2c3d4e58044000800"),
  );
  const nick = builders.setNick(2, SENSE.HF, "Esempio");
  assert.equal(frameHex(nick.cmd, nick.data), pyFrame(1007, "01024573656d70696f"));
});

test("il parser ricostruisce una risposta dello stesso impacchettatore", () => {
  const payload = "03e9000000000000000000000000000000000000000000000000000000000000";
  const raw = Buffer.from(pyFrame(1019, payload, STATUS.SUCCESS), "hex");
  const noise = Buffer.concat([Buffer.from([0x00, 0x22]), raw, Buffer.from([0x99])]);
  const parser = createParser();
  const frames = parser.push(noise);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].cmd, CMD.GET_SLOT_INFO);
  assert.equal(frames[0].status, STATUS.SUCCESS);
  const info = parseSlotInfo(frames[0].data);
  assert.equal(info[0].hf, TAG_MIFARE_1024);
  assert.equal(info[0].lf, 0);
  assert.equal(info[7].hf, 0);
});

test("ATQA in ordine CLI e UID 4/7 byte", () => {
  assert.equal(atqaReaderValue(parseAtqa("0400")), 0x0004);
  assert.equal(atqaReaderValue(parseAtqa("4400")), 0x0044);
  assert.equal(parseUid("3A7F1C92").length, 4);
  assert.equal(parseUid("04 A1 B2 C3 D4 E5 80").length, 7);
  assert.throws(() => parseUid("AABB"), /4, 7 o 10/);
  assert.equal(parseSak("08")[0], 0x08);
});

test("enabled, nicks, anticoll e config MIFARE", () => {
  const enabled = parseEnabled(Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0));
  assert.equal(enabled[0].hf, true);
  assert.equal(enabled[1].hf, false);
  const nicks = parseAllNicks(Uint8Array.from([7, ...Buffer.from("Esempio"), 0]));
  assert.equal(nicks[0].hf, "Esempio");
  assert.equal(nicks[1].hf, "");
  assert.equal(nicks.length, 8);
  const ac = parseAntiColl(Uint8Array.from([0x04, 0x3a, 0x7f, 0x1c, 0x92, 0x04, 0x00, 0x08, 0x00]));
  assert.equal(toHex(ac.uid), "3A7F1C92");
  assert.equal(toHex(ac.atqa), "0400");
  assert.equal(ac.ats.length, 0);
  assert.equal(parseAntiColl(new Uint8Array()), null);
  const cfg = parseMf1Config(Uint8Array.of(0, 0, 0, 1, 0));
  assert.equal(cfg.blockAntiColl, true);
  assert.equal(cfg.gen1a, false);
});

test("requestDevice per Bluefy elenca il NUS e non usa API assenti", () => {
  const filtered = deviceRequestOptions(false);
  assert.deepEqual(filtered.optionalServices, [NUS_SERVICE]);
  assert.equal(filtered.filters[0].namePrefix, "Chameleon");
  assert.deepEqual(filtered.filters[1].services, [NUS_SERVICE]);
  assert.equal("acceptAllDevices" in filtered, false);
  const all = deviceRequestOptions(true);
  assert.equal(all.acceptAllDevices, true);
  assert.deepEqual(all.optionalServices, [NUS_SERVICE]);
  assert.equal("filters" in all, false);
  const blob = JSON.stringify({ filtered, all });
  assert.equal(blob.includes("getDevices"), false);
  assert.equal(blob.includes("watchAdvertisements"), false);
});

test("la scrittura sceglie writeValue quando manca write-without-response", () => {
  const bluefy = {
    properties: undefined,
    writeValue: () => {},
    writeValueWithResponse: () => {},
  };
  assert.equal(chooseWriteMode(bluefy), "with-response-alt");
  const chrome = {
    properties: { writeWithoutResponse: true, write: true },
    writeValueWithoutResponse: () => {},
    writeValue: () => {},
  };
  assert.equal(chooseWriteMode(chrome), "without-response");
  const onlyWrite = { writeValue: () => {} };
  assert.equal(chooseWriteMode(onlyWrite), "with-response");
  const view = new DataView(Uint8Array.of(0x11, 0xef).buffer);
  assert.equal(Buffer.from(copyCharacteristicBytes(view)).toString("hex"), "11ef");
  assert.equal(copyCharacteristicBytes(null), null);
});

test("i builder usano gli opcode della CLI", () => {
  assert.equal(builders.setActiveSlot(1).data[0], 0);
  assert.equal(builders.setActiveSlot(8).data[0], 7);
  assert.equal(builders.changeDeviceMode(0).data[0], 0);
  assert.equal(builders.changeDeviceMode(1).data[0], 1);
  assert.equal(builders.setSlotTagType(1, TAG_MIFARE_1024).cmd, 1004);
  assert.equal(builders.setSlotDataDefault(1, TAG_MIFARE_1024).cmd, 1005);
  assert.equal(builders.saveSlots().cmd, 1009);
  const hfOff = builders.setSlotEnable(3, SENSE.HF, false);
  assert.equal(hfOff.cmd, 1006);
  assert.deepEqual([...hfOff.data], [2, 2, 0]);
  assert.deepEqual([...builders.setSlotEnable(3, SENSE.HF, true).data], [2, 2, 1]);
  assert.equal(builders.getAntiColl().cmd, 4018);
});
