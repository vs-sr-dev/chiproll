const assert = require("node:assert/strict");
const E = require("./exporters");
const M = require("./chipModel");

function session(chip, patternCount = 1, stepCounts = []) {
  const ids = Array.from({ length: patternCount }, (_, i) => `P${i + 1}`);
  return {
    activeChip: chip,
    bpm: 120,
    channelGlobals: Object.fromEntries(M.channelIdsForChip(chip).map((id) => [id, { muted: false, solo: false }])),
    patterns: Object.fromEntries(ids.map((id, i) => [id, M.createEmptyPattern(id, chip, stepCounts[i] ?? 8)])),
    patternOrder: ids,
    song: ids.slice(),
    currentPatternId: "P1",
  };
}
function put(s, patternId, channelId, rowIndex, step, cont = false) {
  const data = s.patterns[patternId].channels[channelId];
  const channel = M.channelFor(s.activeChip, channelId, data.audc);
  M.setEntry(data, M.createEntry(channel, channel.rows[rowIndex], step, cont));
}
const rowBytes = (text) => text.split("\n").filter((l) => / ; step /.test(l)).map((l) => l.match(/\$\w\w/g).join(" "));

// 1) Tempo: il valore 8.8 riproduce il BPM entro lo 0,3% su tutta la gamma.
for (let bpm = 40; bpm <= 300; bpm += 1) {
  const s = { ...session("NES"), bpm };
  const fp = parseInt(/NTSC_FP = \$(\w{4})/.exec(E.buildCa65Assembly(s).text)[1], 16) / 256;
  const played = (60.0988 * 15) / fp;
  assert.ok(Math.abs(played / bpm - 1) < 0.003, `${bpm} -> ${played}`);
}

// 2) NES: run-length con legature e ribattute.
{
  const s = session("NES");
  put(s, "P1", "pulse1", 0, 0);
  put(s, "P1", "pulse1", 0, 1, true);
  put(s, "P1", "pulse1", 0, 2);
  const { text } = E.buildCa65Assembly(s);
  assert.match(text, /pulse1_data:\n {2}\.byte NOTE_C7, \$02\n {2}\.byte NOTE_C7, \$01\n {2}\.byte NOTE_REST, \$05\n {2}\.byte \$00/);
}

// 3) TIA / POKEY: attacchi marcati, anche al primo step di un pattern.
{
  const s = session("TIA");
  put(s, "P1", "tia1", 5, 0, true); // resto di una nota spezzata dal bordo
  put(s, "P1", "tia1", 5, 1, true);
  const rows = rowBytes(E.buildTiaCa65Assembly(s).text);
  assert.match(rows[0], /^\$\w\w \$0C \$8F /);
  assert.match(rows[1], /^\$\w\w \$0C \$0F /);
  assert.equal(rows[2], "$00 $00 $00 $00 $00 $00");

  const p = session("POKEY");
  p.patterns.P1.channels.pokey2.audc = 0xC0;
  put(p, "P1", "pokey1", 5, 0);
  put(p, "P1", "pokey2", 5, 0);
  put(p, "P1", "pokey2", 5, 1, true);
  const bytes = rowBytes(E.buildPokeyCa65Assembly(p).text);
  assert.match(bytes[0], /^\$\w\w \$AF \$\w\w \$CF \$00 \$00 \$00 \$00 \$03$/);
  assert.match(bytes[1], /^\$00 \$00 \$\w\w \$CF .* \$00$/);
}

// 4) Song vuota = rack in ordine, in ogni formato.
{
  const s = { ...session("NES", 2), song: [] };
  assert.match(E.buildCa65Assembly(s).text, /song_order:\n {2}\.byte \$00, \$01\n {2}\.byte \$FF/);
  assert.match(E.buildFamiTrackerText(s).text, /ORDER 01 : 01 01 01 01 01/);
}

