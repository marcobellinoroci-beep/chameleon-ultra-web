/**
 * Make the Chameleon silent for the RFID pause, then restore the same slots.
 *
 * SET_SLOT_ENABLE (opcode 1006, CLI `hw slot disable --hf`) only stores the
 * enable flag. It does not call nfc_tag_14a_sense_switch(), so the NFCT
 * peripheral keeps answering REQA and anticollision. If that slot's other
 * band is already off, the firmware hops to the next enabled slot, which
 * still answers.
 *
 * Silence is therefore: disable HF and LF on every slot (the others first,
 * then the active one), then SET_ACTIVE_SLOT (opcode 1003). Changing slot
 * runs tag_emulation_sense_end(), which calls nrfx_nfct_uninit(), and
 * sense_run() leaves both radios off because every enable flag is false.
 * A reader gets no ATQA and no LF response until the flags are restored.
 */

export const SLOT_COUNT = 8;

function findNextEnabled(hfOn, lfOn, slot) {
  for (let step = 1; step <= SLOT_COUNT; step += 1) {
    const next = ((slot - 1 + step) % SLOT_COUNT) + 1;
    if (hfOn[next - 1] || lfOn[next - 1]) return next;
  }
  return slot;
}

function disableBand(commands, flags, active, sense) {
  for (let slot = 1; slot <= SLOT_COUNT; slot += 1) {
    if (slot !== active && flags[slot - 1]) commands.push({ op: "disable", slot, sense });
  }
  if (flags[active - 1]) commands.push({ op: "disable", slot: active, sense });
}

/** Commands that leave no slot able to answer and the NFC radio uninitialized. */
export function planRadioSilence({ active, hfOn, lfOn }) {
  const commands = [];
  disableBand(commands, hfOn, active, "hf");
  disableBand(commands, lfOn, active, "lf");
  commands.push({ op: "activate", slot: active });
  return commands;
}

/** Put back the enable map and the active slot captured before the pause. */
export function planRadioRestore({ active, hfOn, lfOn }) {
  const commands = [];
  for (let slot = 1; slot <= SLOT_COUNT; slot += 1) {
    if (hfOn[slot - 1]) commands.push({ op: "enable", slot, sense: "hf" });
    if (lfOn[slot - 1]) commands.push({ op: "enable", slot, sense: "lf" });
  }
  commands.push({ op: "activate", slot: active });
  return commands;
}

function refreshSense(state) {
  state.nfct = !!state.hfOn[state.active - 1];
  state.lfSense = !!state.lfOn[state.active - 1];
}

/**
 * One firmware step. `nfct` is true while the HF peripheral is initialized
 * and would answer REQA. Disabling a flag does not clear `nfct` unless the
 * firmware also changes slot. SET_ACTIVE_SLOT always re-runs sense.
 */
export function stepRadio(state, cmd) {
  const next = {
    active: state.active,
    hfOn: state.hfOn.slice(),
    lfOn: state.lfOn.slice(),
    nfct: state.nfct,
    lfSense: state.lfSense,
  };
  if (cmd.op === "activate") {
    next.active = cmd.slot;
    refreshSense(next);
    return next;
  }
  const band = cmd.sense === "hf" ? "hfOn" : "lfOn";
  const other = cmd.sense === "hf" ? "lfOn" : "hfOn";
  next[band][cmd.slot - 1] = cmd.op === "enable";
  if (cmd.op === "disable" && next.active === cmd.slot && !next[other][cmd.slot - 1]) {
    const hop = findNextEnabled(next.hfOn, next.lfOn, cmd.slot);
    if (hop !== cmd.slot) {
      next.active = hop;
      refreshSense(next);
    }
  }
  return next;
}

export function initialRadioState({ active, hfOn, lfOn }) {
  const state = {
    active,
    hfOn: hfOn.slice(),
    lfOn: lfOn.slice(),
    nfct: false,
    lfSense: false,
  };
  refreshSense(state);
  return state;
}

export function runRadioPlan(state, commands) {
  return commands.reduce(stepRadio, state);
}

/** An HF reader sees a card only while the NFCT peripheral is sensing. */
export function hfReaderSeesCard(state) {
  return state.nfct === true;
}
