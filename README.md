# ChipRoll

A browser-based piano roll for chip music composition. NES (4 channels), Atari TIA (2 channels), and Atari POKEY (4 channels). No install, no build, no server.

> Open `index.html` and start composing.

## Why

Chip music tooling has historically been built from the hardware up — duty cycles, AUDC values, period registers, and table-driven editors that ask the composer to think like the silicon. Plenty of musicians (myself included) come from a workflow rooted in DAWs and score editors, where the metaphors are different: notes on a grid, drag a note to extend it, drop a MIDI file to import a sketch from another session.

ChipRoll is an attempt to bring that grammar to chip composition. The frequency engine still calculates the chip-accurate values under the hood — every cell shows a green/yellow/red dot indicating how close the chip can actually get to the requested pitch — but the surface is the piano roll a musician already knows.

It's not trying to replace anything. It's trying to be the path of least resistance for musicians who want to write something for the NES or the 2600 the way they'd write anything else.

## What works today

### Composition
- Three chips: **NES APU** (Pulse 1, Pulse 2, Triangle, Noise), **Atari TIA** (Ch.1, Ch.2 with Pure Tone / Buzz / Noise timbres), and **Atari POKEY** (4 channels, each with a per-pattern timbre: Pure Tone and Noise cover B2–B7, Buzz covers the basses, C1–C6). POKEY v1 keeps AUDCTL at `$00` — single 64 kHz clock, no joined 16-bit channels, no filters — to keep the player code small. 16-bit joined channels and the 15 kHz / 1.79 MHz clock modes are deferred to a follow-up.
- Grid: **8 / 16 / 32 steps** per pattern, BPM 40–300, Loop transport.
- Frequency engine with chip-accurate register values and per-note intonation feedback in cents (green / yellow / red).
- Mute / Solo per channel, collapse lanes for focus.
- **Octave / semitone shift** per channel (Oct↑/Oct↓, Tr↑/Tr↓ beside Solo). Chromatic channels (NES Pulse 1/2, Triangle, all POKEY) shift by exact semitones; TIA shifts by row index (Tr) or by closest hz within ±600 cents of a real octave (Oct), with a one-time notice explaining that TIA pitch rows are not equally spaced. Notes that would fall outside the grid prompt a confirm with the count of discarded notes. Acts on the pattern in edit; Noise lanes are excluded.
- **Count-in** transport toggle — when armed, Play (button or `Space`) is preceded by a 4-beat metronome at the current BPM so you can move your hands to a MIDI controller before recording. First beat is accentuated; Stop cancels the count cleanly. Subsequent loops play without re-counting.

### Patterns / Song
- Build a piece as a sequence of patterns (`P1`, `P2`, ...). The pattern rack under the transport lets you create (`+`), rename (double-click), delete (`×`), and duplicate (`Ctrl+D`) patterns. Each pattern keeps its own step count and its own TIA timbres.
- The **song lane** below the rack chains patterns into a song. Drag from rack to song to add; drag within the song to reorder; `×` on an entry removes a single instance without touching the rack.
- The transport has a **Pattern / Song** toggle. Pattern mode loops the pattern you're editing; Song mode plays the full chain end-to-end. Loop wraps the song from the last pattern back to the first.
- Pattern boundaries act as implicit note-offs — a held note never sustains across patterns, in the browser and in every export.
- Edits, Mute and Solo take effect while the song is playing.

### Note input
- **Click** an empty cell to insert; click a filled cell to remove.
- **Horizontal drag on empty** — fill consecutive cells with the same note as a single sustained voice.
- **Horizontal drag on filled** — move the entire run.
- **Vertical drag on filled** — change pitch (move the run to another row, length and position preserved).
- A 4-pixel movement threshold disambiguates intent so single clicks stay clean.
- **MIDI controller** (Web MIDI API) — connect a USB controller, pick the input from the hero bar (`MIDI in`), then arm a channel:
  - **MIDI▶** — live monitor: incoming notes play through the channel's synth as you hold them. Independent of transport, useful for trying out parts.
  - **MIDI●** — punch-in recording: while transport is playing, incoming notes are written to the channel's grid at the current step. Holding a key extends the note as continuation cells until release. The first key pressed at the very start of the pattern lands exactly on cell 1 (combine with Count-in to give yourself time to move from keyboard to controller).
  - Strict single-target exclusivity: arming Play or Rec on a different channel clears the previous channel's assignments. The chromatic mapping uses exact MIDI-to-row lookup on NES Pulse / Triangle and POKEY (clamped to range); TIA maps to the closest available pitch row. Noise channels do not accept MIDI.
  - Device selection persists across sessions; channel assignments are session-volatile and are cleared on chip switch, Load, or Import.

