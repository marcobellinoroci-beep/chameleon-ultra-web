/**
 * Chameleon Ultra binary framing and HF-slot command builders.
 *
 * The wire format is the same one the official CLI sends over USB serial and
 * over BLE Nordic UART. Sources (RfidResearchGroup/ChameleonUltra, main):
 *
 * - software/script/chameleon_com.py
 *     data_frame_sof = 0x11
 *     lrc_calc(): 8-bit two's complement of the byte sum
 *     make_data_frame_bytes(): struct "!BBHHHB{n}sB"
 *       [SOF][LRC1][CMD u16be][STATUS u16be][LEN u16be][LRC2][DATA][LRC3]
 *     LRC1 covers SOF, LRC2 covers the first 8 bytes, LRC3 covers everything
 *     before itself (equivalent to LRC over DATA, because earlier LRCs cancel).
 * - software/script/chameleon_enum.py  Command / Status / TagSenseType /
 *   TagSpecificType / SlotNumber.to_fw (CLI slots 1–8, firmware slots 0–7)
 * - software/script/chameleon_cmd.py
 *     set_active_slot, set_slot_tag_type, set_slot_data_default,
 *     set_slot_enable, hf14a_set_anti_coll_data, set_slot_tag_nick,
 *     get_slot_info, get_active_slot, get_enabled_slots, get_all_slot_nicks,
 *     hf14a_get_anti_coll_data, slot_data_config_save, mf1_get_emulator_config,
 *     change_device_mode
 * - firmware/application/src/data_cmd.h          opcode numbers
 * - firmware/application/src/utils/netdata.h     SOF 0x11, big-endian header
 * - firmware/application/src/app_cmd.c           HF14A set/get anti-coll payload
 * - firmware/nrf52_sdk/.../ble_nus.c             NUS base UUID and RX/TX
 * - firmware/application/src/ble_main.c          RX bytes go to data_frame_receive
 *
 * BLE (firmware/nrf52_sdk/components/ble/ble_services/ble_nus/ble_nus.c):
 *   NUS_BASE_UUID = 9E CA DC 24 0E E5 A9 E0 93 F3 A3 B5 00 00 40 6E
 *   service 0x0001, RX 0x0002 (write / write without response), TX 0x0003 (notify)
 *   → 6e400001 / 6e400002 / 6e400003 -b5a3-f393-e0a9-e50e24dcca9e
 * Device name: firmware/common/device_info.h DEVICE_NAME_STR "ChameleonUltra".
 */

export const NUS_SERVICE = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
export const NUS_RX = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
export const NUS_TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";

/** data_cmd.h / chameleon_enum.Command */
export const CMD = {
  GET_APP_VERSION: 1000,
  CHANGE_DEVICE_MODE: 1001,
  GET_DEVICE_MODE: 1002,
  SET_ACTIVE_SLOT: 1003,
  SET_SLOT_TAG_TYPE: 1004,
  SET_SLOT_DATA_DEFAULT: 1005,
  SET_SLOT_ENABLE: 1006,
  SET_SLOT_TAG_NICK: 1007,
  GET_SLOT_TAG_NICK: 1008,
  SLOT_DATA_CONFIG_SAVE: 1009,
  GET_GIT_VERSION: 1017,
  GET_ACTIVE_SLOT: 1018,
  GET_SLOT_INFO: 1019,
  GET_ENABLED_SLOTS: 1023,
  GET_DEVICE_MODEL: 1033,
  GET_ALL_SLOT_NICKS: 1038,
  MF1_WRITE_EMU_BLOCK_DATA: 4000,
  HF14A_SET_ANTI_COLL_DATA: 4001,
  MF1_GET_EMULATOR_CONFIG: 4009,
  HF14A_GET_ANTI_COLL_DATA: 4018,
};

