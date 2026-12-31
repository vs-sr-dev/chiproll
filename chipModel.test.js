const assert = require("node:assert/strict");
const M = require("./chipModel");

const pattern = (chip, steps = 16) => M.createEmptyPattern("P1", chip, steps);

// 1) Ogni riga della griglia corrisponde a cio' che il chip suona davvero:
//    entry.hz e' la frequenza del registro, non quella ideale.
for (const [chip, audcs] of [["NES", [null]], ["TIA", [12, 1]], ["POKEY", [0xA0, 0xC0]]]) {
  for (const id of M.channelIdsForChip(chip)) {
    for (const audc of audcs) {
      const channel = M.channelFor(chip, id, audc);
      if (channel.kind === "noise") continue;
      for (const row of channel.rows) {
        const entry = M.createEntry(channel, row, 0);
        assert.equal(entry.hz, entry.nearest.hz_piu_vicino);
        assert.ok(Number.isInteger(entry.registro));
      }
    }
  }
}

// 2) POKEY: nessuna riga sotto la portata del chip (prima C2..A#2 di Pure tone
//    finivano tutte su AUDF $FF).
{
  const pure = M.channelFor("POKEY", "pokey1", 0xA0);
  assert.equal(pure.rows.at(-1).id, "B2");
  assert.equal(pure.rows[0].id, "B7");
  const lows = pure.rows.slice(-12).map((row) => M.createEntry(pure, row, 0).registro);
  assert.equal(new Set(lows).size, 12);

  const buzz = M.channelFor("POKEY", "pokey1", 0xC0);
  assert.equal(buzz.waveform, "poly4");
  const e1 = M.createEntry(buzz, buzz.rows.find((row) => row.id === "E1"), 0);
  assert.ok(Math.abs(e1.nearest.scarto_cents) < 15, `E1 buzz off by ${e1.nearest.scarto_cents}`);
}

// 3) Legature: orfane, altezza diversa e bordo pattern contano come attacchi.
{
  const p = pattern("NES");
  const channel = M.channelFor("NES", "pulse1");
  const row = (id) => channel.rows.find((r) => r.id === id);
  const put = (id, step, cont) => M.setEntry(p.channels.pulse1, M.createEntry(channel, row(id), step, cont));
  put("C4", 0, true);
  put("C4", 1, true);
  put("C4", 2, true);
  put("D4", 3, true);
  put("C4", 6, true);
  assert.equal(M.isTied(p, "pulse1", 0), false);
  assert.equal(M.isTied(p, "pulse1", 1), true);
  assert.equal(M.isTied(p, "pulse1", 3), false);
  assert.equal(M.isTied(p, "pulse1", 6), false);
  assert.equal(M.runLengthAt(p, "pulse1", 0), 3);
  // Monofonia: scrivere su uno step occupato sostituisce la nota.
  put("G4", 1, false);
  assert.equal(p.channels.pulse1.notes.size, 5);
  assert.equal(M.getEntryAt(p, "pulse1", 1).rowId, "G4");
}

// 4) Trasposizione: la parte intera si sposta insieme, se ci sta.
{
  const { rows } = M.channelFor("POKEY", "pokey1", 0xA0);
  assert.equal(M.wholeOctaveShift([60, 72], rows), 0);
  assert.equal(M.wholeOctaveShift([40, 52], rows), 12);
  assert.equal(M.rowForPitch(rows, 36).midi, 48);
}

// 5) Rumore: ogni periodo NES ha il suo clock.
{
  const channel = M.channelFor("NES", "noise");
  const clocks = channel.rows.map((row) => M.noiseSpec(channel, M.createEntry(channel, row, 0)).clockHz);
  assert.equal(new Set(clocks).size, 16);
  assert.ok(Math.abs(Math.min(...clocks) - 1789773 / 4068) < 1e-9);
}

console.log("chipModel.test.js: all passed");
