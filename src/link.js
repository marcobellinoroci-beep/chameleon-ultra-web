/**
 * Web Bluetooth transport for Chameleon Ultra.
 *
 * Firmware (ble_main.c nus_data_handler) feeds each NUS RX write into
 * data_frame_receive(), the same stream parser used on USB. Responses leave
 * via nus_data_response(), split to the negotiated ATT payload
 * (m_ble_nus_max_data_len, initially BLE_GATT_ATT_MTU_DEFAULT - 3 = 20).
 * This client writes in 20-byte chunks and reassembles notifications with the
 * CLI parser. One command is in flight at a time, like send_cmd_sync.
 */

import { emuWriteChunks } from "./card.js";
import { planRadioRestore, planRadioSilence } from "./pause.js";
import {
  CMD,
  NUS_RX,
  NUS_SERVICE,
  NUS_TX,
  STATUS,
  TAG_MIFARE_1024,
  SENSE,
  builders,
  buildFrame,
  createParser,
  hexDump,
  parseAllNicks,
  parseAntiColl,
  parseEnabled,
  parseMf1Config,
  parseSlotInfo,
  parseVersion,
  statusText,
  ChameleonError,
} from "./protocol.js";

const DEFAULT_TIMEOUT = 4000;
const FLASH_TIMEOUT = 12000;
/** Default ATT payload before MTU exchange: 23 - 3. Bluefy often stays here. */
const CHUNK = 20;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function bluetoothAvailable() {
  return typeof navigator !== "undefined" && !!navigator.bluetooth && window.isSecureContext;
}

export function bluetoothBlockReason() {
  const ios =
    typeof navigator !== "undefined" && /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
  if (typeof window !== "undefined" && !window.isSecureContext) {
    const filePage = typeof location !== "undefined" && location.protocol === "file:";
    if (filePage) {
      return "Pagina aperta come file. Web Bluetooth si accende solo su HTTPS o su http://127.0.0.1. Su iPhone apri la pagina in Bluefy dopo averla servita così.";
    }
    return ios
      ? "Bluefy accende Web Bluetooth su HTTPS. Un indirizzo http:// della rete locale non basta."
      : "Web Bluetooth richiede una pagina sicura: http://127.0.0.1 oppure HTTPS. Un indirizzo LAN in HTTP non basta.";
  }
  if (typeof navigator === "undefined" || !navigator.bluetooth) {
    if (ios) {
      return "Su iPhone Safari e Chrome non hanno Web Bluetooth. Apri questa pagina in Bluefy.";
    }
    return "Web Bluetooth non è disponibile in questo browser. Su Android serve Chrome. Su iPhone serve Bluefy.";
  }
  return "";
}

/**
 * Options for navigator.bluetooth.requestDevice only.
 * NUS is listed in optionalServices so getPrimaryService is allowed when the
 * filter matches the name. A second filter matches the advertised service.
 * getDevices() and watchAdvertisements() are intentionally unused.
 */
export function deviceRequestOptions(allDevices = false) {
  const optionalServices = [NUS_SERVICE];
  if (allDevices) return { acceptAllDevices: true, optionalServices };
  return {
    filters: [{ namePrefix: "Chameleon" }, { services: [NUS_SERVICE] }],
    optionalServices,
  };
}

/**
 * Bluefy often has no writeValueWithoutResponse. Chrome exposes
 * properties.writeWithoutResponse and the method. Prefer the method the
 * characteristic actually advertises, then fall back at write time.
 */
export function chooseWriteMode(rx) {
  const props = rx?.properties;
  if (props?.writeWithoutResponse === true && typeof rx.writeValueWithoutResponse === "function") {
    return "without-response";
  }
  if (typeof rx?.writeValueWithResponse === "function") return "with-response-alt";
  if (typeof rx?.writeValue === "function") return "with-response";
  if (typeof rx?.writeValueWithoutResponse === "function") return "without-response";
  return "with-response";
}