### Audio
- Web Audio API. Every note plays at the frequency the chip register actually produces, so the preview and the ROM agree. Pulse, Pure Tone and Triangle use the matching waveform; Buzz uses the real 4-bit polynomial waveform; Noise comes from the chip's shift register, clocked at the rate of the row you pick.
- Notes are scheduled just ahead of time, so song length does not affect playback.
- Envelope per voice (attack / sustain / release) — clean onsets, no clicks.
- Sustained notes (consecutive same-pitch cells in a run) play as one continuous voice with a single attack and release.

### Import (MIDI)
- Drop a `.mid` file anywhere on the page, or use *Import MIDI*. Works offline.
- Pipeline: polyphony reduction (top melody / bottom bass / last wins) → grid detection (mode-of-deltas + secondary-structure refinement) → quantization → General MIDI → chip personality mapping (Soft / Standard / Sharp square, Smooth bass, Noise/Percussion) → channel assignment with bass-detection by program *and* by median pitch.
- **Auto multi-pattern**: MIDIs longer than one pattern are split automatically. Pick the target pattern length (8 / 16 / 32 steps) in the import overlay; the importer creates as many patterns as needed and chains them into the song. Notes that cross a pattern boundary re-attack at the start of the next pattern (see the note-off rule above). A multi-pattern import switches the transport to Song mode, so Play covers the whole piece.
- **Auto BPM stretch**: when the MIDI's natural grid is not a clean multiple of sixteenths (quintuplet feel, half-beat sub-divisions, etc.), the BPM is rescaled so the ChipRoll grid lines up with the actual onsets — real-time tempo is preserved. The original / new BPM is shown in the import summary.
- Per-track override of channel, and of timbre on TIA and POKEY, before confirm. On POKEY, bass parts below B2 default to Buzz, the only timbre that reaches them.
- Parts outside a channel's range move by whole octaves, together when possible. Drum kits map each General MIDI drum to its own noise color (kick, toms, snare, hats, cymbals).
- Triplet feels on even meters (4/4 with embedded triplet groups) are **not yet aligned** — they fall on the nearest step and may swing slightly. Same for sparse 32nd-note ornaments. Both are on the roadmap.

### Export
All exports except Generic JSON are **song-aware**: they emit every pattern in the rack plus song tables that describe the playback order. If the song lane is empty, the rack order is used.

The assembly exports state the tempo twice: `SONG_FRAMES_PER_STEP_NTSC_FP` / `_PAL_FP` are exact, in 8.8 fixed point, and `SONG_FRAMES_PER_STEP_NTSC` / `_PAL` are rounded to whole frames. At 120 BPM a step lasts 7.5 frames, so a player using the rounded value runs 6% slow; the sample players in [`validation/`](validation/) show the few instructions needed for the exact one.

When a song exceeds what a format can hold (128 patterns and frames in FamiTracker, 255 patterns in the ROM tables) the export says so.

Every export preserves the distinction between **one note held across N cells** and **N notes re-attacked side by side** — a distinction the grid makes visually and the audio engine makes audibly, so no reader has to guess at note lengths.

- **FamiTracker text** (NES) — a real FamiTracker 0.4.2 text module: paste it into a `.txt` and import it with *File → Import text*. One `PATTERN NN` block per pattern, one `ORDER` line per song frame, and the empty DPCM column the 2A03 expects. Pulse notes read one octave lower than in the grid, because FamiTracker calls 440 Hz on a pulse `A-3`: the pitch is the same. Triangle names match. Held notes use tracker vocabulary: an attack row followed by blank sustain rows, with `---` (note off) on the first silent row. Because ChipRoll treats a pattern boundary as an implicit note-off while a tracker sustains across the order, each pattern cuts on its first silent row per channel; channels unused in the whole session stay untouched. ChipRoll's 4 steps per beat map to `speed 6` / `tempo = BPM`, exact for the whole 40–300 BPM range (above 255 BPM the tempo halves and speed drops to 3). Noise rows are written inverted, because FamiTracker XORs the noise note with `$0F` before it reaches `$400E` — so the period index that lands in the register is the "Period N" picked in the grid. Raw register values are not carried: the tracker holds pitch in the note itself and its instrument column only takes indices below 64 (the ca65 and JSON exports carry registers instead). FamiTracker text imposes a single global pattern length per track, so patterns with shorter step counts are padded up to the longest one, with a `D00` on their last real row that skips the padding and keeps the song in time; a `#` comment flags this when patterns are heterogeneous.
- **ca65 assembly** (NES) — per-pattern run-length-encoded streams (one per channel: pulse1, pulse2, triangle, noise), each terminated by `$00`, plus a `pattern_PN_descriptor` of four `.word` pointers. `song_pattern_table` / `song_length_table` / `song_order` (closed by `$FF`) let a player iterate the chain.
- **TIA-native ca65** (TIA) — one `pattern_PN:` label per pattern with `(AUDF, AUDC, AUDV)` triplets per step per channel, plus `song_pattern_table` / `song_length_table` / `song_order`.
- **POKEY-native ca65** (POKEY) — one `pokey_pattern_PN:` label per pattern. Each step is 9 bytes: 4 channels × `(AUDF, AUDC)` pairs (8 bytes) followed by an onset bitmask byte (bit n = new-onset flag for channel n+1, clear on drag/MIDI sustain). AUDC byte already has the distortion (`$A0` pure, `$C0` buzz, `$80` noise) OR'd with volume `$0F`; rests emit `$00,$00` with the corresponding onset bit clear. The onset bit lets a player write `AUDC=$00` for one frame on note starts so adjacent same-pitch notes articulate distinctly — POKEY has no envelope hardware, same trick the TIA player uses via AUDV bit 7. Tables are `pokey_song_pattern_table` / `pokey_song_length_table` / `pokey_song_order`.
- **Generic JSON** — a snapshot of the pattern being edited: every channel, every step, with actual chip frequencies, register values and cents offsets. Each step carries a boolean `tie` — `true` means the step continues the previous step's note with no re-attack, `false` means a new attack — so note lengths are explicit rather than inferred. The snapshot is tagged `"format": "chiproll.grid"` / `"format_version": 2`; readers can require that version to know the tie flag is present and authoritative.