/** chameleon_enum.Status */
export const STATUS = {
  HF_TAG_OK: 0x00,
  HF_TAG_NO: 0x01,
  HF_ERR_STAT: 0x02,
  HF_ERR_CRC: 0x03,
  HF_COLLISION: 0x04,
  HF_ERR_BCC: 0x05,
  MF_ERR_AUTH: 0x06,
  HF_ERR_PARITY: 0x07,
  HF_ERR_ATS: 0x08,
  LF_TAG_OK: 0x40,
  LF_TAG_NO_FOUND: 0x41,
  PAR_ERR: 0x60,
  DEVICE_MODE_ERROR: 0x66,
  INVALID_CMD: 0x67,
  SUCCESS: 0x68,
  NOT_IMPLEMENTED: 0x69,
  FLASH_WRITE_FAIL: 0x70,
  FLASH_READ_FAIL: 0x71,
  INVALID_SLOT_TYPE: 0x72,
};

export const STATUS_IT = {
  [STATUS.HF_TAG_OK]: "operazione HF riuscita",
  [STATUS.HF_TAG_NO]: "tag HF assente",
  [STATUS.HF_ERR_STAT]: "stato tag HF anomalo",
  [STATUS.HF_ERR_CRC]: "CRC tag HF errato",
  [STATUS.HF_COLLISION]: "collisione tag HF",
  [STATUS.HF_ERR_BCC]: "BCC dell'UID errato",
  [STATUS.MF_ERR_AUTH]: "autenticazione MIFARE fallita",
  [STATUS.HF_ERR_PARITY]: "parità tag HF errata",
  [STATUS.HF_ERR_ATS]: "ATS atteso e non ricevuto",
  [STATUS.LF_TAG_OK]: "operazione LF riuscita",
  [STATUS.LF_TAG_NO_FOUND]: "tag LF assente",
  [STATUS.PAR_ERR]: "parametri del comando non validi",
  [STATUS.DEVICE_MODE_ERROR]: "modalità del dispositivo non adatta al comando",
  [STATUS.INVALID_CMD]: "comando non supportato dal firmware",
  [STATUS.SUCCESS]: "operazione riuscita",
  [STATUS.NOT_IMPLEMENTED]: "comando non implementato",
  [STATUS.FLASH_WRITE_FAIL]: "scrittura flash fallita",
  [STATUS.FLASH_READ_FAIL]: "lettura flash fallita",
  [STATUS.INVALID_SLOT_TYPE]: "tipo di tag nello slot non valido",
};

/** chameleon_enum.TagSenseType */
export const SENSE = { UNDEFINED: 0, LF: 1, HF: 2 };

/** chameleon_enum.TagSpecificType — MIFARE Classic 1K */
export const TAG_MIFARE_1024 = 1001;

/** CLI slots are 1–8. Firmware index is slot - 1 (SlotNumber.to_fw). */
export const SLOT_MIN = 1;
export const SLOT_MAX = 8;

export const TAG_NAMES = {
  0: "non impostato",
  100: "EM410X",
  1000: "MIFARE Mini",
  1001: "MIFARE Classic 1K",
  1002: "MIFARE Classic 2K",
  1003: "MIFARE Classic 4K",
  1100: "NTAG 213",
  1101: "NTAG 215",
  1102: "NTAG 216",
  1103: "MIFARE Ultralight",
  1104: "MIFARE Ultralight C",
  1105: "Ultralight EV1 640",
  1106: "Ultralight EV1 1312",
  1107: "NTAG 210",
  1108: "NTAG 212",
  3000: "ISO14443-4",
  3001: "SEOS",
};

const MFC_TYPES = new Set([1000, 1001, 1002, 1003]);

export function isMifareClassic(tagType) {
  return MFC_TYPES.has(tagType);
}

export function tagName(tagType) {
  return TAG_NAMES[tagType] ?? `tipo HF ${tagType}`;
}

export function statusText(status) {
  return STATUS_IT[status] ?? `stato 0x${status.toString(16).padStart(2, "0")}`;
}

export class ChameleonError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = "ChameleonError";
    this.status = extra.status;
    this.cmd = extra.cmd;
  }
}

/** chameleon_com.ChameleonCom.lrc_calc */
export function lrc(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 1) sum = (sum + bytes[i]) & 0xff;
  return (0x100 - sum) & 0xff;
}

