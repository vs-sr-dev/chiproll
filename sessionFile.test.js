const assert = require("node:assert/strict");
const { serializeSession, parseSession, createHistory } = require("./sessionFile");
const M = require("./chipModel");

function session(chip = "NES") {
  const pattern = M.createEmptyPattern("P1", chip, 16);
  return {
    activeChip: chip,
    bpm: 120,
    loop: true,
    countdown: false,
    channelGlobals: Object.fromEntries(
      M.channelIdsForChip(chip).map((id) => [id, { muted: false, solo: false, collapsed: false }]),
    ),
    patterns: { P1: pattern },
    patternOrder: ["P1"],
    song: ["P1", "P1"],
    currentPatternId: "P1",
    transportMode: "song",
  };
}
const put = (state, id, rowId, step, cont = false) => {
  const data = state.patterns.P1.channels[id];
  const channel = M.channelFor(state.activeChip, id, data.audc);
  M.setEntry(data, M.createEntry(channel, channel.rows.find((r) => r.id === rowId), step, cont));
};
const json = (value) => JSON.parse(JSON.stringify(value));

// 1) Andata e ritorno, formato completo e compatto.
for (const compact of [false, true]) {
  const state = session();
  put(state, "pulse1", "C4", 0);
  put(state, "pulse1", "C4", 1, true);
  put(state, "noise", "noise-7", 3);
  const { state: back, notices } = parseSession(json(serializeSession(state, { compact })));
  assert.deepEqual(back, state);
  assert.deepEqual(notices, { transposed: 0, dropped: 0, retimbred: 0 });
}

// 2) File rovinati: errore, mai uno stato a meta'.
const good = json(serializeSession(session()));
for (const patch of [
  { version: 2 },
  { chip: "SID" },
  { bpm: "fast" },
  { patterns: undefined },
  { patterns: {} },
  { patterns: { "P1:\n .byte 0": good.patterns.P1 } },
  { patterns: { P1: { ...good.patterns.P1, stepCount: 12 } } },
  { patterns: { P1: { ...good.patterns.P1, channels: { pulse1: { notes: [{ step: 99, rowId: "C4" }] } } } } },
]) {
  assert.throws(() => parseSession({ ...good, ...patch }), Error, JSON.stringify(patch));
}
assert.throws(() => parseSession(null));

// 3) Riferimenti mancanti riparati.
{
  const { state } = parseSession({
    ...good, song: ["P1", "P9"], patternOrder: [], currentPatternId: "P9", channelGlobals: undefined, bpm: 9999,
  });
  assert.deepEqual(state.song, ["P1"]);
  assert.deepEqual(state.patternOrder, ["P1"]);
  assert.equal(state.currentPatternId, "P1");
  assert.equal(state.bpm, 300);
}

// 4) Vecchie sessioni POKEY: $E0 diventa il vero Buzz, le righe irraggiungibili
//    salgono di ottava.
{
  const old = json(serializeSession(session("POKEY")));
  old.patterns.P1.channels.pokey1 = { audc: 0xE0, notes: [{ step: 0, rowId: "E2" }] };
  old.patterns.P1.channels.pokey2 = { audc: 0xA0, notes: [{ step: 0, rowId: "E2" }] };
  const { state, notices } = parseSession(old);
  assert.equal(state.patterns.P1.channels.pokey1.audc, 0xC0);
  assert.equal(M.getEntryAt(state.patterns.P1, "pokey1", 0).rowId, "E2");
  assert.equal(M.getEntryAt(state.patterns.P1, "pokey2", 0).rowId, "E3");
  assert.equal(notices.transposed, 1);
}

// 5) Vecchi import TIA con note invisibili: si recupera il timbro delle note.
{
  const old = json(serializeSession(session("TIA")));
  old.patterns.P1.channels.tia2 = { audc: 1, notes: [{ step: 0, rowId: "tia-12-5" }] };
  const { state, notices } = parseSession(old);
  assert.equal(state.patterns.P1.channels.tia2.audc, 12);
  assert.equal(state.patterns.P1.channels.tia2.notes.size, 1);
  assert.equal(notices.retimbred, 1);
}

// 6) Undo / redo.
{
  const h = createHistory(2);
  h.reset("a", "P1");
  assert.equal(h.undo(), null);
  assert.equal(h.record("a", "P1"), false);
  h.record("b", "P2");
  assert.deepEqual(h.undo(), { json: "a", view: "P2" });
  assert.deepEqual(h.redo(), { json: "b", view: "P2" });
  h.record("c", "P2");
  h.record("c+", "P2", { coalesce: true });
  assert.equal(h.undo().json, "b");
  h.record("d", "P1");
  assert.equal(h.canRedo(), false);
  h.record("e", "P1");
  h.record("f", "P1");
  assert.equal(h.undo().json, "e");
  assert.equal(h.undo().json, "d");
  assert.equal(h.undo(), null); // limite: 2
}

console.log("sessionFile.test.js: all passed");
