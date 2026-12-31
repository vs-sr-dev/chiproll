(function createChipModel(root, factory) {
  const load = (path, name) => {
    if (typeof require === "function") {
      try {
        return require(path);
      } catch (_) {
        // Browser: si usa il lookup globale.
      }
    }
    if (root && root[name]) return root[name];
    throw new Error(`chipModel.js requires ${name}: load it first`);
  };
  const exported = factory(load("./frequencyEngine", "FrequencyEngine"));

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }

  if (root) {
    root.ChipModel = exported;
  }
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function buildChipModel(frequencyEngine) {
    // Modello dei canali e delle note: righe della griglia, timbri, entry.
    // Nessun DOM: lo usano l'app, gli export, l'import e i test in Node.
    const {
      TIA_TIMBRE_OPTIONS,
      POKEY_TIMBRE_OPTIONS,
      getNearestNote,
      getNearestPokeyNote,
      getNoiseClockHz,
      getTiaFrequencyTable,
    } = frequencyEngine;

    const CHIPS = ["NES", "TIA", "POKEY"];
    const STEP_COUNT_OPTIONS = [8, 16, 32];
    const BPM_MIN = 40;
    const BPM_MAX = 300;
    const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

    function noteNameToMidi(noteName) {
      const match = /^([A-G])(#?)(-?\d+)$/.exec(noteName);

      if (!match) {
        throw new Error(`Nome nota non valido: ${noteName}`);
      }

      const pitchClass = NOTE_NAMES.indexOf(match[1]) + (match[2] ? 1 : 0);
      return (Number(match[3]) + 1) * 12 + pitchClass;
    }

    function midiToNoteName(midi) {
      const pitchClass = ((midi % 12) + 12) % 12;
      return `${NOTE_NAMES[pitchClass]}${Math.floor(midi / 12) - 1}`;
    }

    function midiToHz(midi) {
      return 440 * (2 ** ((midi - 69) / 12));
    }

    function centsBetween(hz, targetHz) {
      return 1200 * Math.log2(hz / targetHz);
    }

    function buildNoteRange(startNote, endNote) {
      const range = [];

      for (let midi = noteNameToMidi(endNote); midi >= noteNameToMidi(startNote); midi -= 1) {
        const label = midiToNoteName(midi);
        range.push({ id: label, label, midi, hz: midiToHz(midi), isBlackKey: label.includes("#") });
      }

      return range;
    }

    function buildNoiseRows() {
      return Array.from({ length: 16 }, (_, i) => {
        const index = 15 - i;
        return {
          id: `noise-${index}`,
          label: `Period ${index}`,
          hz: getNoiseClockHz(index),
          noiseIndex: index,
          isBlackKey: false,
        };
      });
    }

    function buildTiaRows(audc) {
      return [...getTiaFrequencyTable(audc).entries]
        .sort((left, right) => right.hz - left.hz)
        .map((entry) => {
          const midi = Math.round(69 + 12 * Math.log2(entry.hz / 440));
          const label = midiToNoteName(midi);
          return {
            id: `tia-${audc}-${entry.audf}`,
            label,
            midi,
            targetHz: midiToHz(midi),
            outputHz: entry.hz,
            audf: entry.audf,
            isBlackKey: label.includes("#"),
          };
        });
    }

    const nesPitched = (id, name, chip, waveform, laneClass, rows) => ({
      id,
      name,
      chip,
      profile: "NES",
      kind: "pitched",
      waveform,
      laneClass,
      rowLabel: "Note / Step",
      supportsIntonation: true,
      rows,
    });

    const NES_CHANNELS = [
      nesPitched("pulse1", "Pulse 1", "NES_PULSE", "square", "pulse", buildNoteRange("C2", "C7")),
      nesPitched("pulse2", "Pulse 2", "NES_PULSE", "square", "pulse", buildNoteRange("C2", "C7")),
      nesPitched("triangle", "Triangle", "NES_TRIANGLE", "triangle", "triangle", buildNoteRange("C1", "C6")),
      {
        id: "noise",
        name: "Noise",
        chip: "NES_NOISE",
        profile: "NES",
        kind: "noise",
        waveform: "noise",
        laneClass: "noise",
        rowLabel: "Level / Step",
        supportsIntonation: false,
        rows: buildNoiseRows(),
      },
    ];

    const TIA_ROWS = { 12: buildTiaRows(12), 1: buildTiaRows(1), 8: buildTiaRows(8) };
    const TIA_LANE_CLASS = { 12: "tia-tone", 1: "tia-buzz", 8: "tia-noise" };

    // POKEY a 64 kHz: Pure tone (e Noise) scende solo fino a B2. Il Buzz e' 7,5
    // volte piu' lento a parita' di AUDF, quindi copre i bassi. Le righe si
    // fermano a cio' che il chip sa davvero suonare: prima C2..A#2 di Pure tone
    // erano sulla griglia ma uscivano tutte come B2 nella ROM.
    const POKEY_ROWS = {
      0xA0: buildNoteRange("B2", "B7"),
      0xC0: buildNoteRange("C1", "C6"),
      0x80: buildNoteRange("B2", "B7"),
    };
    const POKEY_LANE_CLASS = { 0xA0: "pokey-tone", 0xC0: "pokey-buzz", 0x80: "pokey-noise" };

    const CHANNELS = {
      NES: NES_CHANNELS.map(({ id, name }) => ({ id, name })),
      TIA: [1, 2].map((n) => ({ id: `tia${n}`, name: `TIA Ch.${n}` })),
      POKEY: [1, 2, 3, 4].map((n) => ({ id: `pokey${n}`, name: `POKEY Ch.${n}` })),
    };

    function channelIdsForChip(chip) {
      if (!CHANNELS[chip]) {
        throw new Error(`Chip non supportato: ${chip}`);
      }
      return CHANNELS[chip].map((channel) => channel.id);
    }

    function timbreOptionsForChip(chip) {
      if (chip === "TIA") return TIA_TIMBRE_OPTIONS;
      if (chip === "POKEY") return POKEY_TIMBRE_OPTIONS;
      return [];
    }

    function isValidAudc(chip, audc) {
      return timbreOptionsForChip(chip).some((option) => option.audc === audc);
    }

    // Definizione completa di un canale. Su TIA e POKEY dipende dal timbro, che
    // e' per-pattern: va sempre chiesta col timbro del pattern che si scrive.
    function channelFor(chip, channelId, audc = null) {
      if (chip === "NES") {
        return NES_CHANNELS.find((channel) => channel.id === channelId) || null;
      }

      const base = CHANNELS[chip]?.find((channel) => channel.id === channelId);
      const timbre = timbreOptionsForChip(chip).find((option) => option.audc === audc);
      if (!base || !timbre) {
        return null;
      }

      const isNoise = audc === (chip === "TIA" ? 8 : 0x80);
      const waveform = isNoise ? "noise" : timbre.label === "Buzz" ? "poly4" : "square";

      if (chip === "TIA") {
        return {
          ...base,
          chip,
          profile: chip,
          audc,
          timbreLabel: timbre.label,
          kind: isNoise ? "noise" : "pitched",
          waveform,
          laneClass: TIA_LANE_CLASS[audc],
          rowLabel: isNoise ? "Noise / Step" : "Note / Step",
          supportsIntonation: !isNoise,
          rows: TIA_ROWS[audc],
        };
      }

      return {
        ...base,
        chip,
        profile: chip,
        audc,
        timbreLabel: timbre.label,
        // Il rumore POKEY resta "pitched": AUDF ne cambia il colore.
        kind: "pitched",
        waveform,
        laneClass: POKEY_LANE_CLASS[audc],
        rowLabel: "Note / Step",
        supportsIntonation: true,
        rows: POKEY_ROWS[audc],
      };
    }

    function channelsForPattern(chip, pattern) {
      return channelIdsForChip(chip).map((id) => channelFor(chip, id, pattern.channels[id].audc));
    }

    function defaultAudcForChip(chip) {
      if (chip === "TIA") return 12;
      if (chip === "POKEY") return 0xA0;
      return null;
    }

    function createEmptyPattern(id, chip, stepCount) {
      const audc = defaultAudcForChip(chip);
      return {
        id,
        label: null,
        stepCount,
        channels: Object.fromEntries(
          channelIdsForChip(chip).map((channelId) => [
            channelId,
            audc !== null ? { notes: new Map(), audc } : { notes: new Map() },
          ]),
        ),
      };
    }

    // entry.hz e' la frequenza che il chip produce davvero (quella del registro
    // esportato): browser e ROM devono suonare la stessa altezza.
    function createEntry(channel, row, step, isContinuation = false) {
      const entry = {
        step,
        rowId: row.id,
        noteName: row.label,
        waveform: channel.waveform,
        audc: channel.audc,
        isContinuation: isContinuation === true,
      };

      if (channel.profile === "TIA") {
        entry.hz = row.outputHz;
        entry.targetHz = row.targetHz;
        entry.registro = row.audf;
        if (channel.supportsIntonation) {
          const cents = centsBetween(row.outputHz, row.targetHz);
          entry.nearest = {
            hz_piu_vicino: row.outputHz,
            scarto_cents: cents,
            intonato: Math.abs(cents) < 10,
          };
        }
      } else if (channel.kind === "noise") {
        entry.hz = row.hz;
        entry.registro = row.noiseIndex;
      } else {
        entry.nearest = channel.profile === "POKEY"
          ? getNearestPokeyNote(row.hz, channel.audc)
          : getNearestNote(row.hz, channel.chip);
        entry.hz = entry.nearest.hz_piu_vicino;
        entry.targetHz = row.hz;
        entry.registro = entry.nearest.valore_registro;
      }

      return entry;
    }

    // Parametri del generatore di rumore per il synth: quale LFSR e a che clock.
    function noiseSpec(channel, entry) {
      if (channel.profile === "TIA") return { poly: 9, clockHz: entry.hz * 511 };
      if (channel.profile === "POKEY") return { poly: 17, clockHz: entry.hz * 2 };
      return { poly: 15, clockHz: entry.hz };
    }

    function getEntryAt(pattern, channelId, step) {
      const data = pattern?.channels[channelId];
      if (!data) {
        return null;
      }
      for (const entry of data.notes.values()) {
        if (entry.step === step) {
          return entry;
        }
      }
      return null;
    }

    function setEntry(data, entry) {
      // Canale monofonico: una sola nota per step.
      clearStep(data, entry.step);
      data.notes.set(`${entry.rowId}:${entry.step}`, entry);
    }

    function clearStep(data, step) {
      for (const [key, value] of data.notes.entries()) {
        if (value.step === step) {
          data.notes.delete(key);
        }
      }
    }

    // True quando lo step continua la nota dello step precedente senza riattacco.
    // E' l'unica regola di legatura per griglia, playback ed export: una
    // continuazione "orfana" (nessuna nota prima, altra altezza, o primo step del
    // pattern, che e' sempre un note-off implicito) vale come attacco.
    function isTied(pattern, channelId, step) {
      if (step <= 0) {
        return false;
      }
      const entry = getEntryAt(pattern, channelId, step);
      if (!entry || entry.isContinuation !== true) {
        return false;
      }
      const previous = getEntryAt(pattern, channelId, step - 1);
      return !!previous && previous.rowId === entry.rowId;
    }

    // Lunghezza in step della nota che attacca a `step`.
    function runLengthAt(pattern, channelId, step) {
      let length = 1;
      while (step + length < pattern.stepCount && isTied(pattern, channelId, step + length)) {
        length += 1;
      }
      return length;
    }

    // Trasposizione d'ottava che fa stare TUTTA la parte nel canale, se esiste.
    // Spostare la parte intera conserva il profilo della melodia.
    function wholeOctaveShift(pitches, rows) {
      if (pitches.length === 0) return 0;
      const midis = rows.map((row) => row.midi);
      const low = Math.min(...midis);
      const high = Math.max(...midis);
      const min = pitches.reduce((a, b) => Math.min(a, b));
      const max = pitches.reduce((a, b) => Math.max(a, b));

      for (const shift of [0, 12, -12, 24, -24, 36, -36, 48, -48, 60, -60]) {
        if (min + shift >= low && max + shift <= high) return shift;
      }
      return 0;
    }

    function rowForPitch(rows, midiPitch) {
      const midis = rows.map((row) => row.midi);
      const low = Math.min(...midis);
      const high = Math.max(...midis);
      let target = midiPitch;
      while (target > high) target -= 12;
      while (target < low) target += 12;

      return rows.reduce((best, row) =>
        (Math.abs(row.midi - target) < Math.abs(best.midi - target) ? row : best));
    }

    return {
      CHIPS,
      STEP_COUNT_OPTIONS,
      BPM_MIN,
      BPM_MAX,
      NES_CHANNELS,
      CHANNELS,
      noteNameToMidi,
      midiToNoteName,
      midiToHz,
      channelIdsForChip,
      timbreOptionsForChip,
      isValidAudc,
      channelFor,
      channelsForPattern,
      createEmptyPattern,
      createEntry,
      noiseSpec,
      getEntryAt,
      setEntry,
      clearStep,
      isTied,
      runLengthAt,
      wholeOctaveShift,
      rowForPitch,
    };
  },
);