/**
 * chameleon_com.ChameleonCom.make_data_frame_bytes
 * Client-to-device status is 0x0000 (wiki/protocol).
 */
export function buildFrame(cmd, data = new Uint8Array(0), status = 0) {
  const payload = data instanceof Uint8Array ? data : Uint8Array.from(data);
  const frame = new Uint8Array(10 + payload.length);
  frame[0] = 0x11;
  frame[2] = (cmd >> 8) & 0xff;
  frame[3] = cmd & 0xff;
  frame[4] = (status >> 8) & 0xff;
  frame[5] = status & 0xff;
  frame[6] = (payload.length >> 8) & 0xff;
  frame[7] = payload.length & 0xff;
  frame.set(payload, 9);
  frame[1] = lrc(frame.subarray(0, 1));
  frame[8] = lrc(frame.subarray(0, 8));
  frame[9 + payload.length] = lrc(frame.subarray(0, 9 + payload.length));
  return frame;
}

/**
 * Streaming parser matching thread_data_receive in chameleon_com.py.
 * A bad SOF or LRC drops the current buffer and waits for the next byte.
 */
export function createParser() {
  let buffer = [];
  let pos = 0;
  let cmd = 0;
  let status = 0;
  let length = 0;

  function reset() {
    buffer = [];
    pos = 0;
    length = 0;
  }

  return {
    push(bytes) {
      const frames = [];
      for (const byte of bytes) {
        buffer.push(byte);
        if (pos < 2) {
          if (pos === 0 && buffer[0] !== 0x11) {
            reset();
            continue;
          }
          if (pos === 1 && buffer[1] !== lrc(buffer.slice(0, 1))) {
            reset();
            continue;
          }
        } else if (pos === 8) {
          if (buffer[8] !== lrc(buffer.slice(0, 8))) {
            reset();
            continue;
          }
          cmd = (buffer[2] << 8) | buffer[3];
          status = (buffer[4] << 8) | buffer[5];
          length = (buffer[6] << 8) | buffer[7];
          if (length > 4096) {
            reset();
            continue;
          }
        } else if (pos > 8 && pos === 9 + length) {
          if (buffer[pos] === lrc(buffer.slice(0, pos))) {
            frames.push({
              cmd,
              status,
              data: Uint8Array.from(buffer.slice(9, 9 + length)),
            });
          }
          reset();
          continue;
        }
        pos += 1;
      }
      return frames;
    },
  };
}

