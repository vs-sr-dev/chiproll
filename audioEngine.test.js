const assert = require("node:assert/strict");
const { PEAK_GAIN, poly4Harmonics, renderNoise } = require("./audioEngine");

// 1) Quattro canali NES o POKEY insieme restano sotto il fondo scala.
assert.ok(2 * PEAK_GAIN.square + PEAK_GAIN.triangle + PEAK_GAIN.noise < 1);
assert.ok(4 * Math.max(PEAK_GAIN.square, PEAK_GAIN.poly4, PEAK_GAIN.noise) < 1);

// 2) Il buzz non e' una quadra: ha armoniche pari.
{
  const { real, imag } = poly4Harmonics(16);
  const level = (k) => Math.hypot(real[k], imag[k]);
  assert.ok(level(2) > level(1) * 0.3);
}

// 3) Periodi di rumore diversi = colori diversi: piu' il clock e' lento, meno
//    spesso il segnale cambia.
{
  const flips = (clockHz) => {
    const samples = renderNoise({ poly: 15, clockHz }, 48000);
    let count = 0;
    for (let i = 1; i < samples.length; i += 1) {
      if (samples[i] >= 0 !== samples[i - 1] >= 0) count += 1;
    }
    assert.ok(samples.every((x) => x >= -1.0001 && x <= 1.0001));
    return count / (samples.length / 48000);
  };
  const dark = flips(1789773 / 4068);
  const mid = flips(1789773 / 202);
  assert.ok(Math.abs(dark - 220) < 40, `dark ${dark}`); // meta' dei 440 clock cambia bit
  assert.ok(mid > dark * 10);
}

console.log("audioEngine.test.js: all passed");
