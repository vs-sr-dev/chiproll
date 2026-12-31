(function createSequencer(root, factory) {
  const exported = factory();

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }

  if (root) {
    root.Sequencer = exported;
  }
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function buildSequencer() {
    // Sequencer a finestra ("A Tale of Two Clocks"): a ogni tick programma solo
    // gli step che cadono entro il look-ahead. Prima l'intera song finiva in Web
    // Audio in un colpo: con migliaia di voci l'audio andava a un terzo della
    // velocita', e mute, solo e modifiche non avevano effetto fino al giro dopo.
    //
    // Nessun timer e nessun audio qui dentro: chi lo usa chiama tick() e passa
    // l'orologio, cosi' si prova in Node con un orologio finto.
    const LATE_TOLERANCE_SECONDS = 0.02;
    const RESTART_DELAY_SECONDS = 0.02;

    function createSequencer({ now, lookahead, stepSeconds, getPlaylist, getPattern, isLooping, onStep, onEnd }) {
      let running = false;
      let playlist = [];
      let index = 0;
      let step = 0;
      let nextTime = 0;

      function finish() {
        running = false;
        onEnd();
      }

      function tick() {
        let skipped = 0;

        while (running) {
          if (index >= playlist.length) {
            if (!isLooping()) {
              if (now() >= nextTime) finish();
              return;
            }
            playlist = getPlaylist();
            index = 0;
            step = 0;
            if (playlist.length === 0) {
              finish();
              return;
            }
          }

          if (nextTime >= now() + lookahead()) {
            return;
          }

          const { patternId, songIndex } = playlist[index];
          const pattern = getPattern(patternId);
          if (!pattern) {
            index += 1;
            step = 0;
            skipped += 1;
            if (skipped > playlist.length) {
              finish();
              return;
            }
            continue;
          }
          skipped = 0;

          // Tab in background o main thread bloccato: riparto da adesso invece
          // di sparare in ritardo tutti gli step persi.
          if (nextTime < now() - LATE_TOLERANCE_SECONDS) {
            nextTime = now() + RESTART_DELAY_SECONDS;
          }

          onStep({ pattern, patternId, songIndex, step, time: nextTime });
          nextTime += stepSeconds();
          step += 1;
          if (step >= pattern.stepCount) {
            index += 1;
            step = 0;
          }
        }
      }

      return {
        start(startTime) {
          playlist = getPlaylist();
          index = 0;
          step = 0;
          nextTime = startTime;
          running = true;
          tick();
        },
        stop() {
          running = false;
        },
        tick,
        isRunning: () => running,
      };
    }

    return { createSequencer };
  },
);