export function copyCharacteristicBytes(value) {
  if (!value) return null;
  if (typeof value.getUint8 === "function") {
    const out = new Uint8Array(value.byteLength);
    for (let i = 0; i < value.byteLength; i += 1) out[i] = value.getUint8(i);
    return out;
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  return null;
}

export class ChameleonLink {
  constructor() {
    this.device = null;
    this.server = null;
    this.rx = null;
    this.tx = null;
    this.parser = createParser();
    this.pending = null;
    this.chain = Promise.resolve();
    this.onDisconnect = null;
    this.onLog = null;
    this.writeMode = null;
  }

  get connected() {
    return !!(this.server && this.server.connected && this.rx && this.tx);
  }

  log(line) {
    if (this.onLog) this.onLog(line);
  }

  async connect({ allDevices = false } = {}) {
    const reason = bluetoothBlockReason();
    if (reason) throw new ChameleonError(reason);
    if (this.connected) return this.device.name || "ChameleonUltra";

    const device = await this.requestDevice(allDevices);
    this.device = device;
    device.addEventListener("gattserverdisconnected", () => {
      this.failPending(new ChameleonError("Connessione BLE chiusa"));
      this.rx = null;
      this.tx = null;
      this.writeMode = null;
      if (this.onDisconnect) this.onDisconnect();
    });

    this.server = await device.gatt.connect();
    await delay(300);
    const service = await this.server.getPrimaryService(NUS_SERVICE);
    this.rx = await service.getCharacteristic(NUS_RX);
    this.tx = await service.getCharacteristic(NUS_TX);
    this.parser = createParser();
    this.writeMode = chooseWriteMode(this.rx);
    this.listenForNotifications();
    if (typeof this.tx.startNotifications !== "function") {
      throw new ChameleonError("Questo browser non avvia le notifiche BLE.");
    }
    await this.tx.startNotifications();
    await delay(250);
    return device.name || "ChameleonUltra";
  }

  async requestDevice(allDevices) {
    try {
      return await navigator.bluetooth.requestDevice(deviceRequestOptions(allDevices));
    } catch (error) {
      if (!allDevices && error?.name === "TypeError") {
        return navigator.bluetooth.requestDevice(deviceRequestOptions(true));
      }
      throw error;
    }
  }

  listenForNotifications() {
    const handler = (event) => this.onNotify(event);
    if (typeof this.tx.addEventListener === "function") {
      this.tx.addEventListener("characteristicvaluechanged", handler);
    } else {
      this.tx.oncharacteristicvaluechanged = handler;
    }
  }

  async disconnect() {
    this.failPending(new ChameleonError("Disconnesso"));
    try {
      if (this.tx) await this.tx.stopNotifications();
    } catch {
      /* already gone */
    }
    this.rx = null;
    this.tx = null;
    this.writeMode = null;
    if (this.device?.gatt?.connected) this.device.gatt.disconnect();
  }

  onNotify(event) {
    const view = event?.target?.value;
    const chunk = copyCharacteristicBytes(view);
    if (!chunk || chunk.length === 0) return;
    const frames = this.parser.push(chunk);
    for (const frame of frames) {
      this.log(`← cmd ${frame.cmd} ${statusText(frame.status)} ${hexDump(frame.data)}`);
      if (this.pending && frame.cmd === this.pending.cmd) {
        const { resolve } = this.pending;
        this.pending = null;
        resolve(frame);
      }
    }
  }

  failPending(error) {
    if (!this.pending) return;
    const { reject } = this.pending;
    this.pending = null;
    reject(error);
  }

  enqueue(fn) {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  async transact(cmd, data = new Uint8Array(0), timeout = DEFAULT_TIMEOUT) {
    return this.enqueue(() => this.transactNow(cmd, data, timeout));
  }

  async transactNow(cmd, data, timeout) {
    if (!this.connected) throw new ChameleonError("Chameleon non connesso");
    if (this.pending) throw new ChameleonError("Comando già in corso");
    const frame = buildFrame(cmd, data, 0);
    this.log(`→ cmd ${cmd} ${hexDump(data)}`);
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending && this.pending.cmd === cmd) {
          this.pending = null;
          reject(new ChameleonError(`Nessuna risposta al comando ${cmd} (timeout)`));
        }
      }, timeout);
      this.pending = {
        cmd,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
    await this.writeFrame(frame);
    const frameResp = await response;
    if (frameResp.status === STATUS.INVALID_CMD) {
      throw new ChameleonError("Il firmware non supporta questo comando. Aggiorna il Chameleon Ultra.", {
        status: frameResp.status,
        cmd,
      });
    }
    return frameResp;
  }

  async writeFrame(frame) {
    if (!this.writeMode) this.writeMode = chooseWriteMode(this.rx);
    for (let i = 0; i < frame.length; i += CHUNK) {
      const copy = new Uint8Array(frame.subarray(i, Math.min(frame.length, i + CHUNK)));
      await this.writeChunk(copy);
      if (i + CHUNK < frame.length) await delay(20);
    }
  }

  async writeChunk(bytes) {
    const order = ["without-response", "with-response-alt", "with-response"];
    const start = order.indexOf(this.writeMode);
    const modes = start === -1 ? order : order.slice(start).concat(order.slice(0, start));
    let lastError = null;
    for (const mode of modes) {
      try {
        await this.invokeWrite(mode, bytes);
        this.writeMode = mode;
        return;
      } catch (error) {
        lastError = error;
        const name = error?.name || "";
        const retry =
          name === "TypeError" ||
          name === "NotSupportedError" ||
          name === "InvalidStateError" ||
          name === "NetworkError";
        if (!retry) throw error;
      }
    }
    throw lastError || new ChameleonError("Scrittura BLE non riuscita");
  }

  async invokeWrite(mode, bytes) {
    if (mode === "without-response") {
      if (typeof this.rx.writeValueWithoutResponse !== "function") {
        throw new TypeError("writeValueWithoutResponse assente");
      }
      return this.rx.writeValueWithoutResponse(bytes);
    }
    if (mode === "with-response-alt") {
      if (typeof this.rx.writeValueWithResponse !== "function") {
        throw new TypeError("writeValueWithResponse assente");
      }
      return this.rx.writeValueWithResponse(bytes);
    }
    if (typeof this.rx.writeValue !== "function") throw new TypeError("writeValue assente");
    return this.rx.writeValue(bytes);
  }

  async expectOk(built, timeout = DEFAULT_TIMEOUT) {
    const resp = await this.transact(built.cmd, built.data, timeout);
    if (resp.status !== STATUS.SUCCESS) {
      throw new ChameleonError(`Comando ${built.cmd}: ${statusText(resp.status)}`, {
        status: resp.status,
        cmd: built.cmd,
      });
    }
    return resp;
  }

  async readIdentity() {
    const version = parseVersion((await this.expectOk(builders.getAppVersion())).data);
    let git = "";
    try {
      const gitResp = await this.expectOk(builders.getGitVersion());
      git = new TextDecoder().decode(gitResp.data);
    } catch {
      git = "";
    }
    let model = null;
    try {
      const modelResp = await this.expectOk(builders.getDeviceModel());
      model = modelResp.data[0];
    } catch {
      model = null;
    }
    const modeResp = await this.expectOk(builders.getDeviceMode());
    const reader = modeResp.data.length > 0 && modeResp.data[0] !== 0;
    return { version, git, model, reader };
  }

  async ensureEmulator() {
    const modeResp = await this.expectOk(builders.getDeviceMode());
    const reader = modeResp.data.length > 0 && modeResp.data[0] !== 0;
    if (!reader) return false;
    await this.expectOk(builders.changeDeviceMode(0));
    return true;
  }

  async getActiveSlotFw() {
    const resp = await this.expectOk(builders.getActiveSlot());
    if (resp.data.length < 1) throw new ChameleonError("Slot attivo assente nella risposta");
    return resp.data[0];
  }

  async setActiveSlot(slot) {
    await this.expectOk(builders.setActiveSlot(slot));
  }

  async listSlots(onProgress) {
    const info = parseSlotInfo((await this.expectOk(builders.getSlotInfo())).data);
    const enabled = parseEnabled((await this.expectOk(builders.getEnabledSlots())).data);
    const activeFw = await this.getActiveSlotFw();
    let nicks;
    try {
      nicks = parseAllNicks((await this.expectOk(builders.getAllNicks())).data);
    } catch (error) {
      if (error instanceof ChameleonError && error.status === STATUS.INVALID_CMD) {
        nicks = await this.readNicksOneByOne();
      } else {
        throw error;
      }
    }

    const slots = [];
    let current = activeFw;
    try {
      for (let fw = 0; fw < 8; fw += 1) {
        if (onProgress) onProgress(fw + 1, 8);
        const row = {
          slot: fw + 1,
          hfType: info[fw].hf,
          lfType: info[fw].lf,
          hfEnabled: enabled[fw].hf,
          nick: nicks[fw]?.hf ?? "",
          uid: null,
          atqa: null,
          sak: null,
          ats: null,
          blockAntiColl: null,
          readError: "",
        };
        const readable = enabled[fw].hf && info[fw].hf !== 0;
        if (readable) {
          try {
            if (current !== fw) {
              await this.setActiveSlot(fw + 1);
              current = fw;
            }
            const acResp = await this.expectOk(builders.getAntiColl());
            const ac = parseAntiColl(acResp.data);
            if (ac) {
              row.uid = ac.uid;
              row.atqa = ac.atqa;
              row.sak = ac.sak;
              row.ats = ac.ats;
            }
            if (isClassic(info[fw].hf)) {
              try {
                const cfg = parseMf1Config((await this.expectOk(builders.getMf1Config())).data);
                row.blockAntiColl = cfg.blockAntiColl;
              } catch {
                row.blockAntiColl = null;
              }
            }
          } catch (error) {
            row.readError = error.message || "lettura anticollisione fallita";
          }
        }
        slots.push(row);
      }
    } finally {
      if (current !== activeFw) {
        await this.setActiveSlot(activeFw + 1);
      }
    }
    return { active: activeFw + 1, slots };
  }

  async readNicksOneByOne() {
    const nicks = [];
    for (let slot = 1; slot <= 8; slot += 1) {
      const resp = await this.transact(CMD.GET_SLOT_TAG_NICK, builders.getNick(slot, SENSE.HF).data);
      let hf = "";
      if (resp.status === STATUS.SUCCESS) hf = new TextDecoder().decode(resp.data);
      nicks.push({ hf, lf: "" });
    }
    return nicks;
  }

  /**
   * Mirrors `hf mf econfig -s N --uid --atqa --sak` plus, when the slot is not
   * already MIFARE Classic 1K, `hw slot type` (SET_SLOT_TAG_TYPE + SET_SLOT_DATA_DEFAULT)
   * and `hw slot enable --hf`. The CLI restores the previous active slot afterwards.
   */
  async applyEconfig({ slot, uid, atqa, sak, nick }) {
    const switched = await this.ensureEmulator();
    const info = parseSlotInfo((await this.expectOk(builders.getSlotInfo())).data);
    const enabled = parseEnabled((await this.expectOk(builders.getEnabledSlots())).data);
    const previous = (await this.getActiveSlotFw()) + 1;
    const fw = slot - 1;
    const notes = [];
    if (switched) notes.push("Modalità impostata su emulatore.");

    if (info[fw].hf !== TAG_MIFARE_1024) {
      await this.expectOk(builders.setSlotTagType(slot, TAG_MIFARE_1024), FLASH_TIMEOUT);
      await this.expectOk(builders.setSlotDataDefault(slot, TAG_MIFARE_1024), FLASH_TIMEOUT);
      notes.push("Slot impostato su MIFARE Classic 1K e inizializzato.");
    }
    if (!enabled[fw].hf || info[fw].hf !== TAG_MIFARE_1024) {
      await this.expectOk(builders.setSlotEnable(slot, SENSE.HF, true));
      notes.push("HF dello slot abilitato.");
    }

    let blockAntiColl = null;
    try {
      await this.setActiveSlot(slot);
      let ats = new Uint8Array(0);
      try {
        const current = parseAntiColl((await this.expectOk(builders.getAntiColl())).data);
        if (current?.ats?.length) ats = current.ats;
      } catch {
        ats = new Uint8Array(0);
      }
      await this.expectOk(builders.setAntiColl(uid, atqa, sak, ats));
      notes.push(`econfig scritto sullo slot ${slot}.`);

      const trimmed = nick.trim();
      if (trimmed) {
        await this.expectOk(builders.setNick(slot, SENSE.HF, trimmed));
        notes.push(`Nome HF: ${trimmed}.`);
      }

      try {
        blockAntiColl = parseMf1Config((await this.expectOk(builders.getMf1Config())).data).blockAntiColl;
      } catch {
        blockAntiColl = null;
      }
      if (previous !== slot) {
        notes.push(`Slot attivo ripristinato a ${previous}, come fa la CLI dopo econfig.`);
      }
      notes.push("La modifica anticollisione è in RAM finché non salvi in flash.");
    } finally {
      if (previous !== slot) await this.setActiveSlot(previous);
    }
    return { notes, blockAntiColl, active: previous === slot ? slot : previous };
  }

  /**
   * Steady-state burst write: one econfig (set anti-collision) and nothing else.
   * The caller awaits it before starting the next UID, so commands do not overlap.
   * `ats` is the value already on the slot; pass an empty array when there is none.
   */
  async writeEconfigUid({ uid, atqa, sak, ats = new Uint8Array(0) }) {
    await this.expectOk(builders.setAntiColl(uid, atqa, sak, ats));
  }

  /**
   * hw slot enable/disable. Opcode 1006 SET_SLOT_ENABLE.
   * This only stores the flag. The NFC radio stays up until a slot change
   * runs sense_end (see silenceForPause).
   */
  async setHfEnabled(slot, enabled) {
    await this.expectOk(builders.setSlotEnable(slot, SENSE.HF, enabled));
  }

  async readRadioEnables() {
    const enabled = parseEnabled((await this.expectOk(builders.getEnabledSlots())).data);
    const active = (await this.getActiveSlotFw()) + 1;
    return {
      active,
      hfOn: enabled.map((row) => row.hf),
      lfOn: enabled.map((row) => row.lf),
    };
  }

  async runRadioCommands(commands) {
    for (const cmd of commands) {
      if (cmd.op === "activate") {
        await this.setActiveSlot(cmd.slot);
        continue;
      }
      const sense = cmd.sense === "hf" ? SENSE.HF : SENSE.LF;
      await this.expectOk(builders.setSlotEnable(cmd.slot, sense, cmd.op === "enable"));
    }
  }

  /** Disable every HF and LF slot, then force the NFC peripheral off. */
  async silenceForPause(saved) {
    await this.runRadioCommands(planRadioSilence(saved));
  }

  /** Restore the enable map and active slot from before the pause. */
  async restoreRadio(saved) {
    await this.runRadioCommands(planRadioRestore(saved));
  }

  /**
   * hf mf eload. Writes emulator memory of the slot that is already active.
   * Chunks of 31 blocks, opcode 4000 MF1_WRITE_EMU_BLOCK_DATA.
   */
  async writeMf1EmuBlocks(blocks, startBlock = 0, onChunk) {
    const chunks = emuWriteChunks(blocks);
    for (const chunk of chunks) {
      if (onChunk) onChunk(startBlock + chunk.start, chunk.blocks.length);
      await this.expectOk(
        builders.mf1WriteEmuBlocks(startBlock + chunk.start, chunk.blocks),
        FLASH_TIMEOUT,
      );
    }
  }

  /** Make the active slot MIFARE Classic 1K and HF-enabled, without wiping a loaded dump afterwards. */
  async ensureClassicSlot(slot) {
    await this.ensureEmulator();
    const info = parseSlotInfo((await this.expectOk(builders.getSlotInfo())).data);
    const enabled = parseEnabled((await this.expectOk(builders.getEnabledSlots())).data);
    const fw = slot - 1;
    if (info[fw].hf !== TAG_MIFARE_1024) {
      await this.expectOk(builders.setSlotTagType(slot, TAG_MIFARE_1024), FLASH_TIMEOUT);
      await this.expectOk(builders.setSlotDataDefault(slot, TAG_MIFARE_1024), FLASH_TIMEOUT);
    }
    if (!enabled[fw].hf || info[fw].hf !== TAG_MIFARE_1024) {
      await this.expectOk(builders.setSlotEnable(slot, SENSE.HF, true));
    }
    await this.setActiveSlot(slot);
  }

  async readOpenAts() {
    try {
      const current = parseAntiColl((await this.expectOk(builders.getAntiColl())).data);
      return current?.ats?.length ? current.ats : new Uint8Array(0);
    } catch {
      return new Uint8Array(0);
    }
  }

  async changeSlot(slot) {
    const switched = await this.ensureEmulator();
    await this.setActiveSlot(slot);
    const notes = [`Slot attivo: ${slot}.`];
    if (switched) notes.unshift("Modalità impostata su emulatore.");
    return notes;
  }

  async saveFlash() {
    await this.expectOk(builders.saveSlots(), FLASH_TIMEOUT);
  }
}

function isClassic(tagType) {
  return tagType === 1000 || tagType === 1001 || tagType === 1002 || tagType === 1003;
}
