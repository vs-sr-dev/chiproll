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
