(function createSessionFile(root, factory) {
  const load = (path, name) => {
    if (typeof require === "function") {
      try {
        return require(path);
      } catch (_) {
        // Browser: si usa il lookup globale.
      }
    }
    if (root && root[name]) return root[name];
    throw new Error(`sessionFile.js requires ${name}: load it first`);
  };
  const exported = factory(load("./chipModel", "ChipModel"));

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }

  if (root) {
    root.SessionFile = exported;
  }
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function buildSessionFile(chipModel) {
    // Salvataggio e lettura delle sessioni. parseSession costruisce uno stato
    // nuovo e completo oppure lancia: chi carica sostituisce la sessione aperta
    // solo a lettura riuscita.
    const {
      BPM_MAX,
      BPM_MIN,
      CHIPS,
      STEP_COUNT_OPTIONS,
      channelFor,
      channelIdsForChip,
      createEmptyPattern,
      createEntry,
      isValidAudc,
      noteNameToMidi,
      rowForPitch,
      setEntry,
    } = chipModel;

    const SESSION_FILE_VERSION = 1;
    const MAX_STEPS = Math.max(...STEP_COUNT_OPTIONS);

    function serializePatterns(patterns, mapEntry) {
      return Object.fromEntries(
        Object.entries(patterns).map(([id, pattern]) => [
          id,
          {
            id,
            label: pattern.label,
            stepCount: pattern.stepCount,
            channels: Object.fromEntries(
              Object.entries(pattern.channels).map(([channelId, data]) => {
                const out = { notes: Array.from(data.notes.values(), mapEntry) };
                if (data.audc !== undefined) out.audc = data.audc;
                return [channelId, out];
              }),
            ),
          },
        ]),
      );
    }

    const compactEntry = ({ step, rowId, isContinuation }) =>
      (isContinuation ? { step, rowId, isContinuation } : { step, rowId });

    // compact: solo cio' che serve a ricostruire (undo, autosave). Il file per
    // l'utente tiene invece le entry complete, come sempre.
    function serializeSession(state, { compact = false } = {}) {
      return {
        version: SESSION_FILE_VERSION,
        chip: state.activeChip,
        bpm: state.bpm,
        loop: state.loop,
        countdown: state.countdown,
        channelGlobals: state.channelGlobals,
        patterns: serializePatterns(state.patterns, compact ? compactEntry : (entry) => entry),
        patternOrder: state.patternOrder,
        song: state.song,
        currentPatternId: state.currentPatternId,
        transportMode: state.transportMode,
      };
    }

    function requireThat(condition, message) {
      if (!condition) throw new Error(message);
    }

    function parseChannel(chip, channelId, raw, patternId, notices) {
      const data = createEmptyPattern(patternId, chip, 8).channels[channelId];
      if (raw === undefined) {
        return data;
      }
      requireThat(raw && Array.isArray(raw.notes), `${patternId}/${channelId}: notes missing`);

      if (chip !== "NES" && raw.audc !== undefined) {
        // Fino al 2026 il Buzz POKEY era salvato come $E0, che sul chip e' un'onda pura.
        const audc = chip === "POKEY" && raw.audc === 0xE0 ? 0xC0 : raw.audc;
        requireThat(isValidAudc(chip, audc), `${patternId}/${channelId}: unknown timbre`);
        data.audc = audc;
      }

      if (chip === "TIA" && raw.notes.length > 0) {
        // Vecchi import: note scritte con le righe di un altro timbro, invisibili
        // in griglia ma suonate. Il timbro giusto e' quello delle note.
        const used = new Set(raw.notes.map((note) => Number(/^tia-(\d+)-/.exec(note?.rowId)?.[1])));
        const [only] = used;
        if (used.size === 1 && only !== data.audc && isValidAudc(chip, only)) {
          data.audc = only;
          notices.retimbred += 1;
        }
      }

      const channel = channelFor(chip, channelId, data.audc);
      for (const note of raw.notes) {
        requireThat(
          note && Number.isInteger(note.step) && note.step >= 0 && note.step < MAX_STEPS,
          `${patternId}/${channelId}: invalid step`,
        );
        let row = channel.rows.find((candidate) => candidate.id === note.rowId);
        if (!row && chip === "POKEY") {
          // Righe che la griglia non offre piu' perche' il chip non ci arriva.
          let midi = null;
          try {
            midi = noteNameToMidi(String(note.rowId));
          } catch (_) {
            // riga sconosciuta: gestita sotto
          }
          if (midi !== null) {
            row = rowForPitch(channel.rows, midi);
            notices.transposed += 1;
          }
        }
        if (!row) {
          notices.dropped += 1;
          continue;
        }
        setEntry(data, createEntry(channel, row, note.step, note.isContinuation === true));
      }

      return data;
    }

    function parseSession(raw) {
      requireThat(raw && typeof raw === "object", "not a session file");
      requireThat(
        raw.version === SESSION_FILE_VERSION,
        `unsupported version (expected ${SESSION_FILE_VERSION})`,
      );
      requireThat(CHIPS.includes(raw.chip), "unknown chip");
      requireThat(Number.isFinite(raw.bpm), "invalid BPM");
      requireThat(raw.patterns && typeof raw.patterns === "object", "patterns missing");

      const chip = raw.chip;
      const notices = { transposed: 0, dropped: 0, retimbred: 0 };
      const patterns = {};

      for (const [id, pattern] of Object.entries(raw.patterns)) {
        // L'id finisce nelle label degli export assembly.
        requireThat(/^P\d+$/.test(id), `invalid pattern id: ${id}`);
        requireThat(pattern && STEP_COUNT_OPTIONS.includes(pattern.stepCount), `${id}: invalid step count`);
        requireThat(pattern.channels && typeof pattern.channels === "object", `${id}: channels missing`);
        const label = typeof pattern.label === "string"
          ? pattern.label.replace(/\s+/g, " ").trim().slice(0, 32)
          : "";
        patterns[id] = {
          id,
          label: label || null,
          stepCount: pattern.stepCount,
          channels: Object.fromEntries(
            channelIdsForChip(chip).map((channelId) => [
              channelId,
              parseChannel(chip, channelId, pattern.channels[channelId], id, notices),
            ]),
          ),
        };
      }

      const ids = Object.keys(patterns);
      requireThat(ids.length > 0, "no patterns");
      const known = (list) => (Array.isArray(list) ? list.filter((id) => Object.hasOwn(patterns, id)) : []);
      const patternOrder = [...new Set([...known(raw.patternOrder), ...ids])];

      return {
        state: {
          activeChip: chip,
          bpm: Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(raw.bpm))),
          loop: raw.loop === true,
          countdown: raw.countdown === true,
          channelGlobals: Object.fromEntries(
            channelIdsForChip(chip).map((channelId) => {
              const mixer = raw.channelGlobals?.[channelId] || {};
              return [channelId, {
                muted: mixer.muted === true,
                solo: mixer.solo === true,
                collapsed: mixer.collapsed === true,
              }];
            }),
          ),
          patterns,
          patternOrder,
          song: known(raw.song),
          currentPatternId: Object.hasOwn(patterns, raw.currentPatternId)
            ? raw.currentPatternId
            : patternOrder[0],
          transportMode: raw.transportMode === "song" ? "song" : "pattern",
        },
        notices,
      };
    }

    // Storia per undo/redo. Riceve snapshot JSON; `view` e' il pattern su cui
    // stava lavorando l'utente, per riportarlo dove la modifica e' avvenuta.
    function createHistory(limit = 100) {
      let past = [];
      let future = [];
      let present = null;

      return {
        reset(json, view) {
          past = [];
          future = [];
          present = { json, view };
        },
        // coalesce: la modifica continua la precedente (nota MIDI tenuta).
        record(json, view, { coalesce = false } = {}) {
          if (present && present.json === json) {
            return false;
          }
          if (!coalesce && present) {
            past.push(present);
            if (past.length > limit) past.shift();
          }
          present = { json, view };
          future = [];
          return true;
        },
        undo() {
          if (past.length === 0) return null;
          const undone = present;
          future.push(present);
          present = past.pop();
          return { json: present.json, view: undone.view };
        },
        redo() {
          if (future.length === 0) return null;
          past.push(present);
          present = future.pop();
          return { json: present.json, view: present.view };
        },
        canUndo: () => past.length > 0,
        canRedo: () => future.length > 0,
      };
    }

    return { SESSION_FILE_VERSION, serializeSession, parseSession, createHistory };
  },
);
