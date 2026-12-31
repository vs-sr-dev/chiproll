(function buildChipRollApp() {
  const root = document.getElementById("piano-roll-root");
  const patternRackRoot = document.getElementById("pattern-rack");
  const songLaneRoot = document.getElementById("song-lane");
  const SONG_DRAG_RACK_MIME = "application/x-chiproll-rack-pattern";
  const SONG_DRAG_REORDER_MIME = "application/x-chiproll-song-index";
  const chipSelect = document.getElementById("chip-select");
  const heroTitle = document.getElementById("hero-title");
  const heroCopy = document.getElementById("hero-copy");
  const heroChip = document.getElementById("hero-chip");
  const panelTitle = document.getElementById("panel-title");
  const playButton = document.getElementById("play-button");
  const stopButton = document.getElementById("stop-button");
  const loopButton = document.getElementById("loop-button");
  const countdownButton = document.getElementById("countdown-button");
  const clearButton = document.getElementById("clear-button");
  const bpmInput = document.getElementById("bpm-input");
  const stepCountSelect = document.getElementById("step-count-select");
  const modePatternButton = document.getElementById("mode-pattern-button");
  const modeSongButton = document.getElementById("mode-song-button");
  const saveButton = document.getElementById("save-button");
  const loadButton = document.getElementById("load-button");
  const loadFileInput = document.getElementById("load-file-input");
  const importButton = document.getElementById("import-button");
  const midiDeviceWrap = document.getElementById("midi-device-wrap");
  const midiDeviceSelect = document.getElementById("midi-device-select");
  const importOverlay = document.getElementById("import-overlay");
  const importClose = document.getElementById("import-close");
  const importDropZone = document.getElementById("import-drop-zone");
  const importFileInput = document.getElementById("import-file-input");
  const importStatus = document.getElementById("import-status");
  const importControls = document.getElementById("import-controls");
  const voiceStrategySelect = document.getElementById("voice-strategy-select");
  const importPatternLengthSelect = document.getElementById("import-pattern-length-select");
  const importSummary = document.getElementById("import-summary");
  const importTracksList = document.getElementById("import-tracks");
  const importUnassignedList = document.getElementById("import-unassigned");
  const importCancel = document.getElementById("import-cancel");
  const importConfirm = document.getElementById("import-confirm");
  const newButton = document.getElementById("new-button");
  const undoButton = document.getElementById("undo-button");
  const redoButton = document.getElementById("redo-button");
  const { parseMidi } = window.MidiParser;
  const { quantizeTrack } = window.Quantizer;
  const { reduceTrack } = window.VoiceReducer;
  const { computeImportTimingAdjustment } = window.ImportTiming;
  const { getGmFamily } = window.GmMapping;
  const { assignTracks } = window.TrackAssigner;
  const { writeImport } = window.ImportWriter;
  const { serializeSession, parseSession, createHistory } = window.SessionFile;
  const { createSequencer } = window.Sequencer;
  const exporters = window.Exporters;
  const {
    BPM_MAX,
    BPM_MIN,
    CHANNELS,
    STEP_COUNT_OPTIONS,
    channelIdsForChip,
    channelsForPattern,
    createEmptyPattern,
    createEntry,
    getEntryAt,
    isTied,
    isValidAudc,
    midiToHz,
    noiseSpec,
    runLengthAt,
    setEntry,
    timbreOptionsForChip,
  } = window.ChipModel;
  const audio = window.AudioEngine.createAudioEngine();
  const VOICE_STRATEGIES = ["highest", "lowest", "last"];
  const PREVIEW_DURATION_SECONDS = 0.15;
  const CHIP_OPTIONS = {
    NES: {
      heroTitle: "ChipRoll - NES / Famicom",
      heroCopy:
        "Four separate NES channels, 8 to 32 steps per pattern and instant playback. Pulse 1 / Pulse 2 / Triangle are pitched; Noise is percussive.",
      heroChip: "NES / Famicom",
      panelTitle: "Pulse 1 / Pulse 2 / Triangle / Noise",
    },
    TIA: {
      heroTitle: "ChipRoll - Atari TIA",
      heroCopy:
        "Two TIA channels with per-lane selectable timbre. Each timbre shows only the pitches physically available on the chip.",
      heroChip: "Atari TIA",
      panelTitle: "TIA Ch.1 / TIA Ch.2",
    },
    POKEY: {
      heroTitle: "ChipRoll - Atari POKEY",
      heroCopy:
        "Four POKEY channels: Pure tone and Noise cover B2-B7, Buzz covers the basses (C1-C6). Each channel has a per-pattern timbre (Pure tone / Buzz / Noise) — to switch timbre on the same channel mid-song, use a separate pattern.",
      heroChip: "Atari POKEY",
      panelTitle: "POKEY Ch.1 / Ch.2 / Ch.3 / Ch.4",
    },
  };
  // Pattern-aware state (Step 1 del refactor patterns/song).
  // - patterns: dict { [id]: Pattern }, dove Pattern = { id, label, stepCount, channels: { [id]: { notes: Map, audc? } } }
  // - channelGlobals: mixer state (muted/solo/collapsed) trasversale a tutti i pattern.
  // - patternOrder: ordine dei pattern nel rack (puo' divergere da song).
  // - song: sequenza di patternId per Song mode.
  // - currentPatternId / transportMode: stato di edit/playback, salvati nel JSON.
  const appState = {
    activeChip: "NES",
    bpm: 120,
    loop: false,
    countdown: false,
    patterns: {},
    patternOrder: [],
    song: [],
    currentPatternId: null,
    transportMode: "pattern",
    channelGlobals: {},
  };

  // MIDI input state. Single-target model: at most one channel has any MIDI
  // role active. play/rec possono essere entrambi su quel canale ma cliccare
  // un ruolo su un altro canale azzera lo stato del canale precedente.
  const MIDI_DEVICE_KEY = "chiproll.midi.deviceId";
  const midi = {
    supported: typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function",
    access: null,
    inputs: [],
    selectedInputId: null,
    selectedInput: null,
    playChannelId: null,
    recChannelId: null,
    activePlayVoices: new Map(),
    activeRecHolds: new Map(),
  };

  // Counter per la generazione di ID pattern (P1, P2, ...). Non si decrementa mai
  // alla delete per evitare collisioni con pattern referenziati nella song.
  let patternIdCounter = 0;

  function nextPatternId() {
    patternIdCounter += 1;
    return `P${patternIdCounter}`;
  }

  function currentPattern() {
    return appState.patterns[appState.currentPatternId];
  }

  function currentStepCount() {
    const pattern = currentPattern();
    return pattern ? pattern.stepCount : 16;
  }

  function channelData(channelId, patternId = appState.currentPatternId) {
    const pattern = appState.patterns[patternId];
    return pattern ? pattern.channels[channelId] : undefined;
  }

  function channelMixer(channelId) {
    return appState.channelGlobals[channelId];
  }

  function getChannelIds() {
    return Object.keys(appState.channelGlobals);
  }

  // Pattern in edit-label inline. null = nessun pattern in editing.
  // Quando settato, renderPatternRack() disegna un <input> al posto della pill.
  let editingPatternLabelId = null;

  function renderPatternRack() {
    patternRackRoot.innerHTML = "";

    const onlyOnePattern = appState.patternOrder.length === 1;

    for (const patternId of appState.patternOrder) {
      const pattern = appState.patterns[patternId];
      const isActive = patternId === appState.currentPatternId;
      const isEditing = patternId === editingPatternLabelId;

      if (isEditing) {
        patternRackRoot.appendChild(renderPatternLabelInput(pattern));
        continue;
      }

      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = `pattern-pill ${isActive ? "active" : ""}`.trim();
      pill.setAttribute("role", "tab");
      pill.setAttribute("aria-selected", String(isActive));
      pill.dataset.patternId = patternId;
      pill.draggable = true;
      pill.addEventListener("dragstart", (event) => {
        event.dataTransfer.effectAllowed = "copy";
        event.dataTransfer.setData(SONG_DRAG_RACK_MIME, patternId);
        pill.classList.add("dragging");
      });
      pill.addEventListener("dragend", () => {
        pill.classList.remove("dragging");
      });

      const idSpan = document.createElement("span");
      idSpan.className = "pattern-pill-id";
      idSpan.textContent = patternId;
      pill.appendChild(idSpan);

      if (pattern.label) {
        const labelSpan = document.createElement("span");
        labelSpan.className = "pattern-pill-label";
        labelSpan.textContent = pattern.label;
        pill.appendChild(labelSpan);
      }

      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.className = "pattern-pill-delete";
      deleteButton.setAttribute("aria-label", `Delete pattern ${patternId}`);
      deleteButton.textContent = "×";
      if (onlyOnePattern) {
        deleteButton.disabled = true;
      }
      deleteButton.addEventListener("click", (event) => {
        // Stop propagation: il click sulla X non deve switchare al pattern.
        event.stopPropagation();
        deletePattern(patternId);
      });
      pill.appendChild(deleteButton);

      pill.addEventListener("click", () => switchPattern(patternId));
      pill.addEventListener("dblclick", (event) => {
        event.preventDefault();
        editingPatternLabelId = patternId;
        renderPatternRack();
      });

      patternRackRoot.appendChild(pill);
    }

    const addButton = document.createElement("button");
    addButton.type = "button";
    addButton.className = "pattern-rack-add";
    addButton.setAttribute("aria-label", "Add pattern");
    addButton.textContent = "+";
    addButton.addEventListener("click", createPattern);
    patternRackRoot.appendChild(addButton);
  }

  function renderPatternLabelInput(pattern) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "pattern-pill-label-input";
    input.value = pattern.label || "";
    input.placeholder = pattern.id;
    input.setAttribute("aria-label", `Rename ${pattern.id}`);
    input.maxLength = 32;

    // Togliere l'input dal DOM scatena un blur: il flag evita il doppio commit.
    let done = false;
    const commit = () => {
      if (done) {
        return;
      }
      done = true;
      const value = input.value.trim();
      pattern.label = value === "" ? null : value;
      editingPatternLabelId = null;
      renderPatternRack();
      renderSongLane();
      commitChange();
    };
    const cancel = () => {
      done = true;
      editingPatternLabelId = null;
      renderPatternRack();
    };

    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commit();
      } else if (event.key === "Escape") {
        event.preventDefault();
        cancel();
      }
    });
    input.addEventListener("blur", commit);
    // Focus + select dopo il mount nel DOM (microtask).
    queueMicrotask(() => {
      input.focus();
      input.select();
    });
    return input;
  }

  function renderSongLane() {
    songLaneRoot.innerHTML = "";

    const label = document.createElement("span");
    label.className = "song-lane-label";
    label.textContent = "Song";
    songLaneRoot.appendChild(label);

    if (appState.song.length === 0) {
      const empty = document.createElement("span");
      empty.className = "song-lane-empty";
      empty.textContent = "Drag patterns here to build the song";
      songLaneRoot.appendChild(empty);
    }

    for (let i = 0; i < appState.song.length; i += 1) {
      songLaneRoot.appendChild(renderSongSlot(i));
    }

    songLaneRoot.appendChild(renderSongTail());
  }

  function renderSongSlot(index) {
    const patternId = appState.song[index];
    const pattern = appState.patterns[patternId];

    const slot = document.createElement("span");
    slot.className = "song-lane-slot";
    slot.dataset.songIndex = String(index);

    const indicator = document.createElement("span");
    indicator.className = "song-drop-indicator";
    slot.appendChild(indicator);

    const pill = document.createElement("span");
    const isPlayingHere = index === activeSongIndex;
    pill.className = `song-pill ${isPlayingHere ? "playing" : ""}`.trim();
    pill.setAttribute("role", "listitem");
    pill.draggable = true;
    pill.dataset.songIndex = String(index);

    const idSpan = document.createElement("span");
    idSpan.className = "song-pill-id";
    idSpan.textContent = patternId;
    pill.appendChild(idSpan);

    if (pattern && pattern.label) {
      const labelSpan = document.createElement("span");
      labelSpan.className = "pattern-pill-label";
      labelSpan.textContent = pattern.label;
      pill.appendChild(labelSpan);
    }

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "song-pill-delete";
    deleteButton.setAttribute("aria-label", `Remove ${patternId} at position ${index + 1}`);
    deleteButton.textContent = "×";
    deleteButton.addEventListener("click", (event) => {
      event.stopPropagation();
      removeSongEntryAt(index);
    });
    deleteButton.addEventListener("mousedown", (event) => {
      // Evita che il mousedown sulla X faccia partire il drag del pill.
      event.stopPropagation();
    });
    pill.appendChild(deleteButton);

    pill.addEventListener("dragstart", (event) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(SONG_DRAG_REORDER_MIME, String(index));
      pill.classList.add("dragging");
    });
    pill.addEventListener("dragend", () => {
      pill.classList.remove("dragging");
    });

    slot.appendChild(pill);

    slot.addEventListener("dragover", (event) => {
      if (!hasSongPayload(event)) {
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = isRackPayload(event) ? "copy" : "move";
      clearSongDropIndicators();
      slot.classList.add("drop-before");
    });
    slot.addEventListener("dragleave", (event) => {
      if (event.currentTarget.contains(event.relatedTarget)) {
        return;
      }
      slot.classList.remove("drop-before");
    });
    slot.addEventListener("drop", (event) => {
      if (!hasSongPayload(event)) {
        return;
      }
      event.preventDefault();
      slot.classList.remove("drop-before");
      handleSongDrop(event, index);
    });

    return slot;
  }

  function renderSongTail() {
    const tail = document.createElement("span");
    tail.className = "song-lane-tail";

    const indicator = document.createElement("span");
    indicator.className = "song-drop-indicator";
    tail.appendChild(indicator);

    tail.addEventListener("dragover", (event) => {
      if (!hasSongPayload(event)) {
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = isRackPayload(event) ? "copy" : "move";
      clearSongDropIndicators();
      tail.classList.add("drop-active");
    });
    tail.addEventListener("dragleave", (event) => {
      if (event.currentTarget.contains(event.relatedTarget)) {
        return;
      }
      tail.classList.remove("drop-active");
    });
    tail.addEventListener("drop", (event) => {
      if (!hasSongPayload(event)) {
        return;
      }
      event.preventDefault();
      tail.classList.remove("drop-active");
      handleSongDrop(event, appState.song.length);
    });

    return tail;
  }

  function hasSongPayload(event) {
    const types = Array.from(event.dataTransfer.types || []);
    return types.includes(SONG_DRAG_RACK_MIME) || types.includes(SONG_DRAG_REORDER_MIME);
  }

  function isRackPayload(event) {
    // I browser bloccano getData() in dragover; types resta accessibile, quindi
    // discriminiamo source via MIME distinta (rack vs song-reorder).
    return Array.from(event.dataTransfer.types || []).includes(SONG_DRAG_RACK_MIME);
  }

  function clearSongDropIndicators() {
    const slots = songLaneRoot.querySelectorAll(".song-lane-slot.drop-before");
    slots.forEach((s) => s.classList.remove("drop-before"));
    const tails = songLaneRoot.querySelectorAll(".song-lane-tail.drop-active");
    tails.forEach((t) => t.classList.remove("drop-active"));
  }

  function handleSongDrop(event, targetIndex) {
    const rackPatternId = event.dataTransfer.getData(SONG_DRAG_RACK_MIME);
    if (rackPatternId) {
      if (!appState.patterns[rackPatternId]) {
        return;
      }
      appState.song.splice(targetIndex, 0, rackPatternId);
      renderSongLane();
      commitChange();
      return;
    }
    const reorderRaw = event.dataTransfer.getData(SONG_DRAG_REORDER_MIME);
    if (reorderRaw === "") {
      return;
    }
    const fromIndex = Number(reorderRaw);
    if (!Number.isInteger(fromIndex) || fromIndex < 0 || fromIndex >= appState.song.length) {
      return;
    }
    // Drop su se stesso o subito dopo se stesso: no-op.
    if (targetIndex === fromIndex || targetIndex === fromIndex + 1) {
      return;
    }
    const [moved] = appState.song.splice(fromIndex, 1);
    const adjustedTarget = targetIndex > fromIndex ? targetIndex - 1 : targetIndex;
    appState.song.splice(adjustedTarget, 0, moved);
    renderSongLane();
    commitChange();
  }

  function removeSongEntryAt(index) {
    if (index < 0 || index >= appState.song.length) {
      return;
    }
    appState.song.splice(index, 1);
    renderSongLane();
    commitChange();
  }

  function switchPattern(id) {
    if (id === appState.currentPatternId) {
      return;
    }
    if (!appState.patterns[id]) {
      return;
    }
    stopPlayback();
    appState.currentPatternId = id;
    render();
  }

  function createPattern() {
    // Eredita stepCount del pattern corrente (decisione D1.opt1).
    // Note vuote, AUDC TIA al default (12).
    const inheritedStepCount = currentStepCount();
    const newId = nextPatternId();
    appState.patterns[newId] = createEmptyPattern(newId, appState.activeChip, inheritedStepCount);
    appState.patternOrder.push(newId);
    appState.song.push(newId);
    stopPlayback();
    appState.currentPatternId = newId;
    render();
    commitChange();
  }

  function duplicatePattern(sourceId) {
    const source = appState.patterns[sourceId];
    if (!source) {
      return;
    }

    const newId = nextPatternId();

    // Deep clone canali + note. Le note sono oggetti plain; spread basta.
    const channels = {};
    for (const [chId, chData] of Object.entries(source.channels)) {
      const notesMap = new Map();
      for (const [key, entry] of chData.notes.entries()) {
        notesMap.set(key, { ...entry });
      }
      const out = { notes: notesMap };
      if (chData.audc !== undefined) {
        out.audc = chData.audc;
      }
      channels[chId] = out;
    }

    appState.patterns[newId] = {
      id: newId,
      label: null,
      stepCount: source.stepCount,
      channels,
    };

    // Inserisce subito dopo il source nel rack; appende alla song
    // (coerente con createPattern).
    const orderIdx = appState.patternOrder.indexOf(sourceId);
    if (orderIdx === -1) {
      appState.patternOrder.push(newId);
    } else {
      appState.patternOrder.splice(orderIdx + 1, 0, newId);
    }
    appState.song.push(newId);

    stopPlayback();
    appState.currentPatternId = newId;
    render();
    commitChange();
  }

  function goToAdjacentPattern(direction) {
    const order = appState.patternOrder;
    if (order.length <= 1) {
      return;
    }
    const idx = order.indexOf(appState.currentPatternId);
    if (idx === -1) {
      return;
    }
    const nextIdx = (idx + direction + order.length) % order.length;
    switchPattern(order[nextIdx]);
  }

  function deletePattern(id) {
    if (appState.patternOrder.length <= 1) {
      return;
    }
    if (!appState.patterns[id]) {
      return;
    }

    const songRefs = appState.song.filter((pid) => pid === id).length;
    if (songRefs > 0) {
      const confirmed = window.confirm(
        `Pattern ${id} is used ${songRefs} time${songRefs === 1 ? "" : "s"} in the song. Delete and remove from song?`,
      );
      if (!confirmed) {
        return;
      }
    }

    // Il pattern potrebbe essere in coda di riproduzione: senza lo stop, la
    // vista finiva per seguirne uno che non esiste piu' e la griglia spariva.
    stopPlayback();
    appState.song = appState.song.filter((pid) => pid !== id);
    appState.patternOrder = appState.patternOrder.filter((pid) => pid !== id);
    delete appState.patterns[id];

    if (appState.currentPatternId === id) {
      appState.currentPatternId = appState.patternOrder[0];
    }

    render();
    commitChange();
  }
  const DEFAULT_IMPORT_PATTERN_LENGTH = 32;
  const VALID_IMPORT_PATTERN_LENGTHS = new Set([8, 16, 32]);
  const importSession = {
    parsedSong: null,
    result: null,
    overrides: new Map(),
    voiceStrategy: "highest",
    patternLength: DEFAULT_IMPORT_PATTERN_LENGTH,
  };
  let isPlaying = false;
  // Cresce a ogni Play/Stop: un avvio rimasto in attesa dell'audio si accorge di
  // essere stato superato (due Play rapidi raddoppiavano tutte le voci).
  let transportToken = 0;
  const AUTOSAVE_KEY = "chiproll.autosave";
  const history = createHistory();
  let autosaveTimerId = null;
  let autosaveWorks = true;
  let hasUnsavedChanges = false;
  let activeStep = null;
  let activeSongIndex = null;
  let dragState = null;
  let suppressNextClick = false;
  const DRAG_THRESHOLD_PX = 4;
  const dragPreviewCells = new Set();
  // Lane renderizzate: sezione e celle per colonna, per spostare la barra del
  // playhead senza ricostruire la griglia.
  const lanes = new Map();

  resetChannelsForChip("NES");
  const restoredSession = restoreAutosave();

  playButton.addEventListener("click", () => {
    void startPlayback();
  });

  stopButton.addEventListener("click", () => {
    stopPlayback();
  });

  loopButton.addEventListener("click", () => {
    appState.loop = !appState.loop;
    updateLoopButtonVisual();
  });

  countdownButton.addEventListener("click", () => {
    appState.countdown = !appState.countdown;
    updateCountdownButtonVisual();
  });

  clearButton.addEventListener("click", () => {
    clearAllNotes();
  });

  bpmInput.addEventListener("change", (event) => {
    handleBpmChange(event);
  });

  stepCountSelect.addEventListener("change", (event) => {
    handleStepCountChange(event);
  });

  modePatternButton.addEventListener("click", () => setTransportMode("pattern"));
  modeSongButton.addEventListener("click", () => setTransportMode("song"));

  saveButton.addEventListener("click", handleSaveSession);
  loadButton.addEventListener("click", () => loadFileInput.click());
  newButton.addEventListener("click", handleNewSession);
  undoButton.addEventListener("click", () => applyHistory(history.undo()));
  redoButton.addEventListener("click", () => applyHistory(history.redo()));
  loadFileInput.addEventListener("change", (event) => {
    void handleLoadFileSelected(event);
  });

  importButton.addEventListener("click", openImportPanel);
  importClose.addEventListener("click", closeImportPanel);
  importCancel.addEventListener("click", closeImportPanel);
  importConfirm.addEventListener("click", handleConfirmImport);
  importFileInput.addEventListener("change", (event) => {
    void handleImportFileSelected(event);
  });
  importDropZone.addEventListener("click", () => importFileInput.click());
  importDropZone.addEventListener("dragover", handleDragOver);
  importDropZone.addEventListener("dragleave", handleDragLeave);
  voiceStrategySelect.addEventListener("change", (event) => {
    handleVoiceStrategyChange(event.target.value);
  });
  importPatternLengthSelect.addEventListener("change", (event) => {
    handleImportPatternLengthChange(event.target.value);
  });

  chipSelect.addEventListener("change", (event) => {
    handleChipChange(event.target.value);
  });

  // Un file lasciato fuori dal riquadro verrebbe aperto dal browser al posto
  // dell'app: lo prendiamo ovunque cada.
  document.addEventListener("dragover", (event) => {
    if (isFileDrag(event)) {
      event.preventDefault();
    }
  });
  document.addEventListener("drop", (event) => {
    if (isFileDrag(event)) {
      event.preventDefault();
      importDropZone.classList.remove("dragging");
      void handleDroppedFile(event.dataTransfer.files[0]);
    }
  });

  document.addEventListener("visibilitychange", () => {
    // In background i timer rallentano: allargo subito la finestra programmata.
    sequencer.tick();
  });
  window.addEventListener("pagehide", saveAutosave);
  window.addEventListener("beforeunload", (event) => {
    saveAutosave();
    if (!autosaveWorks && hasUnsavedChanges && isSessionDirty()) {
      event.preventDefault();
    }
  });

  document.addEventListener("keydown", (event) => {
    void handleGlobalKeydown(event);
  });

  document.addEventListener("mousemove", handleDocumentMouseMove);

  document.addEventListener("mouseup", (event) => {
    if (event.button !== 0 || !dragState) {
      return;
    }

    const mode = dragState.mode;

    if (mode === "pending") {
      // Sotto soglia: trattato come click puro, lascio fare al click handler.
      cleanupDragPreviewVisuals();
      dragState = null;
      return;
    }

    if (mode === "create") {
      const moved = dragState.startStep !== dragState.currentStep;
      if (moved) {
        suppressClickBriefly();
        finalizeDragCreate();
      } else {
        // Threshold attraversata ma cella invariata (wobble): cleanup e lascio
        // che il click handler faccia il toggleCell come per un single-click.
        cleanupDragPreviewVisuals();
        dragState = null;
      }
      return;
    }

    if (mode === "move-block") {
      suppressClickBriefly();
      finalizeMoveBlock();
      return;
    }

    if (mode === "move-pitch") {
      suppressClickBriefly();
      finalizeMovePitch();
      return;
    }
  });

  function suppressClickBriefly() {
    suppressNextClick = true;
    setTimeout(() => {
      suppressNextClick = false;
    }, 0);
  }

  function render() {
    // stepCount e' per-pattern: switchando pattern, il select del transport
    // riflette il valore del nuovo pattern attivo.
    stepCountSelect.value = String(currentStepCount());

    // Mentre si rinomina, il rack resta com'e': ricostruirlo chiuderebbe l'input.
    if (editingPatternLabelId === null || !patternRackRoot.querySelector("input")) {
      renderPatternRack();
    }
    renderSongLane();

    root.innerHTML = "";
    lanes.clear();
    updateHeaderCopy();

    const channelsStack = document.createElement("div");
    channelsStack.className = "channels-stack";

    for (const channel of getCurrentChannels()) {
      channelsStack.appendChild(renderChannel(channel));
    }

    root.appendChild(channelsStack);
    root.appendChild(renderExportSection());
  }

  // Ridisegna un solo canale: e' il costo di quasi tutte le modifiche.
  function renderLane(channelId) {
    const previous = lanes.get(channelId);
    const channel = getCurrentChannels().find((item) => item.id === channelId);
    if (!previous || !channel) {
      render();
      return;
    }
    const scrollTop = previous.element.querySelector(".roll-layout")?.scrollTop ?? 0;
    previous.element.replaceWith(renderChannel(channel));
    const layout = lanes.get(channelId).element.querySelector(".roll-layout");
    if (layout) {
      layout.scrollTop = scrollTop;
    }
  }

  function setActiveStep(step) {
    if (step === activeStep) {
      return;
    }
    for (const { columns } of lanes.values()) {
      if (activeStep !== null) {
        columns[activeStep]?.forEach((cell) => cell.classList.remove("playing"));
      }
      if (step !== null) {
        columns[step]?.forEach((cell) => cell.classList.add("playing"));
      }
    }
    activeStep = step;
  }

  function updateHeaderCopy() {
    const copy = CHIP_OPTIONS[appState.activeChip];
    heroTitle.textContent = copy.heroTitle;
    heroCopy.textContent = copy.heroCopy;
    heroChip.textContent = copy.heroChip;
    panelTitle.textContent = copy.panelTitle;
  }

  function renderChannel(channel) {
    const data = channelData(channel.id);
    const mixer = channelMixer(channel.id);
    const lane = document.createElement("section");
    lanes.set(channel.id, { element: lane, columns: [] });
    lane.className = `channel-lane lane-${channel.laneClass} ${mixer.collapsed ? "collapsed" : ""}`.trim();

    const laneHeader = document.createElement("div");
    laneHeader.className = "channel-header";

    const laneTitle = document.createElement("div");
    laneTitle.className = "channel-title";

    const laneEyebrow = document.createElement("p");
    laneEyebrow.className = "channel-label";
    laneEyebrow.textContent = channel.kind === "noise" ? "Percussion" : "Pitched";

    const laneName = document.createElement("h3");
    laneName.textContent = (channel.profile === "TIA" || channel.profile === "POKEY")
      ? `${channel.name} - ${channel.timbreLabel}`
      : channel.name;

    laneTitle.appendChild(laneEyebrow);
    laneTitle.appendChild(laneName);

    const laneControls = document.createElement("div");
    laneControls.className = "channel-controls";

    const collapseButton = document.createElement("button");
    collapseButton.type = "button";
    collapseButton.className = "lane-button collapse-button";
    collapseButton.textContent = mixer.collapsed ? "^" : "v";
    collapseButton.setAttribute(
      "aria-label",
      mixer.collapsed ? `Expand ${channel.name}` : `Collapse ${channel.name}`,
    );
    collapseButton.addEventListener("click", () => toggleCollapsed(channel.id));

    laneControls.appendChild(collapseButton);

    if (channel.profile === "TIA" || channel.profile === "POKEY") {
      laneControls.appendChild(renderTimbreSelect(channel, data));
    }

    const muteButton = document.createElement("button");
    muteButton.type = "button";
    muteButton.className = `lane-button ${mixer.muted ? "active" : ""}`.trim();
    muteButton.textContent = "Mute";
    muteButton.addEventListener("click", () => toggleMute(channel.id));

    const soloButton = document.createElement("button");
    soloButton.type = "button";
    soloButton.className = `lane-button ${mixer.solo ? "active" : ""}`.trim();
    soloButton.textContent = "Solo";
    soloButton.addEventListener("click", () => toggleSolo(channel.id));

    laneControls.appendChild(muteButton);
    laneControls.appendChild(soloButton);

    if (channel.kind !== "noise") {
      const midiAvailable = !!midi.selectedInputId;
      const isMidiPlay = midi.playChannelId === channel.id;
      const isMidiRec = midi.recChannelId === channel.id;

      const midiPlayButton = document.createElement("button");
      midiPlayButton.type = "button";
      midiPlayButton.className = `lane-button midi-button midi-play ${isMidiPlay ? "active" : ""}`.trim();
      midiPlayButton.textContent = "MIDI▶";
      midiPlayButton.title = midiAvailable
        ? `Route MIDI input to ${channel.name} (live monitor)`
        : "Connect a MIDI controller and pick a device to enable";
      midiPlayButton.disabled = !midiAvailable;
      midiPlayButton.addEventListener("click", () => setMidiPlay(channel.id));

      const midiRecButton = document.createElement("button");
      midiRecButton.type = "button";
      midiRecButton.className = `lane-button midi-button midi-rec ${isMidiRec ? "active" : ""}`.trim();
      midiRecButton.textContent = "MIDI●";
      midiRecButton.title = midiAvailable
        ? `Arm ${channel.name} for MIDI punch-in recording (during transport Play)`
        : "Connect a MIDI controller and pick a device to enable";
      midiRecButton.disabled = !midiAvailable;
      midiRecButton.addEventListener("click", () => setMidiRec(channel.id));

      laneControls.appendChild(midiPlayButton);
      laneControls.appendChild(midiRecButton);
    }

    if (channel.kind !== "noise") {
      const octDownButton = document.createElement("button");
      octDownButton.type = "button";
      octDownButton.className = "lane-button shift-button";
      octDownButton.textContent = "Oct↓";
      octDownButton.title = `Octave down (${channel.name})`;
      octDownButton.addEventListener("click", () => shiftChannelNotes(channel.id, "octave", -1));

      const octUpButton = document.createElement("button");
      octUpButton.type = "button";
      octUpButton.className = "lane-button shift-button";
      octUpButton.textContent = "Oct↑";
      octUpButton.title = `Octave up (${channel.name})`;
      octUpButton.addEventListener("click", () => shiftChannelNotes(channel.id, "octave", +1));

      const trDownButton = document.createElement("button");
      trDownButton.type = "button";
      trDownButton.className = "lane-button shift-button";
      trDownButton.textContent = "Tr↓";
      trDownButton.title = channel.profile === "TIA"
        ? `Shift 1 row down (${channel.name})`
        : `Transpose 1 semitone down (${channel.name})`;
      trDownButton.addEventListener("click", () => shiftChannelNotes(channel.id, "semitone", -1));

      const trUpButton = document.createElement("button");
      trUpButton.type = "button";
      trUpButton.className = "lane-button shift-button";
      trUpButton.textContent = "Tr↑";
      trUpButton.title = channel.profile === "TIA"
        ? `Shift 1 row up (${channel.name})`
        : `Transpose 1 semitone up (${channel.name})`;
      trUpButton.addEventListener("click", () => shiftChannelNotes(channel.id, "semitone", +1));

      laneControls.appendChild(octDownButton);
      laneControls.appendChild(octUpButton);
      laneControls.appendChild(trDownButton);
      laneControls.appendChild(trUpButton);
    }

    laneHeader.appendChild(laneTitle);
    laneHeader.appendChild(laneControls);
    lane.appendChild(laneHeader);

    if (mixer.collapsed) {
      lane.appendChild(renderCollapsedSummary(channel.id));
    } else {
      lane.appendChild(renderGrid(channel, data));
    }

    return lane;
  }

  function renderCollapsedSummary(channelId) {
    const summary = document.createElement("div");
    summary.className = "collapsed-summary";
    const noteCount = channelData(channelId).notes.size;
    summary.textContent = noteCount === 0
      ? "Lane collapsed. No notes."
      : `Lane collapsed. ${noteCount} note${noteCount === 1 ? "" : "s"}.`;
    return summary;
  }

  const EXPORTS = {
    NES: [
      ["famitracker", "FamiTracker Text", exporters.buildFamiTrackerText],
      ["ca65", "ca65 Assembly", exporters.buildCa65Assembly],
    ],
    TIA: [["tia-ca65", "TIA-native ca65", exporters.buildTiaCa65Assembly]],
    POKEY: [["pokey-ca65", "POKEY-native ca65", exporters.buildPokeyCa65Assembly]],
  };

  function renderExportSection() {
    const section = document.createElement("section");
    section.className = "export-section";

    const header = document.createElement("div");
    header.className = "export-header";

    const titleWrap = document.createElement("div");
    const label = document.createElement("p");
    label.className = "panel-label";
    label.textContent = "Export";
    const title = document.createElement("h3");
    title.className = "export-title";
    title.textContent = "Copy to clipboard";
    titleWrap.appendChild(label);
    titleWrap.appendChild(title);

    const description = document.createElement("p");
    description.className = "export-copy";
    description.textContent =
      "Generate text or JSON from the current session — no downloads or extra windows.";

    header.appendChild(titleWrap);
    header.appendChild(description);
    section.appendChild(header);

    const buttons = document.createElement("div");
    buttons.className = "export-buttons";
    const entries = [
      ...EXPORTS[appState.activeChip],
      ["json", "Generic JSON", exporters.buildGenericSessionJson],
    ];

    for (const [id, name, build] of entries) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "transport-button export-button";
      button.textContent = name;
      button.addEventListener("click", () => {
        void runExport(button, name, build);
      });
      button.dataset.exportId = id;
      buttons.appendChild(button);
    }

    section.appendChild(buttons);
    return section;
  }

  function renderTimbreSelect(channel, data) {
    const options = timbreOptionsForChip(channel.profile);

    const wrapper = document.createElement("label");
    wrapper.className = "timbre-select-wrap";

    const text = document.createElement("span");
    text.className = "timbre-select-label";
    text.textContent = "Timbre";

    const select = document.createElement("select");
    select.className = "timbre-select";
    select.setAttribute("data-channel-id", channel.id);
    select.addEventListener("change", (event) => {
      changeTimbre(channel.id, Number(event.target.value));
    });

    for (const option of options) {
      const optionElement = document.createElement("option");
      optionElement.value = String(option.audc);
      optionElement.textContent = option.label;
      select.appendChild(optionElement);
    }

    select.value = String(data.audc);

    wrapper.appendChild(text);
    wrapper.appendChild(select);
    return wrapper;
  }

  function renderGrid(channel, data) {
    const layout = document.createElement("div");
    layout.className = "roll-layout";

    const stepCount = currentStepCount();
    const { columns } = lanes.get(channel.id);
    const grid = document.createElement("div");
    grid.className = "roll-grid";
    grid.style.gridTemplateColumns = `88px repeat(${stepCount}, minmax(0, 1fr))`;

    const corner = document.createElement("div");
    corner.className = "corner-cell";
    corner.textContent = channel.rowLabel;
    grid.appendChild(corner);

    for (let step = 0; step < stepCount; step += 1) {
      const header = document.createElement("div");
      header.className = "step-header";
      header.textContent = String(step + 1).padStart(2, "0");
      grid.appendChild(header);
    }

    for (const row of channel.rows) {
      const label = document.createElement("div");
      label.className = `note-label ${row.isBlackKey ? "black" : ""}`.trim();
      label.textContent = row.label;
      grid.appendChild(label);

      for (let step = 0; step < stepCount; step += 1) {
        const key = `${row.id}:${step}`;
        const occupied = data.notes.get(key);
        // continuesLeft: la cella corrente e' marcata come continuazione e ha
        // un vicino sinistro nella stessa riga (tipicamente sempre vero per dati ben formati).
        // continuesRight: il vicino destro nella stessa riga e' marcato come continuazione.
        let continuesLeft = false;
        let continuesRight = false;
        if (occupied) {
          if (occupied.isContinuation === true && step > 0 && data.notes.has(`${row.id}:${step - 1}`)) {
            continuesLeft = true;
          }
          if (step < stepCount - 1) {
            const nextEntry = data.notes.get(`${row.id}:${step + 1}`);
            if (nextEntry && nextEntry.isContinuation === true) {
              continuesRight = true;
            }
          }
        }
        const cell = document.createElement("button");
        cell.type = "button";
        cell.className = [
          "grid-cell",
          channel.laneClass,
          row.isBlackKey ? "black" : "",
          occupied ? "occupied" : "",
          continuesRight ? "continues-right" : "",
          activeStep === step ? "playing" : "",
        ]
          .filter(Boolean)
          .join(" ");
        cell.dataset.cellKey = `${channel.id}:${row.id}:${step}`;
        cell.setAttribute("aria-label", `${channel.name}, step ${step + 1}, ${row.label}`);
        cell.addEventListener("mousedown", (event) => {
          handleCellMouseDown(event, channel, row, step, !!occupied);
        });
        cell.addEventListener("mouseenter", () => {
          handleCellMouseEnter(channel, row, step);
        });
        cell.addEventListener("click", () => {
          if (suppressNextClick) {
            suppressNextClick = false;
            return;
          }
          toggleCell(channel, row, step);
        });

        if (occupied) {
          cell.appendChild(renderCellContent(channel, occupied, continuesLeft, continuesRight));
        }

        (columns[step] ||= []).push(cell);
        grid.appendChild(cell);
      }
    }

    layout.appendChild(grid);
    return layout;
  }

  function renderCellContent(channel, entry, continuesLeft = false, continuesRight = false) {
    const notePill = document.createElement("div");
    const continuesClasses = [
      continuesLeft ? "continues-left" : "",
      continuesRight ? "continues-right" : "",
    ]
      .filter(Boolean)
      .join(" ");
    notePill.className = `note-pill channel-${channel.laneClass}${continuesClasses ? ` ${continuesClasses}` : ""}`;

    const title = document.createElement("div");
    title.className = "note-pill-title";
    title.textContent = entry.noteName;
    notePill.appendChild(title);

    if (channel.supportsIntonation && entry.nearest && Number.isFinite(entry.nearest.scarto_cents)) {
      notePill.className = `${notePill.className} ${getIntonationClassName(entry.nearest.scarto_cents)}`;
      const subtitle = document.createElement("div");
      subtitle.className = "note-pill-cents";
      subtitle.textContent = formatCents(entry.nearest.scarto_cents);
      notePill.appendChild(subtitle);
    }

    return notePill;
  }

  function toggleCell(channel, row, step) {
    const data = channelData(channel.id);
    const key = `${row.id}:${step}`;

    if (data.notes.has(key)) {
      data.notes.delete(key);
      renderLane(channel.id);
      commitChange();
      return;
    }

    const entry = createEntry(channel, row, step);
    setEntry(data, entry);

    // Prima la griglia, poi il suono: se l'audio tarda a sbloccarsi la nota
    // sarebbe gia' nei dati ma non a schermo.
    renderLane(channel.id);
    commitChange();
    previewChannelEntry(channel, entry);
  }

  function handleCellMouseDown(event, channel, row, step, isOccupied) {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();

    // Se la cella e' occupata, precalcolo il run a cui appartiene per i modi
    // move-block / move-pitch. mousedown da solo non avvia ancora nessun modo:
    // il modo si determina al primo movimento oltre la soglia.
    const blockSpan = isOccupied ? findRunSpan(channel.id, row.id, step) : null;

    dragState = {
      mode: "pending",
      channel,
      row,
      channelId: channel.id,
      rowId: row.id,
      startStep: step,
      currentStep: step,
      hoverStep: step,
      targetRowId: row.id,
      targetRow: row,
      startedOnOccupied: isOccupied,
      blockSpan,
      mouseStartX: event.clientX,
      mouseStartY: event.clientY,
    };
    // Niente preview in modo pending (sotto soglia).
  }

  function handleCellMouseEnter(channel, row, step) {
    if (!dragState || dragState.mode === "pending") {
      return;
    }
    if (dragState.channelId !== channel.id) {
      return;
    }

    if (dragState.mode === "create") {
      // Create e' row-locked sulla riga di partenza.
      if (dragState.rowId !== row.id) {
        return;
      }
      if (step === dragState.currentStep) {
        return;
      }
      dragState.currentStep = step;
      applyDragPreviewVisuals();
      return;
    }

    if (dragState.mode === "move-block") {
      // Movimento orizzontale: traccia lo step puntato (stessa riga).
      if (dragState.rowId !== row.id) {
        return;
      }
      if (step !== dragState.hoverStep) {
        dragState.hoverStep = step;
        applyDragPreviewVisuals();
      }
      return;
    }

    if (dragState.mode === "move-pitch") {
      // Movimento verticale: traccia la riga puntata, qualsiasi step.
      if (row.id !== dragState.targetRowId) {
        dragState.targetRowId = row.id;
        dragState.targetRow = row;
        applyDragPreviewVisuals();
      }
    }
  }

  function handleDocumentMouseMove(event) {
    if (!dragState || dragState.mode !== "pending") {
      return;
    }

    const dx = event.clientX - dragState.mouseStartX;
    const dy = event.clientY - dragState.mouseStartY;

    if (dx * dx + dy * dy < DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) {
      return;
    }

    const horizontalDominant = Math.abs(dx) >= Math.abs(dy);

    if (dragState.startedOnOccupied) {
      dragState.mode = horizontalDominant ? "move-block" : "move-pitch";
    } else {
      // Cella vuota: solo l'orizzontale e' specificato, ma anche un drag verticale
      // su vuoto cade su create (row-locked) — se l'utente tornera' orizzontale fa
      // funzionare il fill normalmente. Sotto soglia non era ancora successo nulla.
      dragState.mode = "create";
    }

    applyDragPreviewVisuals();
  }

  function applyDragPreviewVisuals() {
    cleanupDragPreviewVisuals();

    if (!dragState || dragState.mode === "pending") {
      return;
    }

    if (dragState.mode === "create") {
      const minStep = Math.min(dragState.startStep, dragState.currentStep);
      const maxStep = Math.max(dragState.startStep, dragState.currentStep);
      for (let s = minStep; s <= maxStep; s += 1) {
        addPreviewClassByKey(`${dragState.channelId}:${dragState.rowId}:${s}`, "drag-preview");
      }
      return;
    }

    if (dragState.mode === "move-block") {
      const { blockSpan, startStep, hoverStep, channelId, rowId } = dragState;
      const offset = hoverStep - startStep;

      // Sorgente: cella ghost (semitrasparente).
      for (let s = blockSpan.startStep; s <= blockSpan.endStep; s += 1) {
        addPreviewClassByKey(`${channelId}:${rowId}:${s}`, "drag-source");
      }
      // Target: highlight della destinazione.
      for (let s = blockSpan.startStep + offset; s <= blockSpan.endStep + offset; s += 1) {
        addPreviewClassByKey(`${channelId}:${rowId}:${s}`, "drag-preview");
      }
      return;
    }

    if (dragState.mode === "move-pitch") {
      const { blockSpan, channelId, rowId, targetRowId } = dragState;

      for (let s = blockSpan.startStep; s <= blockSpan.endStep; s += 1) {
        addPreviewClassByKey(`${channelId}:${rowId}:${s}`, "drag-source");
      }
      if (targetRowId !== rowId) {
        for (let s = blockSpan.startStep; s <= blockSpan.endStep; s += 1) {
          addPreviewClassByKey(`${channelId}:${targetRowId}:${s}`, "drag-preview");
        }
      }
    }
  }

  function addPreviewClassByKey(key, className) {
    const cell = document.querySelector(`[data-cell-key="${CSS.escape(key)}"]`);
    if (cell) {
      cell.classList.add(className);
      dragPreviewCells.add(cell);
    }
  }

  function cleanupDragPreviewVisuals() {
    for (const cell of dragPreviewCells) {
      cell.classList.remove("drag-preview", "drag-source");
    }
    dragPreviewCells.clear();
  }

  function findRunSpan(channelId, rowId, step) {
    const data = channelData(channelId);
    if (!data) {
      return null;
    }

    const cur = data.notes.get(`${rowId}:${step}`);
    if (!cur) {
      return null;
    }

    // Vado indietro finche' la cella corrente e' una continuazione e c'e' un vicino.
    let runStart = step;
    while (runStart > 0) {
      const e = data.notes.get(`${rowId}:${runStart}`);
      if (!e || e.isContinuation !== true) break;
      const prev = data.notes.get(`${rowId}:${runStart - 1}`);
      if (!prev) break;
      runStart -= 1;
    }

    // Avanti finche' il vicino destro e' continuazione.
    const stepCount = currentStepCount();
    let runEnd = runStart;
    while (runEnd + 1 < stepCount) {
      const next = data.notes.get(`${rowId}:${runEnd + 1}`);
      if (!next || next.isContinuation !== true) break;
      runEnd += 1;
    }

    return { startStep: runStart, endStep: runEnd };
  }

  function finalizeDragCreate() {
    if (!dragState || dragState.mode !== "create") {
      return;
    }

    const { channel, row, channelId, startStep, currentStep } = dragState;
    const data = channelData(channelId);
    const minStep = Math.min(startStep, currentStep);
    const maxStep = Math.max(startStep, currentStep);

    cleanupDragPreviewVisuals();
    dragState = null;

    let firstInsertedEntry = null;
    let lastInsertedStep = -2;

    for (let s = minStep; s <= maxStep; s += 1) {
      if (data.notes.has(`${row.id}:${s}`)) {
        continue;
      }

      const entry = createEntry(channel, row, s, lastInsertedStep === s - 1);
      setEntry(data, entry);
      lastInsertedStep = s;
      firstInsertedEntry ||= entry;
    }

    renderLane(channelId);

    if (firstInsertedEntry) {
      commitChange();
      previewChannelEntry(channel, firstInsertedEntry);
    }
  }

  function finalizeMoveBlock() {
    const { channelId, rowId, blockSpan, startStep, hoverStep } = dragState;
    const data = channelData(channelId);
    const offset = hoverStep - startStep;

    cleanupDragPreviewVisuals();
    dragState = null;

    const newStart = blockSpan.startStep + offset;
    const newEnd = blockSpan.endStep + offset;
    if (offset === 0 || newStart < 0 || newEnd >= currentStepCount()) {
      return;
    }

    // Prima tolgo tutta la nota, poi la riscrivo: le celle di arrivo possono
    // sovrapporsi a quelle di partenza.
    const captured = [];
    for (let s = blockSpan.startStep; s <= blockSpan.endStep; s += 1) {
      captured.push(data.notes.get(`${rowId}:${s}`));
      data.notes.delete(`${rowId}:${s}`);
    }
    for (const entry of captured) {
      setEntry(data, { ...entry, step: entry.step + offset });
    }

    renderLane(channelId);
    commitChange();
  }

  function finalizeMovePitch() {
    const { channel, channelId, rowId, blockSpan, targetRowId, targetRow } = dragState;
    const data = channelData(channelId);

    cleanupDragPreviewVisuals();
    dragState = null;

    if (targetRowId === rowId) {
      return;
    }

    let firstEntry = null;
    for (let s = blockSpan.startStep; s <= blockSpan.endStep; s += 1) {
      const previous = data.notes.get(`${rowId}:${s}`);
      // Riga diversa = frequenza e registro diversi: l'entry va ricreata.
      const entry = createEntry(channel, targetRow, s, previous?.isContinuation === true);
      setEntry(data, entry);
      firstEntry ||= entry;
    }

    renderLane(channelId);
    commitChange();
    previewChannelEntry(channel, firstEntry);
  }

  function voiceSpec(channel, entry) {
    return {
      waveform: channel.waveform,
      hz: entry.hz,
      noise: channel.waveform === "noise" ? noiseSpec(channel, entry) : null,
    };
  }

  function previewChannelEntry(channel, entry) {
    if (!isChannelAudible(channel.id)) {
      return;
    }

    audio
      .ensureContext()
      .then((context) => {
        audio.playVoice(null, voiceSpec(channel, entry), context.currentTime, PREVIEW_DURATION_SECONDS);
      })
      .catch((error) => console.warn("[ChipRoll] Preview skipped", error));
  }

  // === Transport ============================================================
  // Il sequencer decide cosa suona e quando; qui ci sono orologio, voci e vista.

  const SCHEDULER_INTERVAL_MS = 25;
  const LOOKAHEAD_SECONDS = 0.15;
  // In background il browser concede circa un tick al secondo.
  const HIDDEN_LOOKAHEAD_SECONDS = 1.5;
  let schedulerTimerId = null;
  let visualQueue = [];

  const sequencer = createSequencer({
    now: () => audio.currentTime(),
    lookahead: () => (document.hidden ? HIDDEN_LOOKAHEAD_SECONDS : LOOKAHEAD_SECONDS),
    stepSeconds: getStepDurationSeconds,
    getPlaylist: () => (appState.transportMode === "song"
      ? appState.song.map((patternId, songIndex) => ({ patternId, songIndex }))
      : [{ patternId: appState.currentPatternId, songIndex: null }]),
    getPattern: (patternId) => appState.patterns[patternId],
    isLooping: () => appState.loop,
    onStep: scheduleStep,
    onEnd: finishPlayback,
  });

  async function startPlayback() {
    if (appState.transportMode === "song" && appState.song.length === 0) {
      console.warn("[ChipRoll] Song mode: song is empty, nothing to play");
      return;
    }

    stopPlayback();
    transportToken += 1;
    const token = transportToken;

    const context = await audio.ensureContext();
    if (token !== transportToken) {
      return;
    }

    isPlaying = true;
    updateTransportState();
    updateChannelGains();

    let startTime = context.currentTime + 0.03;

    if (appState.countdown) {
      // 4 beat di count-in. Il transport e' gia' attivo, quindi Stop li cancella.
      const beatDurationSeconds = 60 / appState.bpm;
      for (let i = 0; i < 4; i += 1) {
        audio.playClick(startTime + i * beatDurationSeconds, i === 0);
      }
      startTime += 4 * beatDurationSeconds;
    }

    schedulerTimerId = window.setInterval(() => {
      sequencer.tick();
      flushVisualQueue();
    }, SCHEDULER_INTERVAL_MS);
    sequencer.start(startTime);
  }

  function scheduleStep({ pattern, patternId, songIndex, step, time }) {
    for (const channel of channelsForPattern(appState.activeChip, pattern)) {
      const entry = getEntryAt(pattern, channel.id, step);
      // Una nota tenuta e' una voce sola: parte all'attacco e copre tutto il run.
      // Non attraversa il bordo del pattern (note-off implicito).
      if (!entry || isTied(pattern, channel.id, step)) {
        continue;
      }
      const duration = runLengthAt(pattern, channel.id, step) * getStepDurationSeconds();
      audio.playVoice(channel.id, voiceSpec(channel, entry), time, duration);
    }

    visualQueue.push({ time, patternId, songIndex, step });
    window.requestAnimationFrame(flushVisualQueue);
  }

  // Porta la vista allo step che si sente adesso.
  function flushVisualQueue() {
    const now = audio.currentTime();
    while (isPlaying && visualQueue.length > 0 && visualQueue[0].time <= now) {
      showStep(visualQueue.shift());
    }
    if (isPlaying && visualQueue.length > 0) {
      window.requestAnimationFrame(flushVisualQueue);
    }
  }

  function showStep({ patternId, songIndex, step }) {
    if (songIndex !== null && songIndex !== activeSongIndex) {
      activeSongIndex = songIndex;
      if (appState.currentPatternId !== patternId) {
        // Auto-follow in Song mode: la griglia segue il pattern che suona. Un
        // drag a meta' riguardava il pattern precedente, quindi si annulla.
        cleanupDragPreviewVisuals();
        dragState = null;
        appState.currentPatternId = patternId;
        activeStep = null;
        render();
      } else {
        renderSongLane();
      }
    }
    setActiveStep(patternId === appState.currentPatternId ? step : null);
    tickMidiRecContinuation(patternId, step);
  }

  function stopPlayback() {
    transportToken += 1;
    if (!isPlaying) {
      return;
    }
    audio.stopAllVoices();
    finishPlayback();
  }

  function finishPlayback() {
    sequencer.stop();
    window.clearInterval(schedulerTimerId);
    schedulerTimerId = null;
    visualQueue = [];
    isPlaying = false;
    setActiveStep(null);
    if (activeSongIndex !== null) {
      activeSongIndex = null;
      renderSongLane();
    }
    // Transport fermo: i punch-in hold non hanno piu' uno step su cui propagarsi.
    // Il monitor MIDI live invece e' indipendente dal trasporto.
    midi.activeRecHolds.clear();
    updateTransportState();
  }

  function updateChannelGains() {
    for (const channelId of getChannelIds()) {
      audio.setChannelAudible(channelId, isChannelAudible(channelId));
    }
  }

  function handleChipChange(nextChip) {
    if (nextChip === appState.activeChip) {
      return;
    }

    if (
      isSessionDirty() &&
      !window.confirm("Switching chip clears every pattern in this session. Proceed?")
    ) {
      chipSelect.value = appState.activeChip;
      return;
    }

    startNewSession(nextChip);

    if (importSession.parsedSong) {
      // I canali validi cambiano col chip: gli override pre-esistenti diventano invalidi.
      importSession.overrides.clear();
      runAndRenderPipeline();
    }
  }

  function handleNewSession() {
    if (isSessionDirty() && !window.confirm("Start a new session? All patterns will be cleared.")) {
      return;
    }
    startNewSession(appState.activeChip);
  }

  function startNewSession(chip) {
    stopPlayback();
    resetMidiRoles();
    resetChannelsForChip(chip);
    syncControls();
    render();
    commitChange();
  }

  // I ruoli MIDI puntano a canali che possono non esistere piu' (chip, load, import).
  function resetMidiRoles() {
    midi.playChannelId = null;
    midi.recChannelId = null;
    releaseAllMidiHolds();
  }

  function resetChannelsForChip(chip) {
    // Reset completo: la struttura dei canali dipende dal chip, quindi restano
    // solo un pattern vuoto P1 e un mixer pulito.
    patternIdCounter = 0;
    const firstPatternId = nextPatternId();
    Object.assign(appState, {
      activeChip: chip,
      channelGlobals: Object.fromEntries(
        channelIdsForChip(chip).map((id) => [id, { muted: false, solo: false, collapsed: false }]),
      ),
      patterns: { [firstPatternId]: createEmptyPattern(firstPatternId, chip, 16) },
      patternOrder: [firstPatternId],
      song: [firstPatternId],
      currentPatternId: firstPatternId,
      transportMode: "pattern",
    });
  }

  function getCurrentChannels() {
    return channelsForPattern(appState.activeChip, currentPattern());
  }

  function changeTimbre(channelId, audc) {
    // Il timbro e' per-pattern (decisione Y del design): tocca solo il pattern in
    // edit. Le note del canale si cancellano perche' le righe disponibili
    // cambiano col timbro; Undo le riporta.
    const data = channelData(channelId);

    if (!data || !isValidAudc(appState.activeChip, audc)) {
      return;
    }

    data.audc = audc;
    data.notes.clear();
    renderLane(channelId);
    commitChange();
  }

  function toggleMute(channelId) {
    const mixer = channelMixer(channelId);
    if (!mixer) {
      return;
    }

    mixer.muted = !mixer.muted;
    updateChannelGains();
    renderLane(channelId);
  }

  function toggleSolo(channelId) {
    const mixer = channelMixer(channelId);
    if (!mixer) {
      return;
    }

    mixer.solo = !mixer.solo;
    updateChannelGains();
    renderLane(channelId);
  }

  function toggleCollapsed(channelId) {
    const mixer = channelMixer(channelId);
    if (!mixer) {
      return;
    }

    mixer.collapsed = !mixer.collapsed;
    renderLane(channelId);
  }

  const TIA_SHIFT_WARN_KEY = "chiproll.tia.shift.warned";
  const TIA_OCT_MAX_CENTS = 600;

  function maybeWarnTiaShift() {
    try {
      if (window.localStorage && window.localStorage.getItem(TIA_SHIFT_WARN_KEY)) {
        return;
      }
    } catch (err) {
      // localStorage non disponibile: mostra l'alert comunque, non e' un blocker.
    }

    window.alert(
      "TIA: pitch rows are not equally spaced in semitones.\n\n" +
        "• Tr↑/Tr↓ shift by 1 row (next available pitch).\n" +
        "• Oct↑/Oct↓ look for the row closest to ±1 real octave; notes without a reasonable destination are discarded.\n\n" +
        "(Shown only the first time.)",
    );

    try {
      if (window.localStorage) {
        window.localStorage.setItem(TIA_SHIFT_WARN_KEY, "1");
      }
    } catch (err) {
      // ignore
    }
  }

  function shiftChannelNotes(channelId, mode, direction) {
    const channel = getCurrentChannels().find((c) => c.id === channelId);
    if (!channel || channel.kind === "noise") {
      return;
    }

    const data = channelData(channelId);
    if (!data || data.notes.size === 0) {
      return;
    }

    if (channel.profile === "TIA") {
      maybeWarnTiaShift();
    }

    const rows = channel.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
      return;
    }

    const plan = [];
    let dropped = 0;

    for (const [key, entry] of data.notes) {
      const oldRowIdx = rows.findIndex((r) => r.id === entry.rowId);
      if (oldRowIdx < 0) {
        plan.push({ drop: true });
        dropped += 1;
        continue;
      }

      const oldRow = rows[oldRowIdx];
      let newRow = null;

      if (channel.profile === "TIA") {
        if (mode === "semitone") {
          // rows sorted by hz desc → up in pitch = decrement index.
          const newIdx = oldRowIdx - direction;
          if (newIdx >= 0 && newIdx < rows.length) {
            newRow = rows[newIdx];
          }
        } else {
          // octave: target hz, find closest row within 600 cents.
          const targetHz = oldRow.outputHz * (direction > 0 ? 2 : 0.5);
          let bestIdx = -1;
          let bestCents = Infinity;
          for (let i = 0; i < rows.length; i += 1) {
            const candidateHz = rows[i].outputHz;
            const cents = Math.abs(1200 * Math.log2(candidateHz / targetHz));
            if (cents < bestCents) {
              bestCents = cents;
              bestIdx = i;
            }
          }
          if (bestIdx >= 0 && bestCents <= TIA_OCT_MAX_CENTS) {
            newRow = rows[bestIdx];
          }
        }
      } else {
        // Chromatic (NES Pulse/Triangle, POKEY): shift midi.
        const deltaSemitones = mode === "octave" ? direction * 12 : direction;
        const targetMidi = oldRow.midi + deltaSemitones;
        newRow = rows.find((r) => r.midi === targetMidi) || null;
      }

      if (!newRow) {
        plan.push({ drop: true });
        dropped += 1;
        continue;
      }

      plan.push({
        oldKey: key,
        newKey: `${newRow.id}:${entry.step}`,
        newRow,
        entry,
      });
    }

    if (dropped > 0) {
      const message = `${dropped} note${dropped === 1 ? "" : "s"} would fall outside the grid and will be discarded. Proceed?`;
      if (!window.confirm(message)) {
        return;
      }
    }

    // Rebuild notes map. Monofonia per canale garantisce nessuna collisione tra
    // note shiftate (shift uniforme su tutte le note). Le entry vengono rigenerate
    // via createEntry così hz/registro/nearest/audc tornano coerenti con la
    // nuova riga, ma isContinuation viene preservato.
    data.notes.clear();
    for (const item of plan) {
      if (item.drop) {
        continue;
      }
      const rebuilt = createEntry(channel, item.newRow, item.entry.step, item.entry.isContinuation);
      data.notes.set(item.newKey, rebuilt);
    }

    renderLane(channelId);
    commitChange();
  }

  function isChannelAudible(channelId) {
    const mixer = channelMixer(channelId);
    const anySolo = Object.values(appState.channelGlobals).some((item) => item.solo);
    return !mixer.muted && (!anySolo || mixer.solo);
  }

  // === MIDI input subsystem =================================================
  // Web MIDI API: l'utente collega un controller, ne sceglie uno (se molteplici),
  // e attiva per canale "Play" (monitor live) e/o "Rec" (punch-in durante
  // transport Play). Strict mutual exclusivity: solo UN canale alla volta puo'
  // avere ruoli MIDI attivi. Cliccare un ruolo su un canale diverso azzera lo
  // stato del canale precedente.

  async function initMidi() {
    if (!midi.supported) {
      console.info("[MIDI] Web MIDI API non supportata da questo browser.");
      renderMidiDeviceSelect();
      return;
    }

    try {
      midi.access = await navigator.requestMIDIAccess();
      midi.access.addEventListener("statechange", refreshMidiInputs);
      refreshMidiInputs();
    } catch (err) {
      console.warn("[MIDI] requestMIDIAccess fallita o negata:", err);
      renderMidiDeviceSelect();
    }
  }

  function refreshMidiInputs() {
    if (!midi.access) {
      renderMidiDeviceSelect();
      return;
    }

    midi.inputs = [];
    for (const input of midi.access.inputs.values()) {
      midi.inputs.push({ id: input.id, name: input.name || "(unnamed)" });
    }

    // Se il device attualmente selezionato e' sparito, smolla.
    if (midi.selectedInputId && !midi.inputs.some((i) => i.id === midi.selectedInputId)) {
      selectMidiInput(null, { persist: false });
    }

    // Se nessuno e' selezionato, prova a ripristinare la preferenza locale o,
    // in alternativa, auto-selezione se c'e' un solo input disponibile.
    if (!midi.selectedInputId) {
      let preferred = null;
      try {
        preferred = window.localStorage ? window.localStorage.getItem(MIDI_DEVICE_KEY) : null;
      } catch (err) {
        // localStorage non disponibile (storage disabilitato/incognito): ignora.
      }

      if (preferred && midi.inputs.some((i) => i.id === preferred)) {
        selectMidiInput(preferred, { persist: false });
      } else if (midi.inputs.length === 1) {
        selectMidiInput(midi.inputs[0].id, { persist: false });
      }
    }

    renderMidiDeviceSelect();
    // Plug/unplug puo' cambiare l'enabled-state dei pulsanti MIDI per-canale:
    // re-render del piano roll per riflettere disabled/enabled.
    render();
  }

  function selectMidiInput(inputId, { persist = true } = {}) {
    // Stacca il listener dal device precedente prima di cambiare.
    if (midi.selectedInput) {
      try {
        midi.selectedInput.onmidimessage = null;
      } catch (err) {
        // ignore
      }
    }

    midi.selectedInputId = inputId || null;
    midi.selectedInput = null;

    // Cambio device = qualunque nota MIDI attualmente trattenuta viene rilasciata
    // per evitare voci appese o continuation infinita.
    releaseAllMidiHolds();

    if (inputId && midi.access) {
      const input = midi.access.inputs.get(inputId);
      if (input) {
        midi.selectedInput = input;
        input.onmidimessage = onMidiMessage;
        if (persist) {
          try {
            if (window.localStorage) {
              window.localStorage.setItem(MIDI_DEVICE_KEY, inputId);
            }
          } catch (err) {
            // ignore
          }
        }
      }
    } else if (persist) {
      try {
        if (window.localStorage) {
          window.localStorage.removeItem(MIDI_DEVICE_KEY);
        }
      } catch (err) {
        // ignore
      }
    }
  }

  function renderMidiDeviceSelect() {
    if (!midiDeviceWrap || !midiDeviceSelect) {
      return;
    }

    if (!midi.supported) {
      midiDeviceWrap.hidden = true;
      return;
    }

    if (midi.inputs.length === 0) {
      midiDeviceWrap.hidden = true;
      midiDeviceSelect.innerHTML = "";
      return;
    }

    midiDeviceWrap.hidden = false;
    midiDeviceSelect.innerHTML = "";

    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "(none)";
    midiDeviceSelect.appendChild(placeholder);

    for (const input of midi.inputs) {
      const option = document.createElement("option");
      option.value = input.id;
      option.textContent = input.name;
      midiDeviceSelect.appendChild(option);
    }

    midiDeviceSelect.value = midi.selectedInputId || "";
  }

  if (midiDeviceSelect) {
    midiDeviceSelect.addEventListener("change", (event) => {
      selectMidiInput(event.target.value || null);
      render();
    });
  }

  function onMidiMessage(event) {
    const data = event.data;
    if (!data || data.length < 2) {
      return;
    }

    const status = data[0];
    const command = status & 0xf0;
    const note = data[1] & 0x7f;
    const velocity = data.length > 2 ? data[2] & 0x7f : 0;

    if (command === 0x90 && velocity > 0) {
      handleMidiNoteOn(note);
    } else if (command === 0x80 || (command === 0x90 && velocity === 0)) {
      handleMidiNoteOff(note);
    }
    // CC, pitch bend, aftertouch, system messages: ignorati (fuori scope chip music).
  }

  function findRowForMidi(channel, midiNote) {
    const rows = channel.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
      return null;
    }

    if (channel.profile === "TIA") {
      const targetHz = midiToHz(midiNote);
      let best = rows[0];
      let bestCents = Infinity;
      for (const r of rows) {
        const cents = Math.abs(1200 * Math.log2(r.outputHz / targetHz));
        if (cents < bestCents) {
          bestCents = cents;
          best = r;
        }
      }
      return best;
    }

    // Chromatic (NES Pulse/Triangle, POKEY): match midi esatto se in range,
    // altrimenti clamp alla riga col midi piu' vicino.
    const exact = rows.find((r) => r.midi === midiNote);
    if (exact) {
      return exact;
    }

    let best = rows[0];
    let bestDist = Math.abs(rows[0].midi - midiNote);
    for (let i = 1; i < rows.length; i += 1) {
      const d = Math.abs(rows[i].midi - midiNote);
      if (d < bestDist) {
        bestDist = d;
        best = rows[i];
      }
    }
    return best;
  }

  function handleMidiNoteOn(midiNote) {
    // PLAY: monitor live audio attraverso il canale Play (anche a trasporto fermo).
    if (midi.playChannelId) {
      const channel = getCurrentChannels().find((c) => c.id === midi.playChannelId);
      if (channel && channel.kind !== "noise") {
        const row = findRowForMidi(channel, midiNote);
        if (row && isChannelAudible(channel.id)) {
          startMidiPlayVoice(channel, row, midiNote);
        }
      }
    }

    // REC: punch-in solo durante transport Play.
    if (midi.recChannelId && isPlaying && activeStep !== null) {
      const channel = getCurrentChannels().find((c) => c.id === midi.recChannelId);
      if (channel && channel.kind !== "noise") {
        const row = findRowForMidi(channel, midiNote);
        if (row) {
          writeMidiRecCell(channel, row, activeStep, false);
          commitChange();
          midi.activeRecHolds.set(midiNote, {
            channelId: channel.id,
            rowId: row.id,
            startPatternId: appState.currentPatternId,
            lastStep: activeStep,
          });
        }
      }
    }
  }

  function handleMidiNoteOff(midiNote) {
    const voice = midi.activePlayVoices.get(midiNote);
    if (voice) {
      // Distinguo marker (race-guard) da voice reale: il marker non ha .source.
      if (voice.source) {
        audio.stopSustainedVoice(voice);
      } else {
        voice.canceled = true;
      }
      midi.activePlayVoices.delete(midiNote);
    }

    midi.activeRecHolds.delete(midiNote);
  }

  function releaseAllMidiHolds() {
    for (const voice of midi.activePlayVoices.values()) {
      try {
        if (voice.source) {
          audio.stopSustainedVoice(voice);
        } else {
          voice.canceled = true;
        }
      } catch (err) {
        // ignore
      }
    }
    midi.activePlayVoices.clear();
    midi.activeRecHolds.clear();
  }

  async function startMidiPlayVoice(channel, row, midiNote) {
    // Race-guard: ensureContext() puo' awaitare un resume. Riserva uno slot
    // marker prima di awaitare; se durante l'await arriva il note-off, il marker
    // viene rimosso dalla map e qui rilevo la cancellazione.
    const marker = { canceled: false };
    // Due note-on senza note-off in mezzo: la prima voce resterebbe accesa.
    const previous = midi.activePlayVoices.get(midiNote);
    if (previous?.source) {
      audio.stopSustainedVoice(previous);
    }
    midi.activePlayVoices.set(midiNote, marker);

    try {
      await audio.ensureContext();
    } catch (err) {
      if (midi.activePlayVoices.get(midiNote) === marker) {
        midi.activePlayVoices.delete(midiNote);
      }
      return;
    }

    if (midi.activePlayVoices.get(midiNote) !== marker || marker.canceled) {
      // note-off arrivato durante l'await (o un nuovo note-on ha rimpiazzato il marker)
      return;
    }

    const entry = createEntry(channel, row, 0);
    midi.activePlayVoices.set(midiNote, audio.startSustainedVoice(voiceSpec(channel, entry)));
  }

  function writeMidiRecCell(channel, row, step, isContinuation) {
    setEntry(channelData(channel.id), createEntry(channel, row, step, isContinuation));
    renderLane(channel.id);
  }

  function tickMidiRecContinuation(patternId, step) {
    if (midi.activeRecHolds.size === 0 || !midi.recChannelId) {
      return;
    }

    // Continuation viene scritta solo sul pattern attualmente in edit. Se
    // l'auto-follow Song mode ha appena cambiato pattern, lo skip qui evita di
    // scrivere su pattern non target.
    if (patternId !== appState.currentPatternId) {
      return;
    }

    const channel = getCurrentChannels().find((c) => c.id === midi.recChannelId);
    if (!channel) {
      return;
    }
    const rows = channel.rows;
    if (!Array.isArray(rows)) {
      return;
    }

    for (const hold of midi.activeRecHolds.values()) {
      if (hold.channelId !== midi.recChannelId) {
        // L'utente ha cambiato canale Rec mentre teneva premuto: il vecchio
        // hold sopravvive nella map ma non viene piu' propagato.
        continue;
      }
      if (hold.startPatternId !== patternId) {
        // Song mode ha cambiato pattern: la continuation di un hold iniziato
        // su un pattern precedente non si propaga oltre il pattern di partenza.
        continue;
      }
      if (step <= hold.lastStep) {
        // Loop ha riavvolto al ai primi step (wrap), oppure due tick sullo stesso
        // step: in entrambi i casi non estendere oltre.
        continue;
      }

      const row = rows.find((r) => r.id === hold.rowId);
      if (!row) {
        continue;
      }

      writeMidiRecCell(channel, row, step, true);
      commitChange({ coalesce: true });
      hold.lastStep = step;
    }
  }

  function setMidiPlay(channelId) {
    if (!midi.selectedInputId) {
      return;
    }

    if (midi.playChannelId === channelId) {
      midi.playChannelId = null;
      releaseAllMidiHolds();
    } else {
      // Strict mutual exclusivity: un solo canale puo' avere ruoli MIDI.
      if (midi.recChannelId && midi.recChannelId !== channelId) {
        midi.recChannelId = null;
      }
      midi.playChannelId = channelId;
      releaseAllMidiHolds();
    }
    render();
  }

  function setMidiRec(channelId) {
    if (!midi.selectedInputId) {
      return;
    }

    if (midi.recChannelId === channelId) {
      midi.recChannelId = null;
      midi.activeRecHolds.clear();
    } else {
      if (midi.playChannelId && midi.playChannelId !== channelId) {
        midi.playChannelId = null;
        releaseAllMidiHolds();
      }
      midi.recChannelId = channelId;
      midi.activeRecHolds.clear();
    }
    render();
  }

  // === fine MIDI subsystem ==================================================

  function clearAllNotes() {
    const confirmed = window.confirm(`Clear all notes in ${appState.currentPatternId}?`);

    if (!confirmed) {
      return;
    }

    // Clear delle note nel pattern in edit (non tocca gli altri pattern).
    const pattern = currentPattern();
    for (const channelId of Object.keys(pattern.channels)) {
      pattern.channels[channelId].notes.clear();
    }

    render();
    commitChange();
  }

  function isSessionDirty() {
    for (const pattern of Object.values(appState.patterns)) {
      for (const channelData of Object.values(pattern.channels)) {
        if (channelData.notes.size > 0) {
          return true;
        }
      }
    }
    return false;
  }

  function handleSaveSession() {
    const session = { ...serializeSession(appState), savedAt: new Date().toISOString() };
    const blob = new Blob([JSON.stringify(session, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = buildSessionFilename();
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    hasUnsavedChanges = false;
  }

  function buildSessionFilename() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `chiproll-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
  }

  async function handleLoadFileSelected(event) {
    const file = event.target.files && event.target.files[0];
    // Reset value subito: senza questo, riselezionare lo stesso file non ritriggera change.
    event.target.value = "";
    if (file) {
      await loadSessionFile(file);
    }
  }

  async function loadSessionFile(file) {
    // Il file si legge e si controlla per intero PRIMA di toccare la sessione aperta.
    let parsed;
    try {
      parsed = parseSession(JSON.parse(await file.text()));
    } catch (error) {
      console.error("[ChipRoll] Load failed", error);
      const reason = error instanceof SyntaxError ? "invalid JSON file" : error.message;
      window.alert(`Load failed: ${reason}. Your current session is unchanged.`);
      return;
    }

    if (isSessionDirty() && !window.confirm("Discard current session and load file?")) {
      return;
    }

    applySessionState(parsed.state);
    commitChange();
    hasUnsavedChanges = false;

    const { transposed, dropped, retimbred } = parsed.notices;
    const notes = [];
    if (transposed > 0) {
      notes.push(`${transposed} POKEY cells were outside the range the chip can play and moved by octaves.`);
    }
    if (retimbred > 0) {
      notes.push(`${retimbred} TIA channels had notes hidden by a wrong timbre: the timbre was corrected.`);
    }
    if (dropped > 0) {
      notes.push(`${dropped} cells had an unknown pitch and were skipped.`);
    }
    if (notes.length > 0) {
      window.alert(`Session loaded.\n\n${notes.join("\n")}`);
    }
  }

  function applySessionState(state) {
    stopPlayback();
    resetMidiRoles();
    Object.assign(appState, state);
    // Il contatore riparte dal P piu' alto, per non riusare id esistenti.
    patternIdCounter = Math.max(...Object.keys(state.patterns).map((id) => Number(id.slice(1))));
    editingPatternLabelId = null;
    updateChannelGains();
    syncControls();
    render();
  }

  function syncControls() {
    chipSelect.value = appState.activeChip;
    bpmInput.value = String(appState.bpm);
    updateLoopButtonVisual();
    updateCountdownButtonVisual();
    updateTransportModeVisual();
    updateTransportState();
  }

  // === Undo / redo e autosave ===============================================

  function historyContent() {
    // Solo il contenuto musicale: mixer, loop e pattern in vista non sono modifiche.
    const { chip, bpm, patterns, patternOrder, song, version } =
      serializeSession(appState, { compact: true });
    return JSON.stringify({ version, chip, bpm, patterns, patternOrder, song });
  }

  // Da chiamare dopo ogni modifica alla sessione.
  function commitChange(options) {
    if (!history.record(historyContent(), appState.currentPatternId, options)) {
      return;
    }
    hasUnsavedChanges = true;
    updateHistoryButtons();
    window.clearTimeout(autosaveTimerId);
    autosaveTimerId = window.setTimeout(saveAutosave, 500);
  }

  function applyHistory(snapshot) {
    if (!snapshot) {
      return;
    }
    const content = JSON.parse(snapshot.json);
    const { state } = parseSession({
      ...content,
      loop: appState.loop,
      countdown: appState.countdown,
      transportMode: appState.transportMode,
      channelGlobals: content.chip === appState.activeChip ? appState.channelGlobals : {},
      currentPatternId: content.patterns[snapshot.view] ? snapshot.view : appState.currentPatternId,
    });
    applySessionState(state);
    hasUnsavedChanges = true;
    updateHistoryButtons();
    saveAutosave();
  }

  function updateHistoryButtons() {
    undoButton.disabled = !history.canUndo();
    redoButton.disabled = !history.canRedo();
  }

  function saveAutosave() {
    window.clearTimeout(autosaveTimerId);
    try {
      window.localStorage.setItem(
        AUTOSAVE_KEY,
        JSON.stringify(serializeSession(appState, { compact: true })),
      );
      autosaveWorks = true;
    } catch (error) {
      // Storage disabilitato o pieno: beforeunload chiedera' conferma.
      autosaveWorks = false;
      console.warn("[ChipRoll] Autosave not available", error);
    }
  }

  function restoreAutosave() {
    try {
      const raw = window.localStorage.getItem(AUTOSAVE_KEY);
      if (!raw) {
        return false;
      }
      const { state } = parseSession(JSON.parse(raw));
      Object.assign(appState, state);
      patternIdCounter = Math.max(...Object.keys(state.patterns).map((id) => Number(id.slice(1))));
      return true;
    } catch (error) {
      console.warn("[ChipRoll] Autosave ignored", error);
      return false;
    }
  }

  async function runExport(button, name, build) {
    const { text, warnings } = build(appState);

    if (text !== null) {
      const copied = await copyText(text);
      button.textContent = copied ? "Copied!" : "Copy failed";
      window.setTimeout(() => {
        button.textContent = name;
      }, 1500);
    }

    if (warnings.length > 0) {
      window.alert(`${name}\n\n${warnings.join("\n\n")}`);
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      return legacyCopyText(text);
    }
  }

  function legacyCopyText(text) {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "absolute";
    textarea.style.left = "-9999px";
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    document.body.removeChild(textarea);
    return copied;
  }

  function runImportPipeline(parsedSong, chip, voiceStrategy = "highest") {
    if (!parsedSong || !Array.isArray(parsedSong.tracks)) {
      throw new Error("runImportPipeline requires a valid ParsedSong");
    }

    if (!VOICE_STRATEGIES.includes(voiceStrategy)) {
      throw new Error(`Unsupported voice strategy: ${voiceStrategy}`);
    }

    // Auto-stretch del BPM: se il MIDI usa una griglia non-16th (es. quintine,
    // groove non standard), calcolo il GCD degli onset e ricalcolo il BPM in modo
    // che la velocita' reale resti identica e ogni nota cada su uno step intero.
    const timing = computeImportTimingAdjustment({
      ppq: parsedSong.ppq,
      bpm: parsedSong.bpm,
      tracks: parsedSong.tracks,
      bpmMin: BPM_MIN,
      bpmMax: BPM_MAX,
    });

    // Tag con indice originale per correlare l'output di assignTracks alle tracce iniziali
    // (UI: dropdown override per traccia). Reduce e quantize spread-ano i campi, quindi
    // __sourceIndex sopravvive lungo la pipeline.
    const tagged = parsedSong.tracks.map((track, idx) => ({ ...track, __sourceIndex: idx }));

    // Le tracce senza note (es. conductor/tempo track tipica del MIDI Format 1) NON
    // devono consumare slot di canale durante l'assignment: le filtriamo qui dopo il
    // tagging cosi' __sourceIndex resta coerente con l'indice originale per la UI.
    const nonEmpty = tagged.filter((track) => Array.isArray(track.notes) && track.notes.length > 0);

    // Reduce in tick domain (preserva la precisione delle sovrapposizioni reali).
    const reduced = nonEmpty.map((track) => reduceTrack(track, voiceStrategy));

    // Quantize con la stepsPerBeat scelta dal timing adjustment (default 4 = 16th).
    // Le code residue sotto mezzo step (accordi rilasciati non insieme) non sono
    // note: arrotondate a uno step intero diventerebbero attacchi mai suonati.
    const minTailTicks = parsedSong.ppq / timing.stepsPerBeat / 2;
    const quantized = reduced
      .map((track) => ({
        ...track,
        notes: track.notes.filter((note) => !note.resumed || note.durationTicks >= minTailTicks),
      }))
      .map((track) => quantizeTrack(track, parsedSong.ppq, timing.stepsPerBeat));

    const assignment = assignTracks(quantized, chip);
    return { ...assignment, timing };
  }

  function openImportPanel() {
    importOverlay.classList.remove("hidden");
    importOverlay.setAttribute("aria-hidden", "false");
  }

  function closeImportPanel() {
    importOverlay.classList.add("hidden");
    importOverlay.setAttribute("aria-hidden", "true");
    resetImportSession();
  }

  function resetImportSession() {
    importSession.parsedSong = null;
    importSession.result = null;
    importSession.overrides.clear();
    importSession.voiceStrategy = "highest";
    importSession.patternLength = DEFAULT_IMPORT_PATTERN_LENGTH;
    voiceStrategySelect.value = "highest";
    importPatternLengthSelect.value = String(DEFAULT_IMPORT_PATTERN_LENGTH);
    importTracksList.innerHTML = "";
    importUnassignedList.innerHTML = "";
    importSummary.textContent = "";
    importStatus.textContent = "";
    importControls.classList.add("hidden");
    importDropZone.classList.remove("hidden");
    importDropZone.classList.remove("dragging");
    importConfirm.disabled = true;
    importFileInput.value = "";
  }

  async function handleImportFileSelected(event) {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    await loadMidiFile(file);
    event.target.value = "";
  }

  function handleDragOver(event) {
    event.preventDefault();
    importDropZone.classList.add("dragging");
  }

  function handleDragLeave() {
    importDropZone.classList.remove("dragging");
  }

  function isFileDrag(event) {
    return Array.from(event.dataTransfer?.types || []).includes("Files");
  }

  async function handleDroppedFile(file) {
    if (!file) {
      return;
    }
    if (/\.json$/i.test(file.name)) {
      await loadSessionFile(file);
      return;
    }
    openImportPanel();
    await loadMidiFile(file);
  }

  async function loadMidiFile(file) {
    importStatus.textContent = `Parsing "${file.name}"...`;

    try {
      const buffer = await readFileAsArrayBuffer(file);
      const parsedSong = await parseMidi(buffer);
      importSession.parsedSong = parsedSong;
      importSession.overrides.clear();
      console.log("[ChipRoll Import] ParsedSong", parsedSong);
      runAndRenderPipeline();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      importStatus.textContent = `Parse error: ${message}`;
      console.error("[ChipRoll Import] MIDI parse error", error);
    }
  }

  function runAndRenderPipeline() {
    if (!importSession.parsedSong) {
      return;
    }

    try {
      importSession.result = runImportPipeline(
        importSession.parsedSong,
        appState.activeChip,
        importSession.voiceStrategy,
      );
      console.log("[ChipRoll Import] pipeline ->", importSession.result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      importStatus.textContent = `Pipeline error: ${message}`;
      console.error("[ChipRoll Import] Pipeline error", error);
      return;
    }

    renderImportPreview();
  }

  function renderImportPreview() {
    const { result, parsedSong } = importSession;

    if (!result || !parsedSong) {
      return;
    }

    importDropZone.classList.add("hidden");
    importControls.classList.remove("hidden");
    importStatus.textContent = "";

    const total = parsedSong.tracks.length;
    const assignedCount = result.assigned.length;
    const unassignedCount = result.unassigned.length;
    const timing = result.timing || { adjusted: false, bpm: parsedSong.bpm };

    let bpmLabel;
    if (timing.adjusted) {
      // Mostriamo entrambi: orig → adjusted. La velocita' reale e' invariata.
      bpmLabel = `BPM: ${Math.round(timing.originalBpm)} → ${Math.round(timing.bpm * 10) / 10} (auto-stretch to fit grid)`;
    } else if (timing.warning) {
      bpmLabel = `BPM: ${Math.round(parsedSong.bpm)} (grid mismatch detected, see console)`;
    } else {
      bpmLabel = `BPM: ${Math.round(parsedSong.bpm)}`;
    }

    importSummary.textContent =
      `${total} track${total === 1 ? "" : "s"} detected (${assignedCount} assigned, ${unassignedCount} unassigned). ` +
      `${bpmLabel}, PPQ: ${parsedSong.ppq}.`;

    if (timing.warning) {
      console.warn("[ChipRoll Import]", timing.warning);
    }

    importTracksList.innerHTML = "";
    if (assignedCount === 0) {
      const empty = document.createElement("p");
      empty.className = "import-empty";
      empty.textContent = "No track can be assigned to this chip.";
      importTracksList.appendChild(empty);
    }
    for (const entry of result.assigned) {
      importTracksList.appendChild(renderImportTrackRow(entry));
    }

    importUnassignedList.innerHTML = "";
    if (unassignedCount > 0) {
      const heading = document.createElement("h3");
      heading.className = "import-unassigned-heading";
      heading.textContent = `Unassigned tracks (${unassignedCount})`;
      importUnassignedList.appendChild(heading);

      const list = document.createElement("ul");
      list.className = "import-unassigned-list";
      for (const item of result.unassigned) {
        const li = document.createElement("li");
        const trackName = item.track.name || "Untitled";
        const family = item.track.isPercussion
          ? "Ch.9 - Drums"
          : `GM ${item.track.gmProgram ?? 0} - ${getGmFamily(item.track.gmProgram, item.track.isPercussion)}`;
        li.innerHTML = `<strong>"${escapeHtml(trackName)}"</strong> <span class="import-unassigned-meta">(${escapeHtml(family)})</span> &mdash; ${escapeHtml(item.reason)}`;
        list.appendChild(li);
      }
      importUnassignedList.appendChild(list);
    }

    importConfirm.disabled = assignedCount === 0;
  }

  function renderImportTrackRow(entry) {
    const trackIdx = entry.track.__sourceIndex;
    const originalTrack = importSession.parsedSong.tracks[trackIdx];
    const override = importSession.overrides.get(trackIdx) || {};
    const currentAudc = override.audc ?? entry.audc;
    const currentChannel = override.channel ?? entry.channel;

    const row = document.createElement("section");
    row.className = "import-track-row";

    const head = document.createElement("div");
    head.className = "import-track-head";

    const name = document.createElement("p");
    name.className = "import-track-name";
    name.textContent = `Track ${trackIdx + 1}: "${originalTrack.name || "Untitled"}"`;

    const noteCount = originalTrack.notes.length;
    const noteWord = `${noteCount} note${noteCount === 1 ? "" : "s"}`;

    const meta = document.createElement("p");
    meta.className = "import-track-meta";
    meta.textContent = originalTrack.isPercussion
      ? `Ch.9 - Drums - ${noteWord}`
      : `GM ${originalTrack.gmProgram ?? 0} - ${getGmFamily(originalTrack.gmProgram, originalTrack.isPercussion)} - ${noteWord}`;

    head.appendChild(name);
    head.appendChild(meta);
    row.appendChild(head);

    const controls = document.createElement("div");
    controls.className = "import-track-controls";
    if (currentAudc !== null) {
      controls.appendChild(buildTimbreDropdown(trackIdx, currentAudc));
    }
    controls.appendChild(buildChannelDropdown(trackIdx, currentChannel));
    row.appendChild(controls);

    return row;
  }

  // Solo TIA e POKEY: su NES il timbro non e' ancora modellato (niente duty).
  function buildTimbreDropdown(trackIdx, currentAudc) {
    const options = timbreOptionsForChip(appState.activeChip);
    return buildLabeledSelect("Timbre", options.map((option) => option.audc), currentAudc, (value) => {
      const existing = importSession.overrides.get(trackIdx) || {};
      importSession.overrides.set(trackIdx, { ...existing, audc: Number(value) });
    }, (audc) => options.find((option) => option.audc === audc)?.label ?? String(audc));
  }

  function buildChannelDropdown(trackIdx, currentValue) {
    const channels = CHANNELS[appState.activeChip];
    const ids = channels.map((channel) => channel.id);
    return buildLabeledSelect("Channel", ids, currentValue, (value) => {
      const existing = importSession.overrides.get(trackIdx) || {};
      importSession.overrides.set(trackIdx, { ...existing, channel: value });
    }, (id) => channels.find((channel) => channel.id === id)?.name ?? id);
  }

  function buildLabeledSelect(labelText, values, currentValue, onChange, formatLabel = (v) => v) {
    const wrap = document.createElement("label");
    wrap.className = "meta-control import-track-control";
    const span = document.createElement("span");
    span.className = "meta-control-label";
    span.textContent = labelText;
    wrap.appendChild(span);

    const select = document.createElement("select");
    select.className = "meta-select";
    let hasCurrent = false;
    for (const value of values) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = formatLabel(value);
      if (value === currentValue) {
        option.selected = true;
        hasCurrent = true;
      }
      select.appendChild(option);
    }
    if (!hasCurrent && currentValue !== undefined && currentValue !== null) {
      // Override esterno non in lista: aggiungilo per non perderlo.
      const option = document.createElement("option");
      option.value = currentValue;
      option.textContent = formatLabel(currentValue);
      option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener("change", (event) => onChange(event.target.value));
    wrap.appendChild(select);
    return wrap;
  }

  function handleVoiceStrategyChange(value) {
    if (!VOICE_STRATEGIES.includes(value)) {
      voiceStrategySelect.value = importSession.voiceStrategy;
      return;
    }

    if (value === importSession.voiceStrategy) {
      return;
    }

    importSession.voiceStrategy = value;
    // Le overrides utente sopravvivono: il numero/posizione delle tracce non cambia,
    // cambia solo come la polifonia viene ridotta dentro ogni traccia.
    runAndRenderPipeline();
  }

  function handleImportPatternLengthChange(value) {
    const parsed = Number.parseInt(value, 10);
    if (!VALID_IMPORT_PATTERN_LENGTHS.has(parsed)) {
      importPatternLengthSelect.value = String(importSession.patternLength);
      return;
    }
    importSession.patternLength = parsed;
  }

  function handleConfirmImport() {
    if (!importSession.result) {
      return;
    }

    if (isSessionDirty()) {
      const ok = window.confirm(
        "Importing will replace all existing patterns and the song. Proceed?",
      );

      if (!ok) {
        return;
      }
    }

    const finalAssignments = importSession.result.assigned.map((entry) => {
      const trackIdx = entry.track.__sourceIndex;
      const override = importSession.overrides.get(trackIdx) || {};
      return {
        sourceIndex: trackIdx,
        track: entry.track,
        channel: override.channel ?? entry.channel,
        audc: override.audc ?? entry.audc,
      };
    });

    // Usa il BPM eventualmente auto-stretchato dal timing adjustment (mantiene
    // velocita' reale invariata anche per MIDI con griglie non-16th).
    const timing = importSession.result.timing || { bpm: importSession.parsedSong.bpm };
    const payload = {
      chip: appState.activeChip,
      bpm: Math.round(timing.bpm),
      ppq: importSession.parsedSong.ppq,
      voiceStrategy: importSession.voiceStrategy,
      patternLength: importSession.patternLength,
      finalAssignments,
      unassigned: importSession.result.unassigned,
    };

    console.log("[ChipRoll Import] confirmed mapping:", payload);
    window.ChipRoll.lastImportMapping = payload;

    applyImportToPianoRoll(payload);

    closeImportPanel();
  }

  function applyImportToPianoRoll(payload) {
    if (!payload || !Array.isArray(payload.finalAssignments)) {
      console.warn("[ChipRoll Import] applyImportToPianoRoll: invalid payload");
      return { warnings: ["Invalid payload."], notesWritten: 0 };
    }

    const chunkSize = VALID_IMPORT_PATTERN_LENGTHS.has(payload.patternLength)
      ? payload.patternLength
      : DEFAULT_IMPORT_PATTERN_LENGTH;
    const chip = payload.chip || appState.activeChip;
    const { patterns, patternOrder, song, warnings, notesWritten } = writeImport({
      chip,
      finalAssignments: payload.finalAssignments,
      patternLength: chunkSize,
    });

    // Import MIDI = replace totale di pattern, song, mixer e ruoli MIDI.
    stopPlayback();
    resetMidiRoles();
    resetChannelsForChip(chip);
    Object.assign(appState, {
      bpm: Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(payload.bpm || 120))),
      patterns,
      patternOrder,
      song,
      currentPatternId: patternOrder[0],
      // Con piu' pattern, Play deve far sentire tutto il brano importato.
      transportMode: patternOrder.length > 1 ? "song" : "pattern",
    });
    patternIdCounter = patternOrder.length;
    syncControls();

    for (const item of payload.unassigned || []) {
      const trackName = item.track?.name || "Untitled";
      warnings.push(`Track "${trackName}" unassigned: ${item.reason}`);
    }

    render();
    commitChange();

    console.log("[ChipRoll Import] Import applied.", {
      chip: appState.activeChip,
      bpm: appState.bpm,
      patternLength: chunkSize,
      patternsCreated: patternOrder.length,
      notesWritten,
      warnings: warnings.length,
    });

    if (warnings.length > 0) {
      console.warn("[ChipRoll Import] Warnings:");
      for (const w of warnings) {
        console.warn(`  - ${w}`);
      }

      const summary = warnings.slice(0, 5).join("\n");
      const more = warnings.length > 5 ? `\n... and ${warnings.length - 5} more (see console).` : "";
      window.alert(`Import finished with ${warnings.length} warning${warnings.length === 1 ? "" : "s"}:\n\n${summary}${more}`);
    }

    return { warnings, notesWritten };
  }

  function escapeHtml(value) {
    const div = document.createElement("div");
    div.textContent = String(value);
    return div.innerHTML;
  }

  function readFileAsArrayBuffer(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) {
          resolve(reader.result);
          return;
        }

        reject(new Error("FileReader did not return an ArrayBuffer"));
      };

      reader.onerror = () => {
        reject(reader.error ?? new Error("Cannot read MIDI file"));
      };

      reader.readAsArrayBuffer(file);
    });
  }

  function updateTransportState() {
    playButton.disabled = isPlaying;
    stopButton.disabled = !isPlaying;
  }

  function updateCountdownButtonVisual() {
    countdownButton.classList.toggle("countdown-active", appState.countdown);
    countdownButton.setAttribute("aria-pressed", String(appState.countdown));
  }

  function updateLoopButtonVisual() {
    loopButton.classList.toggle("loop-active", appState.loop);
    loopButton.setAttribute("aria-pressed", String(appState.loop));
  }

  function updateTransportModeVisual() {
    const isSong = appState.transportMode === "song";
    modePatternButton.classList.toggle("active", !isSong);
    modePatternButton.setAttribute("aria-pressed", String(!isSong));
    modeSongButton.classList.toggle("active", isSong);
    modeSongButton.setAttribute("aria-pressed", String(isSong));
  }

  function setTransportMode(mode) {
    if (mode !== "pattern" && mode !== "song") {
      return;
    }
    if (appState.transportMode === mode) {
      return;
    }
    stopPlayback();
    appState.transportMode = mode;
    updateTransportModeVisual();
  }

  async function handleGlobalKeydown(event) {
    if (!importOverlay.classList.contains("hidden")) {
      // Pannello aperto: le scorciatoie agirebbero sulla sessione dietro.
      if (event.key === "Escape") {
        closeImportPanel();
      }
      return;
    }

    if (isTextInputLike(event.target)) {
      return;
    }

    // AltGr su Windows arriva come Ctrl+Alt: sulla tastiera italiana e' cosi' che
    // si scrivono [ e ].
    const altGraph = event.getModifierState("AltGraph");
    const modifier = (event.ctrlKey || event.metaKey) && !altGraph;

    if (modifier) {
      if (event.code === "KeyS") {
        event.preventDefault();
        handleSaveSession();
        return;
      }
      if (event.code === "KeyO") {
        event.preventDefault();
        loadFileInput.click();
        return;
      }
      if (event.code === "KeyD") {
        event.preventDefault();
        if (!event.repeat) {
          duplicatePattern(appState.currentPatternId);
        }
        return;
      }
      const letter = event.key.toLowerCase();
      if (letter === "z" || letter === "y") {
        event.preventDefault();
        applyHistory(letter === "y" || event.shiftKey ? history.redo() : history.undo());
        return;
      }
      return;
    }

    if (event.code === "Space") {
      event.preventDefault();
      if (event.repeat) {
        return;
      }
      if (isPlaying) {
        stopPlayback();
        return;
      }
      await startPlayback();
      return;
    }

    if (event.key === "[" || (event.code === "BracketLeft" && !altGraph)) {
      event.preventDefault();
      goToAdjacentPattern(-1);
      return;
    }

    if (event.key === "]" || (event.code === "BracketRight" && !altGraph)) {
      event.preventDefault();
      goToAdjacentPattern(1);
      return;
    }
  }

  function isTextInputLike(target) {
    if (!(target instanceof HTMLElement)) {
      return false;
    }

    if (target.isContentEditable) {
      return true;
    }

    return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
  }

  function getStepDurationSeconds() {
    return 60 / appState.bpm / 4;
  }

  function handleBpmChange(event) {
    const raw = Number(event.target.value);

    if (!Number.isFinite(raw)) {
      event.target.value = String(appState.bpm);
      return;
    }

    const clamped = Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(raw)));

    if (clamped === appState.bpm) {
      event.target.value = String(clamped);
      return;
    }

    appState.bpm = clamped;
    event.target.value = String(clamped);
    stopPlayback();
    commitChange();
  }

  function handleStepCountChange(event) {
    const value = Number(event.target.value);

    if (!STEP_COUNT_OPTIONS.includes(value)) {
      event.target.value = String(currentStepCount());
      return;
    }

    if (value === currentStepCount()) {
      return;
    }

    stopPlayback();
    // stepCount e' per-pattern: la modifica tocca solo il pattern in edit.
    currentPattern().stepCount = value;
    render();
    commitChange();
  }

  function formatCents(cents) {
    const sign = cents >= 0 ? "+" : "";
    return `${sign}${cents.toFixed(1)}¢`;
  }

  function getIntonationClassName(cents) {
    const absoluteCents = Math.abs(cents);

    if (absoluteCents < 10) {
      return "intonation-good";
    }

    if (absoluteCents <= 25) {
      return "intonation-warn";
    }

    return "intonation-bad";
  }

  // Avvio: in fondo, quando tutte le costanti del modulo esistono.
  syncControls();
  render();
  history.reset(historyContent(), appState.currentPatternId);
  updateHistoryButtons();
  if (restoredSession) {
    console.log("[ChipRoll] Last session restored from autosave.");
  }
  void initMidi();

  window.ChipRoll = window.ChipRoll || {};
  window.ChipRoll.parseMidi = parseMidi;
  window.ChipRoll.runImportPipeline = runImportPipeline;
  window.ChipRoll.applyImportToPianoRoll = applyImportToPianoRoll;
  window.ChipRoll.readFileAsArrayBuffer = readFileAsArrayBuffer;
  window.ChipRoll.openImportPanel = openImportPanel;
  window.ChipRoll.getImportSession = () => ({
    parsedSong: importSession.parsedSong,
    result: importSession.result,
    overrides: Object.fromEntries(importSession.overrides),
    voiceStrategy: importSession.voiceStrategy,
    patternLength: importSession.patternLength,
  });
})();
