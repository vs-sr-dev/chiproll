(function createImportWriter(root, factory) {
  const load = (path, name) => {
    if (typeof require === "function") {
      try {
        return require(path);
      } catch (_) {
        // Browser: si usa il lookup globale.
      }
    }
    if (root && root[name]) return root[name];
    throw new Error(`importWriter.js requires ${name}: load it first`);
  };
  const exported = factory(load("./chipModel", "ChipModel"), load("./noteSplitter", "NoteSplitter"));

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }

  if (root) {
    root.ImportWriter = exported;
  }
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function buildImportWriter(chipModel, noteSplitter) {
    // Scrive le tracce MIDI gia' quantizzate in un set nuovo di pattern + song.
    const {
      channelFor,
      channelIdsForChip,
      createEmptyPattern,
      createEntry,
      isValidAudc,
      rowForPitch,
      setEntry,
      wholeOctaveShift,
    } = chipModel;

    // Kit General MIDI -> periodo del Noise NES (0 = piu' chiaro, 15 = piu' cupo).
    // Su TIA e POKEY lo stesso valore sceglie una riga alla stessa "altezza".
    const DRUM_PERIODS = {
      35: 14, 36: 14, // casse
      37: 6, 38: 7, 39: 6, 40: 7, // rim, rullanti, clap
      41: 13, 43: 13, 45: 12, 47: 12, 48: 11, 50: 11, // tom, dal basso all'alto
      42: 3, 44: 3, 46: 4, // hi-hat chiuso, pedale, aperto
      49: 5, 52: 5, 55: 5, 57: 5, // crash, china, splash
      51: 4, 53: 4, 59: 4, // ride
    };

    function drumPeriod(pitch) {
      return DRUM_PERIODS[pitch] ?? (pitch < 35 ? 14 : pitch < 60 ? 8 : 4);
    }

    function drumRow(channel, pitch) {
      const period = drumPeriod(pitch);
      if (channel.profile === "NES") {
        return channel.rows.find((row) => row.noiseIndex === period);
      }
      // rows va dal piu' acuto al piu' grave.
      return channel.rows[Math.round((period / 15) * (channel.rows.length - 1))];
    }

    function durationOf(note) {
      return Math.max(1, Number.isInteger(note.duration) ? note.duration : 1);
    }

    // Linea monofonica pulita: ogni nota finisce al piu' tardi dove attacca la
    // successiva. Senza, l'arrotondamento di inizio e durata puo' coprire
    // l'attacco dopo, e due note ribattute uguali diventano una sola.
    function trimOverlaps(notes) {
      const sorted = notes
        .filter((note) => Number.isInteger(note.step) && note.step >= 0)
        .map((note, order) => ({ note, order }))
        .sort((a, b) => a.note.step - b.note.step || a.order - b.order)
        .map(({ note }) => note);
      const out = [];

      for (const note of sorted) {
        const previous = out[out.length - 1];
        if (previous && previous.step === note.step) {
          out.pop(); // stesso step: vince l'ultima, come nella griglia
        } else if (previous) {
          previous.duration = Math.min(previous.duration, note.step - previous.step);
        }
        out.push({ ...note, duration: durationOf(note) });
      }

      return out;
    }

    function writeImport({ chip, finalAssignments, patternLength }) {
      const warnings = [];
      const byChannel = new Map();

      for (const assignment of finalAssignments) {
        if (!channelIdsForChip(chip).includes(assignment.channel)) {
          warnings.push(`Channel ${assignment.channel} not available on the ${chip} chip. Skipped.`);
          continue;
        }
        const list = byChannel.get(assignment.channel) || [];
        list.push(assignment);
        byChannel.set(assignment.channel, list);
      }

      const parts = [];
      let maxEnd = 0;

      for (const [channelId, assignments] of byChannel) {
        const audc = chip === "NES"
          ? null
          : assignments.map((a) => a.audc).find((value) => isValidAudc(chip, value))
            ?? createEmptyPattern("P1", chip, 8).channels[channelId].audc;
        const channel = channelFor(chip, channelId, audc);

        if (assignments.length > 1) {
          warnings.push(`${assignments.length} tracks share ${channel.name}: overlapping notes keep only the last one.`);
        }

        const notes = [];
        for (const { track } of assignments) {
          const isDrums = track?.isPercussion === true && channel.waveform === "noise";
          const trackNotes = track?.notes || [];
          const shift = channel.profile === "NES" && channel.kind === "noise"
            ? 0
            : wholeOctaveShift(trackNotes.map((note) => note.pitch), channel.rows);

          for (const note of trackNotes) {
            const row = isDrums || (channel.profile === "NES" && channel.kind === "noise")
              ? drumRow(channel, note.pitch)
              : rowForPitch(channel.rows, note.pitch + shift);
            notes.push({ step: note.step, duration: note.duration, row });
          }
        }

        const line = trimOverlaps(notes);
        for (const note of line) {
          maxEnd = Math.max(maxEnd, note.step + note.duration);
        }
        parts.push({ channelId, channel, audc, line });
      }

      const patterns = {};
      const patternOrder = [];
      const count = Math.max(1, Math.ceil(maxEnd / patternLength));

      for (let i = 1; i <= count; i += 1) {
        patterns[`P${i}`] = createEmptyPattern(`P${i}`, chip, patternLength);
        patternOrder.push(`P${i}`);
      }

      let notesWritten = 0;
      for (const { channelId, channel, audc, line } of parts) {
        if (audc !== null) {
          // Anche nei pattern dove la traccia tace: lo strumento e' lo stesso.
          for (const id of patternOrder) {
            patterns[id].channels[channelId].audc = audc;
          }
        }

        noteSplitter.splitNotesIntoChunks(line, patternLength).forEach((segments, index) => {
          for (const segment of segments) {
            for (let i = 0; i < segment.duration; i += 1) {
              setEntry(
                patterns[patternOrder[index]].channels[channelId],
                createEntry(channel, segment.row, segment.step + i, segment.isContinuation || i > 0),
              );
              notesWritten += 1;
            }
          }
        });
      }

      return { patterns, patternOrder, song: patternOrder.slice(), warnings, notesWritten };
    }

    return { drumPeriod, trimOverlaps, writeImport };
  },
);