### Session
- **Save** / **Load** to a local JSON file (`Ctrl+S` / `Ctrl+O`). Round-trips everything: chip choice, BPM, patterns, song, transport mode, edit position.
- Load asks for confirmation only if the current session already has notes, and checks the whole file first: a damaged file leaves the current session untouched.
- **Undo / Redo** cover every change to notes, patterns, song, tempo, timbre and chip.
- **Autosave** — the session is kept in the browser and comes back when you reopen the page. *New* starts from scratch.

### Keyboard shortcuts
- `Space` — Play / Stop
- `[` / `]` — Previous / next pattern in the rack (wraps)
- `Ctrl+S` / `Ctrl+O` — Save / Load session
- `Ctrl+D` — Duplicate current pattern
- `Ctrl+Z` / `Ctrl+Y` — Undo / Redo

## Roadmap

### Completing the export cycle
- **ca65 note-constants header** — export button for the `.inc` file with the note symbols used by the NES assembly export. Until then, copy [`validation/nes/src/note_constants.inc`](validation/nes/src/note_constants.inc).

### Chip expansion
- **POKEY v2** — joined 16-bit channels (`AUDCTL` bits 3/4) and alternative clocks (15 kHz for bass, 1.79 MHz for CH1/CH3 ultra-high pitch). Unlocks a clean (Pure Tone) bass below B2 and pitch precision at the top of the range.
- **MusicXML import** — alternative to MIDI for those working from notation; already specified in the original brief (Step 8).

### Import refinements
- **Triplet groups on even meters** — currently the grid detector aligns the dominant subdivision but doesn't yet model triplet *colour* (e.g. an 8th-triplet group inside a 4/4 phrase). Such groups fall on the nearest even step and may swing slightly.
- **Sparse 32nd-note ornaments** — rare ornaments below the dominant grid are treated as outliers and snap to the nearest step.

### Nice to have
- **Metronome during playback** — currently Count-in clicks only before transport start; an always-on tick during playback would help when recording over longer passages.
- MIDI export — round-trip back to DAWs for anyone who'd rather finish a sketch outside ChipRoll.

## Project layout

```
index.html             entry point — open this in a browser
app.js                 main app (UI, state, transport, import panel)
chipModel.js           channels, grid rows, timbres, note entries
sequencer.js           look-ahead step scheduler
audioEngine.js         Web Audio voices
exporters.js           FamiTracker / ca65 / TIA / POKEY / JSON exports
sessionFile.js         session save, validated load, undo history
importWriter.js        quantized tracks → patterns
frequencyEngine.js     chip frequency tables + lookup
midiParser.js          .mid file → ParsedSong (uses @tonejs/midi)
quantizer.js           ticks → grid steps
voiceReducer.js        polyphony → monophonic stream
gmMapping.js           GM program → chip personality
trackAssigner.js       MIDI tracks → chip channels
noteSplitter.js        absolute steps → per-pattern segments with boundary continuation
importTiming.js        MIDI grid detection + auto BPM stretch
styles.css             everything visual
vendor/                bundled third-party code
*.test.js              Node tests for the modules
```

The `.test.js` files run with plain Node:

```bash
node --test
```

## Built on

- [@tonejs/midi](https://github.com/Tonejs/Midi) (MIT) — MIDI parsing, bundled in `vendor/`.
- Vanilla browser APIs — no framework, no bundler, no toolchain.

## License

MIT — see [LICENSE](LICENSE).

Distribution intent: free source on GitHub, with a Pay-What-You-Want listing on [itch.io](https://itch.io) (free starting price) for users who prefer a packaged channel and would like to support the project.

## Credits

See [CREDITS.md](CREDITS.md) for the full attribution.
