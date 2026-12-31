(function createAudioEngineModule(root, factory) {
  const exported = factory();

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }

  if (root) {
    root.AudioEngine = exported;
  }
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function buildAudioEngine() {
    const ATTACK_SECONDS = 0.005;
    const RELEASE_SECONDS = 0.05;
    const NOISE_SECONDS = 1.5;
    // Livelli scelti perche' tutti i canali insieme restino sotto 1 (niente clip).
    // Il Triangle e' un po' piu' forte del Pulse, come nel mixer del 2A03.
    const PEAK_GAIN = { square: 0.18, poly4: 0.18, triangle: 0.24, noise: 0.14 };
    // Prese dei registri a scorrimento (il nuovo bit e' bit0 XOR bit[tap]).
    const LFSR_TAPS = { 9: 4, 15: 1, 17: 5 };

    function lfsrSequence(width) {
      let state = (1 << width) - 1;
      const tap = LFSR_TAPS[width];
      return () => {
        const bit = state & 1;
        state = (state >> 1) | (((bit ^ (state >> tap)) & 1) << (width - 1));
        return bit;
      };
    }

    function poly4Bits() {
      let state = 0xF;
      return Array.from({ length: 15 }, () => {
        const bit = state & 1;
        state = (state >> 1) | (((state ^ (state >> 1)) & 1) << 3);
        return bit;
      });
    }

    // Serie di Fourier del buzz: onda a gradini di 15 passi, uguale su TIA
    // (AUDC 1) e POKEY ($C0). Prima il browser suonava una quadra.
    function poly4Harmonics(count = 256) {
      const bits = poly4Bits();
      const real = new Float32Array(count);
      const imag = new Float32Array(count);
      for (let k = 1; k < count; k += 1) {
        for (let n = 0; n < bits.length; n += 1) {
          if (!bits[n]) continue;
          const a = (2 * Math.PI * k * n) / 15;
          const b = (2 * Math.PI * k * (n + 1)) / 15;
          real[k] += (Math.sin(b) - Math.sin(a)) / (Math.PI * k);
          imag[k] += (Math.cos(a) - Math.cos(b)) / (Math.PI * k);
        }
      }
      return { real, imag };
    }

    // Rumore a 1 bit dal vero registro a scorrimento, al clock del periodo
    // scelto. Ogni campione e' la media dei bit usciti nel suo intervallo.
    function renderNoise({ poly, clockHz }, sampleRate) {
      const next = lfsrSequence(poly);
      // Da "tutti 1" i primi bit sono quasi costanti: li scarto.
      for (let i = 0; i < 1000; i += 1) next();
      let length = Math.floor(sampleRate * NOISE_SECONDS);
      if (poly === 9) {
        // Sequenza corta e udibile come altezza: il loop deve cadere a fine giro.
        const cycle = (511 * sampleRate) / clockHz;
        length = Math.round(Math.max(1, Math.round(length / cycle)) * cycle);
      }
      const samples = new Float32Array(length);
      const bitsPerSample = clockHz / sampleRate;
      let bit = next();
      let left = 1; // quota del bit corrente non ancora consumata

      for (let i = 0; i < length; i += 1) {
        let need = bitsPerSample;
        let sum = 0;
        while (need >= left) {
          sum += bit * left;
          need -= left;
          bit = next();
          left = 1;
        }
        sum += bit * need;
        left -= need;
        samples[i] = (2 * sum) / bitsPerSample - 1;
      }
      return samples;
    }

    function createAudioEngine() {
      let context = null;
      let poly4Wave = null;
      const noiseBuffers = new Map();
      const channelGains = new Map();
      const audibleChannels = new Map();
      const activeVoices = new Set();

      async function ensureContext() {
        if (!context) {
          const AudioContextClass = window.AudioContext || window.webkitAudioContext;

          if (!AudioContextClass) {
            throw new Error("Web Audio API not supported in this browser");
          }

          context = new AudioContextClass();
        }

        if (context.state === "suspended") {
          await context.resume();
        }

        return context;
      }

      function noiseBuffer(noise) {
        const key = `${noise.poly}:${noise.clockHz}`;
        let buffer = noiseBuffers.get(key);
        if (!buffer) {
          const samples = renderNoise(noise, context.sampleRate);
          buffer = context.createBuffer(1, samples.length, context.sampleRate);
          buffer.copyToChannel(samples, 0);
          noiseBuffers.set(key, buffer);
        }
        return buffer;
      }

      function createSource({ waveform, hz, noise }, startTime) {
        if (waveform === "noise") {
          const source = context.createBufferSource();
          source.buffer = noiseBuffer(noise);
          source.loop = true;
          return source;
        }

        const source = context.createOscillator();
        if (waveform === "poly4") {
          if (!poly4Wave) {
            const { real, imag } = poly4Harmonics();
            poly4Wave = context.createPeriodicWave(real, imag);
          }
          source.setPeriodicWave(poly4Wave);
        } else {
          source.type = waveform;
        }
        source.frequency.setValueAtTime(hz, startTime);
        return source;
      }

      // Un gain per canale: mute e solo agiscono subito, anche sulle note gia'
      // programmate.
      function channelOutput(channelId) {
        if (channelId === null) {
          return context.destination;
        }
        let gain = channelGains.get(channelId);
        if (!gain) {
          gain = context.createGain();
          gain.gain.value = audibleChannels.get(channelId) === false ? 0 : 1;
          gain.connect(context.destination);
          channelGains.set(channelId, gain);
        }
        return gain;
      }

      function setChannelAudible(channelId, audible) {
        audibleChannels.set(channelId, audible);
        const gain = channelGains.get(channelId);
        if (gain) {
          gain.gain.setTargetAtTime(audible ? 1 : 0, context.currentTime, 0.005);
        }
      }

      function registerVoice(source, nodes) {
        const voice = { source, nodes };
        activeVoices.add(voice);
        source.addEventListener("ended", () => {
          activeVoices.delete(voice);
          for (const node of nodes) node.disconnect();
        });
      }

      function playVoice(channelId, spec, startTime, durationSeconds) {
        const source = createSource(spec, startTime);
        const gainNode = context.createGain();
        const peak = PEAK_GAIN[spec.waveform];
        const release = Math.min(RELEASE_SECONDS, Math.max(0.02, durationSeconds * 0.4));
        const sustainEnd = Math.max(startTime + ATTACK_SECONDS, startTime + durationSeconds - release);
        const stopTime = sustainEnd + release;

        gainNode.gain.setValueAtTime(0.0001, startTime);
        gainNode.gain.linearRampToValueAtTime(peak, startTime + ATTACK_SECONDS);
        gainNode.gain.setValueAtTime(peak, sustainEnd);
        gainNode.gain.linearRampToValueAtTime(0.0001, stopTime);

        source.connect(gainNode);
        gainNode.connect(channelOutput(channelId));
        source.start(startTime);
        source.stop(stopTime);
        registerVoice(source, [source, gainNode]);
      }

      // Click del count-in. E' una voce come le altre: Stop taglia anche i click.
      function playClick(time, accented) {
        const oscillator = context.createOscillator();
        const gainNode = context.createGain();
        const duration = 0.08;

        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(accented ? 1800 : 1200, time);
        gainNode.gain.setValueAtTime(0.0001, time);
        gainNode.gain.linearRampToValueAtTime(accented ? 0.35 : 0.25, time + 0.003);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, time + duration);

        oscillator.connect(gainNode);
        gainNode.connect(context.destination);
        oscillator.start(time);
        oscillator.stop(time + duration + 0.01);
        registerVoice(oscillator, [oscillator, gainNode]);
      }

      function stopAllVoices() {
        for (const voice of activeVoices) {
          voice.source.stop();
        }
      }

      // Monitor MIDI: la voce resta accesa fino al note-off.
      function startSustainedVoice(spec) {
        const startTime = context.currentTime;
        const source = createSource(spec, startTime);
        const gainNode = context.createGain();

        gainNode.gain.setValueAtTime(0.0001, startTime);
        gainNode.gain.linearRampToValueAtTime(PEAK_GAIN[spec.waveform], startTime + ATTACK_SECONDS);
        source.connect(gainNode);
        gainNode.connect(context.destination);
        source.start(startTime);
        source.addEventListener("ended", () => {
          source.disconnect();
          gainNode.disconnect();
        });

        return { source, gainNode, stopped: false };
      }

      function stopSustainedVoice(voice) {
        if (!voice || voice.stopped) {
          return;
        }
        voice.stopped = true;

        const now = context.currentTime;
        const releaseEnd = now + RELEASE_SECONDS;
        const { gain } = voice.gainNode;
        const currentGain = gain.value;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(currentGain, now);
        gain.linearRampToValueAtTime(0.0001, releaseEnd);
        voice.source.stop(releaseEnd + 0.005);
      }

      return {
        ensureContext,
        currentTime: () => (context ? context.currentTime : 0),
        setChannelAudible,
        playVoice,
        playClick,
        stopAllVoices,
        startSustainedVoice,
        stopSustainedVoice,
      };
    }

    return { PEAK_GAIN, createAudioEngine, poly4Harmonics, renderNoise };
  },
);