export function hexToBytes(text, { what = "valore", bytes = null } = {}) {
  const clean = String(text ?? "")
    .trim()
    .replace(/[\s:]/g, "");
  if (clean.length === 0) throw new ChameleonError(`${what} mancante`);
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) {
    throw new ChameleonError(`${what}: servono cifre esadecimali a coppie`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  if (bytes != null && out.length !== bytes) {
    throw new ChameleonError(`${what}: attesi ${bytes} byte, trovati ${out.length}`);
  }
  return out;
}

/** CLI accepts 4, 7 or 10 byte UIDs (HF14AAntiCollArgsUnit / is_valid_uid_size). */
export function parseUid(text) {
  const uid = hexToBytes(text, { what: "UID" });
  if (uid.length !== 4 && uid.length !== 7 && uid.length !== 10) {
    throw new ChameleonError("UID da 4, 7 o 10 byte (8, 14 o 20 cifre esadecimali)");
  }
  return uid;
}

export function parseAtqa(text) {
  return hexToBytes(text, { what: "ATQA", bytes: 2 });
}

export function parseSak(text) {
  return hexToBytes(text, { what: "SAK", bytes: 1 });
}

export function toHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

/**
 * CLI prints both the raw byte string and the little-endian 16-bit value a
 * reader shows: int.from_bytes(atqa, byteorder="little") in hw slot list.
 * 04 00 → 0x0004, 44 00 → 0x0044.
 */
export function atqaReaderValue(atqa) {
  return (atqa[1] << 8) | atqa[0];
}

export function formatAtqa(atqa) {
  const raw = toHex(atqa);
  const reader = atqaReaderValue(atqa).toString(16).padStart(4, "0");
  return { raw, reader: `0x${reader}` };
}

export function slotToFw(slot) {
  const n = Number(slot);
  if (!Number.isInteger(n) || n < SLOT_MIN || n > SLOT_MAX) {
    throw new ChameleonError("Slot fra 1 e 8");
  }
  return n - 1;
}

function u8(value) {
  return Uint8Array.of(value & 0xff);
}

function packSlotType(slot, tagType) {
  const fw = slotToFw(slot);
  return Uint8Array.of(fw, (tagType >> 8) & 0xff, tagType & 0xff);
}

export const builders = {
  getAppVersion: () => ({ cmd: CMD.GET_APP_VERSION, data: new Uint8Array(0) }),
  getGitVersion: () => ({ cmd: CMD.GET_GIT_VERSION, data: new Uint8Array(0) }),
  getDeviceModel: () => ({ cmd: CMD.GET_DEVICE_MODEL, data: new Uint8Array(0) }),
  getDeviceMode: () => ({ cmd: CMD.GET_DEVICE_MODE, data: new Uint8Array(0) }),
  /** mode 0 = emulatore, 1 = lettore (set_device_reader_mode). */
  changeDeviceMode: (mode) => ({ cmd: CMD.CHANGE_DEVICE_MODE, data: u8(mode ? 1 : 0) }),
  setActiveSlot: (slot) => ({ cmd: CMD.SET_ACTIVE_SLOT, data: u8(slotToFw(slot)) }),
  getActiveSlot: () => ({ cmd: CMD.GET_ACTIVE_SLOT, data: new Uint8Array(0) }),
  getSlotInfo: () => ({ cmd: CMD.GET_SLOT_INFO, data: new Uint8Array(0) }),
  getEnabledSlots: () => ({ cmd: CMD.GET_ENABLED_SLOTS, data: new Uint8Array(0) }),
  setSlotTagType: (slot, tagType) => ({ cmd: CMD.SET_SLOT_TAG_TYPE, data: packSlotType(slot, tagType) }),
  setSlotDataDefault: (slot, tagType) => ({
    cmd: CMD.SET_SLOT_DATA_DEFAULT,
    data: packSlotType(slot, tagType),
  }),
  setSlotEnable: (slot, sense, enabled) => ({
    cmd: CMD.SET_SLOT_ENABLE,
    data: Uint8Array.of(slotToFw(slot), sense & 0xff, enabled ? 1 : 0),
  }),
  /**
   * hf14a_set_anti_coll_data:
   * uidlen | uid | atqa[2] | sak | atslen | ats
   */
  /**
   * hf mf eload → mf1_write_emu_block_data, opcode 4000.
   * Payload: block_start | 16*N bytes. N is 1..31 (protocol max).
   */
  mf1WriteEmuBlocks: (start, blocks) => {
    const payload = new Uint8Array(1 + blocks.length * 16);
    payload[0] = start & 0xff;
    blocks.forEach((block, index) => payload.set(block, 1 + index * 16));
    return { cmd: CMD.MF1_WRITE_EMU_BLOCK_DATA, data: payload };
  },
  setAntiColl: (uid, atqa, sak, ats = new Uint8Array(0)) => {
    const data = new Uint8Array(1 + uid.length + 2 + 1 + 1 + ats.length);
    let o = 0;
    data[o++] = uid.length;
    data.set(uid, o);
    o += uid.length;
    data.set(atqa, o);
    o += 2;
    data[o++] = sak[0];
    data[o++] = ats.length;
    data.set(ats, o);
    return { cmd: CMD.HF14A_SET_ANTI_COLL_DATA, data };
  },
  getAntiColl: () => ({ cmd: CMD.HF14A_GET_ANTI_COLL_DATA, data: new Uint8Array(0) }),
  getMf1Config: () => ({ cmd: CMD.MF1_GET_EMULATOR_CONFIG, data: new Uint8Array(0) }),
  getAllNicks: () => ({ cmd: CMD.GET_ALL_SLOT_NICKS, data: new Uint8Array(0) }),
  getNick: (slot, sense) => ({
    cmd: CMD.GET_SLOT_TAG_NICK,
    data: Uint8Array.of(slotToFw(slot), sense & 0xff),
  }),
  setNick: (slot, sense, name) => {
    const encoded = new TextEncoder().encode(name);
    if (encoded.length > 32) throw new ChameleonError("Il nome supera 32 byte UTF-8");
    const data = new Uint8Array(2 + encoded.length);
    data[0] = slotToFw(slot);
    data[1] = sense & 0xff;
    data.set(encoded, 2);
    return { cmd: CMD.SET_SLOT_TAG_NICK, data };
  },
  saveSlots: () => ({ cmd: CMD.SLOT_DATA_CONFIG_SAVE, data: new Uint8Array(0) }),
};

export function parseVersion(data) {
  if (data.length < 2) throw new ChameleonError("Versione firmware incompleta");
  return { major: data[0], minor: data[1] };
}

export function parseSlotInfo(data) {
  if (data.length < 32) throw new ChameleonError("Risposta slot info troppo corta");
  const slots = [];
  for (let i = 0; i < 8; i += 1) {
    const o = i * 4;
    slots.push({
      hf: (data[o] << 8) | data[o + 1],
      lf: (data[o + 2] << 8) | data[o + 3],
    });
  }
  return slots;
}

export function parseEnabled(data) {
  if (data.length < 16) throw new ChameleonError("Risposta slot abilitati troppo corta");
  const slots = [];
  for (let i = 0; i < 8; i += 1) {
    slots.push({ hf: data[i * 2] !== 0, lf: data[i * 2 + 1] !== 0 });
  }
  return slots;
}

/** uidlen | uid | atqa[2] | sak | atslen | ats. Empty payload means no HF config. */
export function parseAntiColl(data) {
  if (data.length === 0) return null;
  const uidLen = data[0];
  const need = 1 + uidLen + 2 + 1 + 1;
  if (uidLen === 0 || data.length < need) throw new ChameleonError("Dati anticollisione incompleti");
  let o = 1;
  const uid = data.slice(o, o + uidLen);
  o += uidLen;
  const atqa = data.slice(o, o + 2);
  o += 2;
  const sak = data.slice(o, o + 1);
  o += 1;
  const atsLen = data[o];
  o += 1;
  if (data.length < o + atsLen) throw new ChameleonError("ATS incompleto");
  const ats = data.slice(o, o + atsLen);
  return { uid, atqa, sak, ats };
}

/**
 * get_all_slot_nicks: for each of 8 slots, hf_len | hf_utf8 | lf_len | lf_utf8.
 * Lengths are raw byte counts, no NUL terminator (cmd 1038).
 */
export function parseAllNicks(data) {
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const slots = [];
  let i = 0;
  for (let slot = 0; slot < 8; slot += 1) {
    const names = { hf: "", lf: "" };
    if (i >= data.length) {
      slots.push(names);
      continue;
    }
    const hfLen = data[i];
    i += 1;
    if (hfLen > 0 && i + hfLen <= data.length) names.hf = decoder.decode(data.slice(i, i + hfLen));
    i += hfLen;
    if (i >= data.length) {
      slots.push(names);
      continue;
    }
    const lfLen = data[i];
    i += 1;
    if (lfLen > 0 && i + lfLen <= data.length) names.lf = decoder.decode(data.slice(i, i + lfLen));
    i += lfLen;
    slots.push(names);
  }
  return slots;
}

/** mf1_get_emulator_config: 5 bytes, struct "!????B" */
export function parseMf1Config(data) {
  if (data.length < 5) throw new ChameleonError("Configurazione MIFARE incompleta");
  return {
    detection: data[0] !== 0,
    gen1a: data[1] !== 0,
    gen2: data[2] !== 0,
    blockAntiColl: data[3] !== 0,
    writeMode: data[4],
  };
}

export function hexDump(bytes) {
  return toHex(bytes);
}
