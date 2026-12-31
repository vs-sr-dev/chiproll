const assert = require("node:assert/strict");
const { writeImport, trimOverlaps, drumPeriod } = require("./importWriter");
const { quantizeTrack } = require("./quantizer");
const { getEntryAt, isTied, channelsForPattern } = require("./chipModel");

const track = (notes, isPercussion = false) => ({ isPercussion, notes });
const run = (from, count, pitch = (i) => 60 + (i % 5)) =>
  Array.from({ length: count }, (_, i) => ({ step: from + i, duration: 1, pitch: pitch(i) }));

// 1) Strumento che entra dopo il primo pattern: timbro giusto e note visibili,
//    cioe' su righe che la griglia di quel pattern mostra davvero.
for (const [chip, channels, audc] of [["TIA", ["tia1", "tia2"], 1], ["POKEY", ["pokey1", "pokey2"], 0xC0]]) {
  const { patterns, patternOrder, song } = writeImport({
    chip,
    patternLength: 32,
    finalAssignments: [
      { channel: channels[0], audc: chip === "TIA" ? 12 : 0xA0, track: track(run(0, 64, () => 72)) },
      { channel: channels[1], audc, track: track(run(32, 32)) },
    ],
  });
  assert.deepEqual(patternOrder, ["P1", "P2"]);
  assert.deepEqual(song, patternOrder);
  const late = patterns.P2.channels[channels[1]];
  assert.equal(late.notes.size, 32);
  for (const id of patternOrder) {
    for (const channel of channelsForPattern(chip, patterns[id])) {
      const visible = new Set(channel.rows.map((row) => row.id));
      for (const entry of patterns[id].channels[channel.id].notes.values()) {
        assert.ok(visible.has(entry.rowId), `${chip} ${id} ${entry.rowId} not on the grid`);
        assert.equal(entry.audc, patterns[id].channels[channel.id].audc);
      }
    }
  }
  assert.equal(late.audc, audc);
}

// 2) Due note uguali ribattute restano due, anche se l'arrotondamento le accavalla.
{
  const q = quantizeTrack(
    track([
      { pitch: 60, startTick: 60, durationTicks: 180 },
      { pitch: 60, startTick: 240, durationTicks: 120 },
    ]),
    480,
    4,
  );
  const { patterns } = writeImport({
    chip: "NES",
    patternLength: 16,
    finalAssignments: [{ channel: "pulse1", track: q }],
  });
  assert.equal(isTied(patterns.P1, "pulse1", 2), false);
  assert.ok(getEntryAt(patterns.P1, "pulse1", 1));
}

// 3) trimOverlaps: durata tagliata all'attacco dopo; stesso step, vince l'ultima.
assert.deepEqual(
  trimOverlaps([
    { step: 4, duration: 1, n: "c" },
    { step: 0, duration: 9, n: "a" },
    { step: 4, duration: 2, n: "d" },
  ]),
  [{ step: 0, duration: 4, n: "a" }, { step: 4, duration: 2, n: "d" }],
);

// 4) Batteria: cassa, rullante e hi-hat distinti, dal piu' cupo al piu' chiaro.
assert.ok(drumPeriod(36) > drumPeriod(38) && drumPeriod(38) > drumPeriod(42));
for (const [chip, channel, audc] of [["NES", "noise", null], ["TIA", "tia2", 8], ["POKEY", "pokey2", 0x80]]) {
  const { patterns } = writeImport({
    chip,
    patternLength: 8,
    finalAssignments: [{
      channel,
      audc,
      track: track([36, 38, 42].map((pitch, step) => ({ step, duration: 1, pitch })), true),
    }],
  });
  const rows = [0, 1, 2].map((step) => getEntryAt(patterns.P1, channel, step).hz);
  assert.ok(rows[0] < rows[1] && rows[1] < rows[2], `${chip}: ${rows}`);
}

// 5) Nota tenuta oltre il bordo: riattacca nel pattern dopo (note-off implicito).
{
  const { patterns, notesWritten } = writeImport({
    chip: "NES",
    patternLength: 8,
    finalAssignments: [{ channel: "pulse1", track: track([{ step: 6, duration: 4, pitch: 60 }]) }],
  });
  assert.equal(notesWritten, 4);
  assert.equal(isTied(patterns.P1, "pulse1", 7), true);
  assert.equal(isTied(patterns.P2, "pulse1", 0), false);
  assert.equal(isTied(patterns.P2, "pulse1", 1), true);
}

// 6) Due tracce sullo stesso canale: un solo timbro, e un avviso.
{
  const { patterns, warnings } = writeImport({
    chip: "TIA",
    patternLength: 16,
    finalAssignments: [
      { channel: "tia1", audc: 12, track: track(run(0, 4)) },
      { channel: "tia1", audc: 1, track: track(run(8, 4)) },
    ],
  });
  assert.equal(warnings.length, 1);
  assert.ok([...patterns.P1.channels.tia1.notes.values()].every((entry) => entry.audc === 12));
}

// 7) Basso che sta nel canale solo un'ottava sopra: si sposta tutto insieme.
{
  const { patterns } = writeImport({
    chip: "POKEY",
    patternLength: 8,
    finalAssignments: [{
      channel: "pokey1",
      audc: 0xA0,
      track: track([40, 47, 52].map((pitch, step) => ({ step, duration: 1, pitch }))),
    }],
  });
  assert.deepEqual([0, 1, 2].map((s) => getEntryAt(patterns.P1, "pokey1", s).rowId), ["E3", "B3", "E4"]);
}

console.log("importWriter.test.js: all passed");
