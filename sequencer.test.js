const assert = require("node:assert/strict");
const { createSequencer } = require("./sequencer");

function rig({ playlist, steps = 4, loop = false, lookahead = 0.15 }) {
  const rigState = { time: 0, loop, events: [], ended: 0, patterns: {} };
  for (const id of playlist) rigState.patterns[id] = { stepCount: steps };
  rigState.sequencer = createSequencer({
    now: () => rigState.time,
    lookahead: () => lookahead,
    stepSeconds: () => 0.1,
    getPlaylist: () => playlist.map((patternId, songIndex) => ({ patternId, songIndex })),
    getPattern: (id) => rigState.patterns[id],
    isLooping: () => rigState.loop,
    onStep: (event) => rigState.events.push(event),
    onEnd: () => { rigState.ended += 1; },
  });
  rigState.runTo = (end, dt = 0.025) => {
    while (rigState.time < end - 1e-9) {
      rigState.time += dt;
      rigState.sequencer.tick();
    }
  };
  return rigState;
}

// 1) Programma solo la finestra, non l'intera song.
{
  const r = rig({ playlist: Array(200).fill("P1"), steps: 32 });
  r.sequencer.start(0);
  assert.equal(r.events.length, 2);
  r.runTo(1);
  assert.ok(r.events.length <= 12);
}

// 2) Tutti gli step, in ordine e a passo costante anche sul giro di loop.
{
  const r = rig({ playlist: ["P1", "P2"], loop: true });
  r.sequencer.start(0);
  r.runTo(2);
  r.events.forEach((event, i) => {
    assert.ok(Math.abs(event.time - i * 0.1) < 1e-9);
    assert.equal(event.step, i % 4);
    assert.equal(event.songIndex, Math.floor(i / 4) % 2);
  });
}

// 3) Senza loop finisce una volta sola, dopo l'ultimo step; Loop acceso in
//    extremis prosegue.
{
  const r = rig({ playlist: ["P1"] });
  r.sequencer.start(0);
  r.runTo(0.35);
  assert.equal(r.ended, 0);
  r.runTo(1);
  assert.equal(r.ended, 1);
  assert.equal(r.events.length, 4);

  const late = rig({ playlist: ["P1"] });
  late.sequencer.start(0);
  late.runTo(0.35);
  late.loop = true;
  late.runTo(1);
  assert.equal(late.ended, 0);
  assert.ok(late.events.length > 8);
}

// 4) Pattern sparito dalla song: si salta; se mancano tutti, si ferma.
{
  const r = rig({ playlist: ["P1", "P2", "P3"] });
  delete r.patterns.P2;
  r.sequencer.start(0);
  r.runTo(2);
  assert.deepEqual([...new Set(r.events.map((e) => e.patternId))], ["P1", "P3"]);

  const empty = rig({ playlist: ["P1"], loop: true });
  delete empty.patterns.P1;
  empty.sequencer.start(0);
  assert.equal(empty.ended, 1);
}

// 5) Blocco di 3 secondi: riparte da adesso, senza raffica di step arretrati.
{
  const r = rig({ playlist: Array(50).fill("P1"), steps: 8 });
  r.sequencer.start(0);
  const before = r.events.length;
  r.time = 3;
  r.sequencer.tick();
  assert.ok(r.events.length - before <= 2);
  assert.ok(r.events.at(-1).time >= 3);
}

console.log("sequencer.test.js: all passed");