// 5) Limiti: mai file fuori formato, sempre un avviso.
{
  const s = session("NES", 300);
  const ft = E.buildFamiTrackerText(s);
  assert.equal(ft.text.match(/^PATTERN /gm).length, 128);
  assert.equal(ft.text.match(/^ORDER /gm).length, 128);
  assert.doesNotMatch(ft.text, /^PATTERN \w{3}/m);
  assert.equal(ft.warnings.length, 2);
  assert.equal(E.buildCa65Assembly(s).text, null);
  const s200 = E.buildCa65Assembly(session("NES", 200));
  assert.ok(s200.text && s200.warnings.length === 1);
  assert.doesNotMatch(s200.text, /\.byte[^;\n]*\$\w{3}/);
  assert.deepEqual(E.buildCa65Assembly(session("NES", 20)).warnings, []);
}

// 6) FamiTracker: righe ben formate e salto del riempimento nei pattern corti.
{
  const s = session("NES", 2, [8, 16]);
  put(s, "P1", "pulse1", 0, 7);
  put(s, "P2", "noise", 0, 0);
  const { text } = E.buildFamiTrackerText(s);
  const rows = text.split("\n").filter((l) => /^ROW /.test(l));
  assert.equal(rows.length, 32);
  const cell = "(?:[A-G][-#][0-7]|[0-9A-F]-#|---|\\.\\.\\.) (?:00|\\.\\.) [F.] (?:D00|\\.\\.\\.)";
  const grammar = new RegExp(`^ROW [0-9A-F]{2}(?: : ${cell}){5}$`);
  for (const row of rows) assert.match(row, grammar);
  assert.deepEqual(rows.map((row, i) => (row.includes("D00") ? i : -1)).filter((i) => i >= 0), [7]);
}

// 6-ter) Solo comandi che l'importer conosce (tabella CT del suo TextExporter.cpp).
{
  const known = new Set([
    "TITLE", "AUTHOR", "COPYRIGHT", "COMMENT", "MACHINE", "FRAMERATE", "EXPANSION", "VIBRATO",
    "SPLIT", "INST2A03", "TRACK", "COLUMNS", "ORDER", "PATTERN", "ROW",
  ]);
  const s = session("NES", 2, [8, 16]);
  s.patterns.P1.label = "Intro";
  for (const line of E.buildFamiTrackerText(s).text.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    assert.ok(known.has(line.split(" ")[0]), `unknown command: ${line}`);
  }
}

// 6-bis) FamiTracker: ogni nota deve finire sullo stesso periodo che ChipRoll
//    scrive negli altri export. Nel suo sorgente la nota 45 (A-3) vale 440 Hz e
//    Pulse e Triangle usano la stessa tabella: periodo = CPU / (16 * f) - 1.
{
  const names = ["C-", "C#", "D-", "D#", "E-", "F-", "F#", "G-", "G#", "A-", "A#", "B-"];
  for (const [channelId, column] of [["pulse1", 1], ["pulse2", 2], ["triangle", 3]]) {
    const { rows } = M.channelFor("NES", channelId);
    rows.forEach((row, rowIndex) => {
      const s = session("NES");
      put(s, "P1", channelId, rowIndex, 0);
      const line = E.buildFamiTrackerText(s).text.split("\n").find((l) => l.startsWith("ROW 00"));
      const token = line.split(" : ")[column].slice(0, 3);
      const note = names.indexOf(token.slice(0, 2)) + 12 * Number(token[2]);
      const period = Math.round(1789773 / (16 * 440 * 2 ** ((note - 45) / 12)) - 1);
      const { registro } = M.getEntryAt(s.patterns.P1, channelId, 0);
      assert.ok(Math.abs(period - registro) <= 1, `${channelId} ${row.id} -> ${token}: ${period} vs ${registro}`);
    });
  }
}

// 7) JSON: frequenza reale del chip, non quella ideale.
{
  const s = session("POKEY");
  put(s, "P1", "pokey1", 0, 0);
  const snapshot = JSON.parse(E.buildGenericSessionJson(s).text);
  const [step] = snapshot.channels[0].steps;
  assert.equal(step.note, "B7");
  assert.equal(step.real_hz, 64000 / (2 * (step.register + 1)));
}

console.log("exporters.test.js: all passed");
