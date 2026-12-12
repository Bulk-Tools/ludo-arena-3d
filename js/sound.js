// Ludo Arena 3D — fully synthesized WebAudio sounds. No audio files.
// Classic script: exposes window.Sound.
(function () {
  'use strict';

  var ctx = null;
  var master = null;
  var muted = false;
  var volume = 0.9;
  var noiseBuffer = null;
  var brownBuffer = null;
  var ambientNodes = null;

  function init() {
    if (ctx) { resume(); return ctx; }
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : volume;
      var comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 24;
      comp.ratio.value = 8;
      comp.attack.value = 0.003;
      comp.release.value = 0.18;
      master.connect(comp);
      comp.connect(ctx.destination);
    } catch (e) {
      ctx = null; master = null;
      return null;
    }
    return ctx;
  }

  function resume() {
    if (!ctx) { init(); }
    if (ctx && ctx.state === 'suspended') {
      try { ctx.resume(); } catch (e) { /* ignore */ }
    }
  }

  function setMuted(m) {
    muted = !!m;
    if (ctx && master) {
      var t = ctx.currentTime;
      master.gain.cancelScheduledValues(t);
      master.gain.setValueAtTime(master.gain.value, t);
      master.gain.linearRampToValueAtTime(muted ? 0 : volume, t + 0.12);
    }
  }
  function isMuted() { return muted; }
  function setVolume(v) {
    volume = Math.max(0, Math.min(1, Number(v) || 0));
    if (ctx && master && !muted) {
      master.gain.linearRampToValueAtTime(volume, ctx.currentTime + 0.08);
    }
  }
  function getVolume() { return volume; }

  // Dice shake before the roll: short rattling bursts.
  function shake() {
    if (!ready()) return;
    try {
      var t = ctx.currentTime + 0.01;
      for (var i = 0; i < 4; i++) {
        noiseBurst(t + i * 0.07, 0.04, 2200 + Math.random() * 1200, 1.2, 0.16);
      }
    } catch (e) { /* ignore */ }
  }
  // Warm chime when a piece reaches home.
  function home() {
    if (!ready()) return;
    try {
      var t = ctx.currentTime + 0.01;
      [659.25, 783.99, 1046.5].forEach(function (f, i) {
        tone(t + i * 0.09, 0.4, f, f, 0.14, 'sine');
        tone(t + i * 0.09, 0.4, f * 2, f * 2, 0.03, 'sine');
      });
    } catch (e) { /* ignore */ }
  }
  // Soft pop for chat/emote arrival.
  function pop() {
    if (!ready()) return;
    try {
      var t = ctx.currentTime + 0.005;
      tone(t, 0.09, 540, 880, 0.08, 'sine');
    } catch (e) { /* ignore */ }
  }

  function ready() {
    if (!ctx) init();
    if (!ctx || !master) return false;
    if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) { /* ignore */ } }
    return true;
  }

  function getNoiseBuffer() {
    if (noiseBuffer) return noiseBuffer;
    var len = ctx.sampleRate; // 1s white noise
    noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    var data = noiseBuffer.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return noiseBuffer;
  }
  function getBrownBuffer() {
    if (brownBuffer) return brownBuffer;
    var len = ctx.sampleRate * 4;
    brownBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    var data = brownBuffer.getChannelData(0);
    var last = 0;
    for (var i = 0; i < len; i++) {
      var white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.2;
    }
    // Crossfade ends for a seamless loop.
    var fade = Math.floor(ctx.sampleRate * 0.25);
    for (var j = 0; j < fade; j++) {
      var k = j / fade;
      data[j] = data[j] * k + data[len - fade + j] * (1 - k);
    }
    return brownBuffer;
  }

  // Short filtered noise burst (dice clatter, clicks).
  function noiseBurst(when, dur, freq, q, gainPeak, type) {
    var src = ctx.createBufferSource();
    src.buffer = getNoiseBuffer();
    src.playbackRate.value = 0.9 + Math.random() * 0.25;
    var filter = ctx.createBiquadFilter();
    filter.type = type || 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = q;
    var g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(gainPeak, when + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0008, when + dur);
    src.connect(filter); filter.connect(g); g.connect(master);
    src.start(when, Math.random() * 0.5);
    src.stop(when + dur + 0.05);
  }

  // Pitched tone with optional glide.
  function tone(when, dur, freqFrom, freqTo, gainPeak, type) {
    var osc = ctx.createOscillator();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freqFrom, when);
    if (freqTo && freqTo !== freqFrom) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqTo), when + dur);
    }
    var g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(gainPeak, when + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0008, when + dur);
    osc.connect(g); g.connect(master);
    osc.start(when);
    osc.stop(when + dur + 0.05);
  }

  // Dice rattling on wood: 5-7 decaying clatter bursts + a soft thump.
  function dice() {
    if (!ready()) return;
    try {
      var t = ctx.currentTime + 0.01;
      var bursts = 5 + Math.floor(Math.random() * 3);
      for (var i = 0; i < bursts; i++) {
        var when = t + i * (0.055 + Math.random() * 0.045);
        var decay = Math.pow(0.72, i);
        noiseBurst(when, 0.055, 1700 + Math.random() * 1700, 1.1, 0.34 * decay + 0.05);
        tone(when, 0.05, 210 + Math.random() * 90, 120, 0.10 * decay, 'triangle');
      }
      // Final settle knock.
      var end = t + bursts * 0.085 + 0.05;
      noiseBurst(end, 0.07, 1100, 0.9, 0.22);
      tone(end, 0.09, 150, 82, 0.20, 'sine');
    } catch (e) { /* ignore */ }
  }

  // Woody hop tap; pitch rises slightly with step index.
  function hop(step) {
    if (!ready()) return;
    try {
      var s = Math.max(0, Math.min(12, step || 0));
      var t = ctx.currentTime + 0.005;
      var base = 300 + s * 34;
      tone(t, 0.10, base, base * 0.58, 0.26, 'sine');
      tone(t, 0.05, base * 2.02, base * 1.4, 0.07, 'triangle');
      noiseBurst(t, 0.03, 2600 + s * 120, 0.8, 0.10, 'highpass');
    } catch (e) { /* ignore */ }
  }

  // Capture: low thud + descending blip.
  function capture() {
    if (!ready()) return;
    try {
      var t = ctx.currentTime + 0.01;
      tone(t, 0.30, 165, 52, 0.5, 'sine');
      noiseBurst(t, 0.12, 420, 0.7, 0.28, 'lowpass');
      tone(t + 0.06, 0.24, 640, 235, 0.17, 'triangle');
      tone(t + 0.06, 0.24, 1280, 470, 0.05, 'sine');
    } catch (e) { /* ignore */ }
  }

  function select() {
    if (!ready()) return;
    try {
      var t = ctx.currentTime + 0.005;
      tone(t, 0.045, 920, 760, 0.07, 'triangle');
      noiseBurst(t, 0.02, 3400, 0.7, 0.05, 'highpass');
    } catch (e) { /* ignore */ }
  }

  // Short clock tick for the last seconds of a turn.
  function tick() {
    if (!ready()) return;
    try {
      var t = ctx.currentTime + 0.005;
      tone(t, 0.035, 1560, 1560, 0.08, 'square');
      noiseBurst(t, 0.015, 5200, 0.7, 0.04, 'highpass');
    } catch (e) { /* ignore */ }
  }

  // Soft two-note chime (your turn).
  function turn() {
    if (!ready()) return;
    try {
      var t = ctx.currentTime + 0.01;
      tone(t, 0.22, 659.25, 659.25, 0.14, 'sine');       // E5
      tone(t, 0.22, 1318.5, 1318.5, 0.035, 'sine');
      tone(t + 0.13, 0.32, 880, 880, 0.15, 'sine');      // A5
      tone(t + 0.13, 0.32, 1760, 1760, 0.04, 'sine');
    } catch (e) { /* ignore */ }
  }

  // Short rising cue (piece leaves base / game start).
  function start() {
    if (!ready()) return;
    try {
      var t = ctx.currentTime + 0.01;
      var notes = [392, 523.25, 659.25]; // G4 C5 E5
      for (var i = 0; i < notes.length; i++) {
        tone(t + i * 0.09, 0.20, notes[i], notes[i], 0.15, 'triangle');
        tone(t + i * 0.09, 0.20, notes[i] * 2, notes[i] * 2, 0.04, 'sine');
      }
    } catch (e) { /* ignore */ }
  }

  // Major arpeggio jingle, ~1.2s.
  function win() {
    if (!ready()) return;
    try {
      var t = ctx.currentTime + 0.01;
      var notes = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98]; // C E G C E G
      for (var i = 0; i < notes.length; i++) {
        var when = t + i * 0.115;
        var last = i === notes.length - 1;
        tone(when, last ? 0.62 : 0.34, notes[i], notes[i], 0.17, 'triangle');
        tone(when, last ? 0.62 : 0.34, notes[i] * 2, notes[i] * 2, 0.045, 'sine');
      }
      // Final warm chord underneath the last note.
      var chordAt = t + notes.length * 0.115;
      [523.25, 659.25, 783.99, 1046.5].forEach(function (f) {
        tone(chordAt, 0.55, f, f, 0.07, 'sine');
      });
      noiseBurst(t + 0.1, 0.5, 5200, 0.5, 0.025, 'highpass'); // sparkle
    } catch (e) { /* ignore */ }
  }

  // Very soft room tone: filtered brown noise with a slow breathing LFO.
  function ambient(on) {
    if (!on) {
      if (ctx && ambientNodes) {
        try {
          var t = ctx.currentTime;
          var nodes = ambientNodes;
          ambientNodes = null;
          nodes.gain.gain.cancelScheduledValues(t);
          nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, t);
          nodes.gain.gain.linearRampToValueAtTime(0, t + 0.6);
          setTimeout(function () {
            try { nodes.src.stop(); } catch (e) { /* ignore */ }
            try { nodes.lfo.stop(); } catch (e) { /* ignore */ }
            try { nodes.src.disconnect(); nodes.gain.disconnect(); } catch (e) { /* ignore */ }
          }, 750);
        } catch (e) { ambientNodes = null; }
      }
      return;
    }
    if (ambientNodes) return;
    if (!ready()) return;
    try {
      var src = ctx.createBufferSource();
      src.buffer = getBrownBuffer();
      src.loop = true;
      var filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 380;
      filter.Q.value = 0.4;
      var g = ctx.createGain();
      g.gain.value = 0;
      g.gain.linearRampToValueAtTime(0.012, ctx.currentTime + 1.6);
      var lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.07;
      var lfoGain = ctx.createGain();
      lfoGain.gain.value = 0.004;
      lfo.connect(lfoGain);
      lfoGain.connect(g.gain);
      src.connect(filter); filter.connect(g); g.connect(master);
      src.start();
      lfo.start();
      ambientNodes = { src: src, gain: g, lfo: lfo };
    } catch (e) { ambientNodes = null; }
  }

  window.Sound = {
    init: init,
    resume: resume,
    setMuted: setMuted,
    isMuted: isMuted,
    setVolume: setVolume,
    getVolume: getVolume,
    shake: shake,
    home: home,
    pop: pop,
    dice: dice,
    hop: hop,
    capture: capture,
    select: select,
    tick: tick,
    turn: turn,
    win: win,
    start: start,
    ambient: ambient
  };
})();
