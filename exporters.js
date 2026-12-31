(function createExporters(root, factory) {
  const load = (path, name) => {
    if (typeof require === "function") {
      try {
        return require(path);
      } catch (_) {
        // Browser: si usa il lookup globale.
      }
    }
    if (root && root[name]) return root[name];
    throw new Error(`exporters.js requires ${name}: load it first`);
  };
  const exported = factory(load("./chipModel", "ChipModel"));

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }

  if (root) {
    root.Exporters = exported;
  }
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function buildExporters(chipModel) {
    // Export testuali della sessione. Funzioni pure: { text, warnings }, con
    // text = null quando la song non e' rappresentabile nel formato.
    const { NES_CHANNELS, CHANNELS, channelsForPattern, getEntryAt, isTied } = chipModel;

    // Le tabelle usano indici a 8 bit e $FF chiude song_order.
    const ROM_MAX_PATTERNS = 255;
    // Il player di esempio raddoppia l'indice in un registro a 8 bit.
    const PLAYER_MAX_PATTERNS = 128;
    const PLAYER_MAX_ORDER = 255;

    // Quadri al secondo reali: il NES e gli Atari non fanno 60 tondi.
    const FRAME_RATES = {
      NES: { ntsc: 60.0988, pal: 50.007 },
      TIA: { ntsc: 59.92, pal: 49.86 },
      POKEY: { ntsc: 59.92, pal: 49.86 },
    };

    // Song vuota = si esporta il rack in ordine, in tutti i formati: una tabella
    // con il solo $FF manderebbe il player a leggere un pattern inesistente.
    function resolveSongOrder(session) {
      const song = session.song.filter((pid) => session.patterns[pid]);
      return song.length > 0 ? song : session.patternOrder.slice();
    }

    // Formato text di FamiTracker 0.4.2: le celle sono 4 token separati da spazio
    // (note 3ch, instrument 2ch, volume 1ch, un effect da 3ch per COLUMNS=1).
    // Riga vuota = sustain di quello che sta suonando, `---` = note off.
    const FT_EMPTY_CELL = "... .. . ...";
    const FT_NOTE_OFF_CELL = "--- .. . ...";
    const FT_INSTRUMENT = "00";
    const FT_VOLUME = "F";
    // Il 2A03 espone 5 canali: ChipRoll ne usa 4, il DPCM resta vuoto ma la colonna
    // deve esserci comunque o l'import fallisce sul separatore.
    const FT_DPCM_CELL = "... .. . ...";
    const FT_SKIP_CELL = "... .. . D00";
    const FT_MAX_FRAMES = 128;

    const FT_MAX_PATTERNS = 128;

    function buildFamiTrackerText(session) {
      const channels = NES_CHANNELS;
      const warnings = [];
      const { patterns } = session;
      const fullOrder = resolveSongOrder(session);
      const playedIds = fullOrder.slice(0, FT_MAX_FRAMES);
      const droppedFrames = fullOrder.length - playedIds.length;
      if (droppedFrames > 0) {
        warnings.push(
          `FamiTracker allows ${FT_MAX_FRAMES} frames per song: the last ${droppedFrames} were left out.`,
        );
      }

      // FamiTracker accetta 128 pattern: se il rack ne ha di piu' tengo quelli
      // suonati nei frame esportati (al massimo 128), altrimenti li tengo tutti.
      let orderedPatternIds = session.patternOrder.slice();
      if (orderedPatternIds.length > FT_MAX_PATTERNS) {
        const played = new Set(playedIds);
        orderedPatternIds = orderedPatternIds.filter((pid) => played.has(pid));
        warnings.push(
          `FamiTracker allows ${FT_MAX_PATTERNS} patterns: ${session.patternOrder.length - orderedPatternIds.length} patterns not played in the exported frames were left out.`,
        );
      }

      // FamiTracker text impone una pattern_length globale per il track: i pattern
      // brevi sono riempiti fino a max(stepCount), ma un D00 sulla loro ultima riga
      // vera salta al frame dopo, cosi' il tempo della song resta quello giusto.
      const stepCounts = orderedPatternIds.map((pid) => patterns[pid].stepCount);
      const maxStep = Math.max(...stepCounts);
      const hasMixedStepCounts = stepCounts.some((s) => s !== maxStep);
      const tempo = resolveFamiTrackerTempo(session.bpm);

      const frames = playedIds.map((pid) => orderedPatternIds.indexOf(pid));

      const usedChannels = new Set(
        channels
          .map((channel) => channel.id)
          .filter((id) =>
            orderedPatternIds.some((pid) => patterns[pid].channels[id].notes.size > 0),
          ),
      );

      const lines = ["# FamiTracker text export 0.4.2", ""];

      lines.push(
        "# Exported from ChipRoll.",
        "# A row with a note is an attack, a blank row sustains the note above it and",
        "# `---` is a note off, so a note held across N cells in ChipRoll becomes one",
        "# attack followed by N-1 blank rows.",
        "# ChipRoll treats a pattern boundary as a note off while a tracker sustains",
        "# across the order, so each pattern cuts on its first silent row per channel.",
        "# FamiTracker octaves follow the period table (440 Hz on a pulse is A-3), so",
        "# pulse notes read one octave lower here than in ChipRoll; the pitch is the same.",
      );
      if (hasMixedStepCounts) {
        lines.push(
          `# Patterns have mixed step counts (${stepCounts.join(", ")}); shorter patterns are`,
          `# padded to ${maxStep} rows, and D00 on their last real row skips the padding.`,
        );
      }
      if (tempo.bpm !== session.bpm) {
        lines.push(
          `# ChipRoll BPM ${session.bpm} is outside the tracker tempo range; exported as`,
          `# speed ${tempo.speed} / tempo ${tempo.tempo} (~${tempo.bpm} BPM at 4 rows per beat).`,
        );
      }
      if (droppedFrames > 0) {
        lines.push(`# Song truncated to ${FT_MAX_FRAMES} frames (${droppedFrames} dropped).`);
      }
      lines.push("");

      lines.push(
        "# Song information",
        'TITLE           "ChipRoll session"',
        'AUTHOR          ""',
        'COPYRIGHT       ""',
        "",
        "# Song comment",
        'COMMENT         "Exported from ChipRoll"',
        "",
        "# Global settings",
        "MACHINE         0",
        "FRAMERATE       0",
        "EXPANSION       0",
        "VIBRATO         1",
        "SPLIT           32",
        "",
        "# Instruments",
        // Nessuna sequence (-1 x5): la nota suona col volume della colonna, che e'
        // quello che ChipRoll intende (niente envelope, niente arpeggio).
        'INST2A03   0  -1  -1  -1  -1  -1 "ChipRoll"',
        "",
        "# Tracks",
        "",
      );

      lines.push(`TRACK ${maxStep} ${tempo.speed} ${tempo.tempo} "ChipRoll"`);
      lines.push("COLUMNS : 1 1 1 1 1");
      lines.push("");

      frames.forEach((patternIdx, frame) => {
        // Un pattern ChipRoll copre tutti i canali: lo stesso indice va su tutte
        // e 5 le colonne del frame.
        const row = Array.from({ length: 5 }, () => toUpperHex(patternIdx, 2)).join(" ");
        lines.push(`ORDER ${toUpperHex(frame, 2)} : ${row}`);
      });
      lines.push("");

      orderedPatternIds.forEach((pid, patternIdx) => {
        const pattern = patterns[pid];
        if (pattern.label) {
          lines.push(`# ${pattern.label}`);
        }
        lines.push(`PATTERN ${toUpperHex(patternIdx, 2)}`);

        // Parto da "sounding" a inizio pattern cosi' la prima riga vuota emette un
        // note off: in ChipRoll il bordo pattern e' un note-off implicito, mentre
        // nel tracker il suono prosegue oltre il confine di order. I canali mai
        // usati nella sessione partono muti, cosi' restano puliti nel tracker.
        const sounding = new Map(channels.map((channel) => [channel.id, usedChannels.has(channel.id)]));

        for (let step = 0; step < maxStep; step += 1) {
          const cells = channels.map((channel) => {
            // Oltre pattern.stepCount siamo nel padding verso maxStep: silenzio.
            const entry = step < pattern.stepCount ? getEntryAt(pattern, channel.id, step) : null;

            if (!entry) {
              if (sounding.get(channel.id)) {
                sounding.set(channel.id, false);
                return FT_NOTE_OFF_CELL;
              }
              return FT_EMPTY_CELL;
            }

            sounding.set(channel.id, true);
            // Riga vuota = sustain: e' cosi' che il tracker scrive una nota tenuta.
            if (isTied(pattern, channel.id, step)) {
              return FT_EMPTY_CELL;
            }

            return formatFamiTrackerCell(channel.id, entry);
          });
          const skipsPadding = step === pattern.stepCount - 1 && pattern.stepCount < maxStep;
          cells.push(skipsPadding ? FT_SKIP_CELL : FT_DPCM_CELL);
          lines.push(`ROW ${toUpperHex(step, 2)} : ${cells.join(" : ")}`);
        }
        lines.push("");
      });

      // Solo un commento: "END" non e' un comando, l'importer lo segnala come errore.
      lines.push("# End of export", "");

      return { text: lines.join("\n"), warnings };
    }

    // FamiTracker deriva le righe al minuto da tempo*24/speed; ChipRoll ha 4 step
    // per beat, quindi speed 6 / tempo = BPM combacia esatto. Il tempo pero' e'
    // limitato a 32..255: sopra i 255 BPM dimezzo il tempo e lo speed.
    function resolveFamiTrackerTempo(bpm) {
      if (bpm <= 255) {
        return { speed: 6, tempo: bpm, bpm };
      }

      const tempo = Math.min(255, Math.round(bpm / 2));
      return { speed: 3, tempo, bpm: tempo * 2 };
    }

    function formatFamiTrackerCell(channelId, entry) {
      if (!entry) {
        return FT_EMPTY_CELL;
      }

      const channel = NES_CHANNELS.find((item) => item.id === channelId);

      if (!channel) {
        return FT_EMPTY_CELL;
      }

      // Il valore di registro non entra nel file: nel tracker l'altezza sta nella
      // nota, e la colonna instrument accetta solo indici < 64. I registri grezzi
      // restano negli export ca65 e JSON.
      const note = channel.kind === "noise"
        ? formatNoiseToken(entry)
        : formatFamiTrackerNote(entry.noteName, channel.chip === "NES_PULSE" ? -1 : 0);

      if (note === "...") {
        return FT_EMPTY_CELL;
      }

      return `${note} ${FT_INSTRUMENT} ${FT_VOLUME} ...`;
    }

    // I frame per step quasi mai sono interi (120 BPM = 7,5): arrotondarli
    // spostava il tempo fino al 16%. Il valore 8.8 va sommato a ogni step in un
    // accumulatore; quello intero resta per chi preferisce un player minimo.
    function tempoLines(session) {
      const rates = FRAME_RATES[session.activeChip];
      const whole = (hz) => Math.max(1, Math.round((hz * 15) / session.bpm));
      const fixed = (hz) => `$${toUpperHex(Math.round((hz * 15 * 256) / session.bpm), 4)}`;
      return [
        `SONG_BPM = ${session.bpm}`,
        "; Exact frames per step, 8.8 fixed point. Per step: add the low byte to an",
        "; accumulator, then wait (high byte + carry) frames.",
        `SONG_FRAMES_PER_STEP_NTSC_FP = ${fixed(rates.ntsc)}`,
        `SONG_FRAMES_PER_STEP_PAL_FP  = ${fixed(rates.pal)}`,
        "; Same values rounded to whole frames (simpler player, tempo is approximate).",
        `SONG_FRAMES_PER_STEP_NTSC = ${whole(60)}   ; 60 Hz playback`,
        `SONG_FRAMES_PER_STEP_PAL  = ${whole(50)}   ; 50 Hz playback`,
        "",
      ];
    }

    function songTableLines(session, prefix, patternLabel) {
      const order = resolveSongOrder(session);
      const indices = order.map((pid) => session.patternOrder.indexOf(pid));
      const lines = ["; Song tables", `${prefix}song_pattern_table:`];
      lines.push(...session.patternOrder.map((pid) => `  .word ${patternLabel(pid)}`));
      lines.push(`${prefix}song_length_table:`);
      lines.push(...session.patternOrder.map((pid) => `  .byte PATTERN_${pid}_STEPS`));
      lines.push(`${prefix}song_order:`);
      for (let i = 0; i < indices.length; i += 16) {
        lines.push(`  .byte ${indices.slice(i, i + 16).map((n) => `$${toUpperHex(n, 2)}`).join(", ")}`);
      }
      lines.push("  .byte $FF   ; end marker", `${prefix}song_order_length = ${order.length}`);
      return lines;
    }

    function finishAssembly(session, lines) {
      const count = session.patternOrder.length;
      if (count > ROM_MAX_PATTERNS) {
        return {
          text: null,
          warnings: [
            `This session has ${count} patterns, but the ROM tables index at most ${ROM_MAX_PATTERNS}. Use longer patterns or delete some.`,
          ],
        };
      }
      const warnings = [];
      if (count > PLAYER_MAX_PATTERNS || resolveSongOrder(session).length > PLAYER_MAX_ORDER) {
        warnings.push(
          `The sample players in validation/ handle up to ${PLAYER_MAX_PATTERNS} patterns and ${PLAYER_MAX_ORDER} song entries: this song needs a player with 16-bit indexing.`,
        );
      }
      return { text: lines.join("\n"), warnings };
    }

    // NES: per ogni pattern 4 stream RLE (NOTE_SYMBOL, durata) chiusi da $00 e un
    // descriptor di 4 puntatori. Gli stream non attraversano il bordo pattern.
    function buildCa65Assembly(session) {
      const lines = [
        "; Exported from ChipRoll - NES ca65 (song-aware)",
        `; BPM: ${session.bpm}`,
        "; Per-channel RLE: pairs of (NOTE_SYMBOL, duration), $00 terminator.",
        "; Each pattern has 4 streams (pulse1, pulse2, triangle, noise) and a",
        "; descriptor of 4 .word entries. song_pattern_table indexes descriptors,",
        "; song_order ends with $FF. NOTE_* and NOISE_* symbols are defined in",
        "; validation/nes/src/note_constants.inc.",
        "",
        ...tempoLines(session),
      ];

      for (const patternId of session.patternOrder) {
        const pattern = session.patterns[patternId];
        lines.push(`PATTERN_${patternId}_STEPS = ${pattern.stepCount}`);
        for (const channel of NES_CHANNELS) {
          lines.push(`pattern_${patternId}_${channel.id}_data:`);
          for (const run of buildChannelRuns(pattern, channel.id)) {
            lines.push(`  .byte ${run.symbol}, $${toUpperHex(run.duration, 2)}`);
          }
          lines.push("  .byte $00");
        }

        lines.push(`pattern_${patternId}_descriptor:`);
        for (const channel of NES_CHANNELS) {
          lines.push(`  .word pattern_${patternId}_${channel.id}_data`);
        }
        lines.push("");
      }

      lines.push(...songTableLines(session, "", (pid) => `pattern_${pid}_descriptor`));
      return finishAssembly(session, lines);
    }

    function buildChannelRuns(pattern, channelId) {
      const runs = [];
      let currentSymbol = null;
      let currentDuration = 0;

      for (let step = 0; step < pattern.stepCount; step += 1) {
        const entry = getEntryAt(pattern, channelId, step);
        const symbol = entry ? toAssemblySymbol(channelId, entry.noteName) : "NOTE_REST";
        // Una nota legata estende il run precedente.
        // Le pause (NOTE_REST) consecutive si fondono sempre.
        // Un attacco inizia sempre un nuovo run,
        // anche se ha lo stesso simbolo della precedente.
        const canExtendRun =
          symbol === currentSymbol &&
          (symbol === "NOTE_REST" || isTied(pattern, channelId, step));

        if (canExtendRun) {
          currentDuration += 1;
          continue;
        }

        if (currentSymbol !== null) {
          runs.push({ symbol: currentSymbol, duration: currentDuration });
        }

        currentSymbol = symbol;
        currentDuration = 1;
      }

      if (currentSymbol !== null) {
        runs.push({ symbol: currentSymbol, duration: currentDuration });
      }

      return runs;
    }

    // TIA e POKEY: una riga di byte per step. Entrambi i chip non hanno envelope,
    // quindi due note uguali vicine si distinguono solo con un frame di silenzio:
    // l'export marca gli attacchi e il player inserisce lo stacco.
    function pushStepRows(lines, session, labelPrefix, stepBytes) {
      for (const patternId of session.patternOrder) {
        const pattern = session.patterns[patternId];
        lines.push(`PATTERN_${patternId}_STEPS = ${pattern.stepCount}`, `${labelPrefix}${patternId}:`);
        for (let step = 0; step < pattern.stepCount; step += 1) {
          const hex = stepBytes(pattern, step).map((b) => `$${toUpperHex(b, 2)}`).join(", ");
          lines.push(`  .byte ${hex}   ; step ${step}`);
        }
        lines.push("");
      }
    }

    // TIA: (AUDF, AUDC, AUDV) per canale. AUDV bit 7 = attacco.
    function buildTiaCa65Assembly(session) {
      const lines = [
        "; Exported from ChipRoll - TIA-native ca65",
        `; BPM: ${session.bpm}`,
        "; Format per step: ch1 (AUDF, AUDC, AUDV), then ch2 (AUDF, AUDC, AUDV).",
        "; AUDV=$00 marks a silent step. AUDV bit 7 ($80) flags a new onset",
        "; (player should articulate by writing AUDV=0 for one frame, then the",
        "; volume from the low nibble). Continuation steps emit $0F (no bit 7).",
        "; Patterns may have different step counts.",
        "",
        ...tempoLines(session),
      ];

      pushStepRows(lines, session, "pattern_", (pattern, step) =>
        CHANNELS.TIA.flatMap(({ id }) => {
          const entry = getEntryAt(pattern, id, step);
          if (!entry) return [0, 0, 0];
          return [entry.registro, entry.audc, isTied(pattern, id, step) ? 0x0F : 0x8F];
        }));

      lines.push(...songTableLines(session, "", (pid) => `pattern_${pid}`));
      return finishAssembly(session, lines);
    }

    // POKEY: 4 x (AUDF, AUDC) + maschera degli attacchi. Il bit 7 di AUDC e' gia'
    // della distorsione, quindi qui il segnale di attacco sta in un byte a parte.
    function buildPokeyCa65Assembly(session) {
      const lines = [
        "; Exported from ChipRoll - POKEY-native ca65 (song-aware)",
        `; BPM: ${session.bpm}`,
        "; AUDCTL = $00 (64 kHz clock, no joined, no filters). Set once at init.",
        "; Format per step: 4 channels x (AUDF, AUDC) = 8 bytes, then 1 onset",
        "; bitmask byte (bit n = new-onset flag for channel n+1, drag-sustain",
        "; clears the bit). Player writes AUDC=$00 for one frame on onset bits",
        "; to articulate adjacent same-pitch notes (POKEY has no envelope).",
        "; AUDC byte: high nibble = distortion ($A=pure $C=buzz $8=noise),",
        "; low nibble = volume (0-15, $F = full). AUDC=$00 = silent step.",
        "",
        ...tempoLines(session),
      ];

      pushStepRows(lines, session, "pokey_pattern_", (pattern, step) => {
        let onsetMask = 0;
        const bytes = CHANNELS.POKEY.flatMap(({ id }, index) => {
          const entry = getEntryAt(pattern, id, step);
          if (!entry) return [0, 0];
          if (!isTied(pattern, id, step)) onsetMask |= 1 << index;
          return [entry.registro, entry.audc | 0x0F];
        });
        return [...bytes, onsetMask];
      });

      lines.push(...songTableLines(session, "pokey_", (pid) => `pokey_pattern_${pid}`));
      return finishAssembly(session, lines);
    }

    // Fotografia del pattern in edit.
    function buildGenericSessionJson(session) {
      const pattern = session.patterns[session.currentPatternId];
      const snapshot = {
        // format/format_version dicono al lettore che il campo `tie` c'e' ed e'
        // autorevole: senza, una nota tenuta su 16 celle e 16 note ribattute
        // erano indistinguibili.
        format: "chiproll.grid",
        format_version: 2,
        tie_semantics:
          "tie=true means this step continues the previous step's note with no re-attack; tie=false is a new attack.",
        active_chip: session.activeChip,
        bpm: session.bpm,
        step_count: pattern.stepCount,
        channels: channelsForPattern(session.activeChip, pattern).map((channel) => ({
          id: channel.id,
          name: channel.name,
          kind: channel.kind,
          timbre: channel.timbreLabel ?? null,
          audc: channel.audc ?? null,
          muted: session.channelGlobals[channel.id].muted,
          solo: session.channelGlobals[channel.id].solo,
          steps: Array.from({ length: pattern.stepCount }, (_, step) => {
            const entry = getEntryAt(pattern, channel.id, step);
            return {
              step,
              note: entry?.noteName ?? null,
              tie: entry ? isTied(pattern, channel.id, step) : false,
              real_hz: entry?.hz ?? null,
              register: entry?.registro ?? null,
              cents_offset: entry?.nearest?.scarto_cents ?? null,
            };
          }),
        })),
      };

      return { text: JSON.stringify(snapshot, null, 2), warnings: [] };
    }

    // Le ottave di FamiTracker nominano il periodo, non l'altezza: A-3 e' il
    // periodo 253, cioe' 440 Hz sul Pulse (il nostro A4) e 220 Hz sul Triangle, che
    // a parita' di periodo suona un'ottava sotto (il nostro A3). Quindi i Pulse
    // scendono di un'ottava nel nome e il Triangle resta com'e'.
    function formatFamiTrackerNote(noteName, octaveShift) {
      const match = /^([A-G])(#?)(-?\d+)$/.exec(noteName);

      if (!match) {
        return "...";
      }

      const [, pitch, sharp, octaveText] = match;
      const octave = Number(octaveText) + octaveShift;
      // Il token nota e' largo esattamente 3 caratteri: le ottave fuori da 0..7
      // non sono rappresentabili (i range NES di ChipRoll stanno dentro).
      if (octave < 0 || octave > 7) {
        return "...";
      }

      return `${pitch}${sharp ? "#" : "-"}${octave}`;
    }

    // Nel canale noise FamiTracker scrive (nota ^ $0F) in $400E: invertendo qui,
    // il valore che finisce nel registro e' lo stesso "Period N" scelto nella
    // griglia, coerente con quello che emettono gli export ca65 e JSON.
    function formatNoiseToken(entry) {
      const index = Math.max(0, Math.min(15, Number(entry.registro) || 0));
      return `${toUpperHex(15 - index, 1)}-#`;
    }

    function toAssemblySymbol(channelId, noteName) {
      if (channelId === "noise") {
        return `NOISE_${noteName.replace(/\s+/g, "_").toUpperCase()}`;
      }

      return `NOTE_${noteName.replace("#", "S").toUpperCase()}`;
    }

    function toUpperHex(value, width) {
      return Number(value).toString(16).toUpperCase().padStart(width, "0");
    }

    return {
      buildFamiTrackerText,
      buildCa65Assembly,
      buildTiaCa65Assembly,
      buildPokeyCa65Assembly,
      buildGenericSessionJson,
    };
  },
);
