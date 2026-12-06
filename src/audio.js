// Continuous Dynamic Web Audio Soundscape & Procedural SFX for Skycrest Archipelago.
// Zero external audio files, lazy gesture unlock (zero autoplay warnings), zero per-frame allocations.

import { WATER_LEVEL } from './terrain_math.js';

const REVERB_DURATION_SECONDS = 2.4;

// Ghibli-inspired harmonic palettes per sky preset:
// - golden: warm F Lydian / Major 9th nostalgia
// - azure: sunlit C Lydian / coastal breeze
// - aurora: luminous E minor 9th / Dorian starlight
const PRESET_HARMONIES = {
  golden: {
    padFreqs: [174.61, 261.63, 329.63, 440.0], // F3, C4, E4, A4 (Fmaj7)
    arpScale: [523.25, 587.33, 659.25, 739.99, 880.0, 1046.5, 1174.66], // C5 D5 E5 F#5 A5 C6 D6 (Lydian glow)
    switchChord: [349.23, 440.0, 523.25, 659.25, 783.99], // Fmaj9
    padCutoff: 760,
  },
  azure: {
    padFreqs: [196.0, 293.66, 329.63, 493.88], // G3, D4, E4, B4 (G6/9 coastal)
    arpScale: [523.25, 587.33, 659.25, 783.99, 987.77, 1046.5, 1318.51], // C5 D5 E5 G5 B5 C6 E6
    switchChord: [392.0, 493.88, 587.33, 739.99, 880.0], // Gmaj9
    padCutoff: 920,
  },
  aurora: {
    padFreqs: [164.81, 246.94, 293.66, 369.99], // E3, B3, D4, F#4 (Em9 shimmer)
    arpScale: [493.88, 587.33, 659.25, 739.99, 987.77, 1174.66, 1318.51], // B4 D5 E5 F#5 B5 D6 E6
    switchChord: [329.63, 392.0, 493.88, 587.33, 739.99], // Em9
    padCutoff: 640,
  },
};

const CRYSTAL_PENTATONIC = [
  523.25,  // C5
  587.33,  // D5
  659.25,  // E5
  783.99,  // G5
  880.0,   // A5
  1046.5,  // C6
  1174.66, // D6
  1318.51, // E6
];

function resolvePresetKey(presetId) {
  if (presetId === 'azure' || presetId === 'daylight') return 'azure';
  if (presetId === 'aurora' || presetId === 'starlight') return 'aurora';
  return 'golden';
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// Fast deterministic PRNG for clean repeatable impulse responses & noise buffers
function createPrng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generate a 2.4-second lush stereo decaying convolution reverb impulse response
 * with warm high-frequency air damping and gentle early valley reflections.
 */
function buildStereoReverbIR(ctx, durationSeconds = REVERB_DURATION_SECONDS) {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.floor(sampleRate * durationSeconds));
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const rand = createPrng(0x534b5943);

  const earlyTapTimes = [0.017, 0.031, 0.049, 0.073, 0.108];
  const earlyTapGains = [0.34, 0.28, 0.22, 0.16, 0.11];

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lpState = 0;
    let lpState2 = 0;

    for (let i = 0; i < length; i++) {
      const t = i / length;
      // Smooth pre-delay fade-in over first 14ms so dry transients stay crystal clear
      const attack = i < sampleRate * 0.014 ? i / (sampleRate * 0.014) : 1.0;
      const decay = Math.pow(1 - t, 2.85) * Math.exp(-t * 2.1);

      const white = rand() * 2 - 1;
      // Progressive low-pass air absorption as the reverb tail decays
      const dampCoeff = 0.22 + 0.56 * (1 - t);
      lpState += dampCoeff * (white - lpState);
      lpState2 += (dampCoeff * 0.7) * (lpState - lpState2);

      data[i] = lpState2 * decay * attack * 0.65;
    }

    // Subtle stereo-offset early reflections for spacious archipelago air
    for (let k = 0; k < earlyTapTimes.length; k++) {
      const offsetSec = earlyTapTimes[k] + (ch === 1 ? 0.0045 * (k + 1) : 0);
      const idx = Math.floor(offsetSec * sampleRate);
      if (idx > 0 && idx < length - 2) {
        const sign = (k + ch) % 2 === 0 ? 1 : -1;
        data[idx] += sign * earlyTapGains[k] * 0.35;
        data[idx + 1] += sign * earlyTapGains[k] * 0.2;
      }
    }
  }
  return buffer;
}

/**
 * Generate a 3-second seamless stereo pink/warm noise buffer for wind, cloth & ocean beds.
 */
function buildSeamlessNoiseBuffer(ctx, durationSeconds = 3.0, brownBias = 0.0) {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.floor(sampleRate * durationSeconds));
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const rand = createPrng(brownBias > 0 ? 0x4f434541 : 0x57494e44);
  const fadeSamples = Math.min(2048, Math.floor(length * 0.05));

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    let brown = 0;

    for (let i = 0; i < length; i++) {
      const white = rand() * 2 - 1;
      // Paul Kellet pink noise approximation
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;

      brown = (brown + 0.03 * white) * 0.975;
      const sample = pink * (1 - brownBias) + brown * 2.2 * brownBias;
      data[i] = clamp(sample, -0.95, 0.95);
    }

    // Crossfade end into start for completely click-free looping
    for (let i = 0; i < fadeSamples; i++) {
      const alpha = i / fadeSamples;
      const tailIdx = length - fadeSamples + i;
      data[i] = data[i] * alpha + data[tailIdx] * (1 - alpha);
    }
  }
  return buffer;
}

export function createAudioEngine() {
  let ctx = null;
  let initialized = false;
  let disposed = false;
  let muted = false;

  // Core master & FX bus nodes
  let masterGain = null;
  let compressor = null;
  let reverbSend = null;
  let convolver = null;
  let reverbReturn = null;

  // Shared noise buffers
  let pinkNoiseBuf = null;
  let warmNoiseBuf = null;

  // Continuous ambient bed nodes
  let windSource = null;
  let windFilterL = null;
  let windFilterR = null;
  let windGain = null;

  let flutterSource = null;
  let flutterFilter = null;
  let flutterGain = null;

  let oceanSource = null;
  let oceanFilter = null;
  let oceanGain = null;

  let padFilter = null;
  let padGain = null;
  let padOscs = [];

  // Continuous runtime state (all scalar primitives — zero allocations!)
  let currentPresetKey = 'golden';
  let ambientClock = 0;
  let nextCelestaTime = 2.6;
  let celestaStep = 0;
  let prevVelX = 0;
  let prevVelZ = 0;
  let lastWaterSkimSfxTime = -10;
  let lastCanopySfxTime = -10;
  let audioTimeSeconds = 0;

  function initGraph() {
    if (initialized || disposed || !ctx) return;

    try {
      masterGain = ctx.createGain();
      masterGain.gain.value = muted ? 0.0 : 0.86;

      compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 3.8;
      compressor.attack.value = 0.008;
      compressor.release.value = 0.18;

      masterGain.connect(compressor);
      compressor.connect(ctx.destination);

      // 2.4s Stereo Convolution Reverb bus
      reverbSend = ctx.createGain();
      reverbSend.gain.value = 0.72;

      convolver = ctx.createConvolver();
      convolver.buffer = buildStereoReverbIR(ctx, REVERB_DURATION_SECONDS);

      reverbReturn = ctx.createGain();
      reverbReturn.gain.value = 0.52;

      reverbSend.connect(convolver);
      convolver.connect(reverbReturn);
      reverbReturn.connect(masterGain);

      // Reusable looping noise buffers
      pinkNoiseBuf = buildSeamlessNoiseBuffer(ctx, 3.0, 0.12);
      warmNoiseBuf = buildSeamlessNoiseBuffer(ctx, 3.2, 0.78);

      // 1) Wind rush bed (stereo split detuned bandpass filters)
      windSource = ctx.createBufferSource();
      windSource.buffer = pinkNoiseBuf;
      windSource.loop = true;

      const windSplitter = ctx.createChannelSplitter(2);
      const windMerger = ctx.createChannelMerger(2);

      windFilterL = ctx.createBiquadFilter();
      windFilterL.type = 'bandpass';
      windFilterL.frequency.value = 380;
      windFilterL.Q.value = 1.15;

      windFilterR = ctx.createBiquadFilter();
      windFilterR.type = 'bandpass';
      windFilterR.frequency.value = 435;
      windFilterR.Q.value = 1.15;

      windGain = ctx.createGain();
      windGain.gain.value = 0.0001;

      windSource.connect(windSplitter);
      windSplitter.connect(windFilterL, 0);
      windSplitter.connect(windFilterR, 1);
      windFilterL.connect(windMerger, 0, 0);
      windFilterR.connect(windMerger, 0, 1);
      windMerger.connect(windGain);
      windGain.connect(masterGain);
      windGain.connect(reverbSend);
      windSource.start();

      // 2) Glider wing-cloth flutter bed
      flutterSource = ctx.createBufferSource();
      flutterSource.buffer = pinkNoiseBuf;
      flutterSource.loop = true;

      flutterFilter = ctx.createBiquadFilter();
      flutterFilter.type = 'bandpass';
      flutterFilter.frequency.value = 260;
      flutterFilter.Q.value = 2.4;

      flutterGain = ctx.createGain();
      flutterGain.gain.value = 0.0001;

      flutterSource.connect(flutterFilter);
      flutterFilter.connect(flutterGain);
      flutterGain.connect(masterGain);
      flutterSource.start();

      // 3) Ocean & waterfall ambient bed
      oceanSource = ctx.createBufferSource();
      oceanSource.buffer = warmNoiseBuf;
      oceanSource.loop = true;

      oceanFilter = ctx.createBiquadFilter();
      oceanFilter.type = 'lowpass';
      oceanFilter.frequency.value = 320;
      oceanFilter.Q.value = 0.65;

      oceanGain = ctx.createGain();
      oceanGain.gain.value = 0.0001;

      oceanSource.connect(oceanFilter);
      oceanFilter.connect(oceanGain);
      oceanGain.connect(masterGain);
      oceanGain.connect(reverbSend);
      oceanSource.start();

      // 4) Adaptive Ghibli sustained warm synth pad
      const harmony = PRESET_HARMONIES[currentPresetKey];
      padFilter = ctx.createBiquadFilter();
      padFilter.type = 'lowpass';
      padFilter.frequency.value = harmony.padCutoff;
      padFilter.Q.value = 0.55;

      padGain = ctx.createGain();
      padGain.gain.value = 0.0001;

      padFilter.connect(padGain);
      padGain.connect(masterGain);
      padGain.connect(reverbSend);

      padOscs = [];
      for (let i = 0; i < harmony.padFreqs.length; i++) {
        const osc = ctx.createOscillator();
        osc.type = i === 0 ? 'sine' : 'triangle';
        osc.frequency.value = harmony.padFreqs[i];
        osc.detune.value = (i % 2 === 0 ? -4.5 : 4.5);

        const voiceGain = ctx.createGain();
        voiceGain.gain.value = i === 0 ? 0.34 : 0.2;
        osc.connect(voiceGain);
        voiceGain.connect(padFilter);
        osc.start();
        padOscs.push(osc);
      }

      initialized = true;
    } catch {
      // Headless or restricted Web Audio environment; fail silently.
      initialized = false;
    }
  }

  function unlock() {
    if (disposed) return false;
    try {
      if (!ctx) {
        const AudioCtx =
          typeof window !== 'undefined' &&
          (window.AudioContext || window.webkitAudioContext);
        if (!AudioCtx) return false;
        ctx = new AudioCtx();
      }
      if (!initialized) {
        initGraph();
      }
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  function isReady() {
    return !disposed && !muted && initialized && ctx && ctx.state === 'running';
  }

  function scheduleTone({
    freq,
    endFreq = null,
    type = 'sine',
    startOffset = 0,
    duration = 0.3,
    gain = 0.1,
    attack = 0.01,
    reverbMix = 0.55,
    cutoff = 0,
  }) {
    if (!isReady()) return;
    try {
      const now = ctx.currentTime + startOffset;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, freq), now);
      if (endFreq !== null) {
        osc.frequency.exponentialRampToValueAtTime(
          Math.max(20, endFreq),
          now + Math.max(0.02, duration)
        );
      }

      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(gain, now + Math.max(0.003, attack));
      env.gain.exponentialRampToValueAtTime(0.0001, now + Math.max(attack + 0.02, duration));

      let tailNode = env;
      if (cutoff > 0) {
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(cutoff, now);
        osc.connect(filter);
        filter.connect(env);
      } else {
        osc.connect(env);
      }

      tailNode.connect(masterGain);
      if (reverbMix > 0 && reverbSend) {
        const send = ctx.createGain();
        send.gain.value = reverbMix;
        tailNode.connect(send);
        send.connect(reverbSend);
      }

      osc.start(now);
      osc.stop(now + duration + 0.04);
    } catch {
      // Ignore transient scheduling errors.
    }
  }

  function scheduleNoiseBurst({
    duration = 0.25,
    startOffset = 0,
    filterType = 'bandpass',
    startFreq = 600,
    endFreq = 1200,
    Q = 1.2,
    gain = 0.08,
    attack = 0.015,
    reverbMix = 0.35,
    warm = false,
  }) {
    if (!isReady()) return;
    const buf = warm ? warmNoiseBuf : pinkNoiseBuf;
    if (!buf) return;
    try {
      const now = ctx.currentTime + startOffset;
      const src = ctx.createBufferSource();
      src.buffer = buf;

      const filter = ctx.createBiquadFilter();
      filter.type = filterType;
      filter.Q.value = Q;
      filter.frequency.setValueAtTime(Math.max(40, startFreq), now);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(40, endFreq),
        now + Math.max(0.02, duration)
      );

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(gain, now + Math.max(0.004, attack));
      env.gain.exponentialRampToValueAtTime(0.0001, now + Math.max(attack + 0.02, duration));

      src.connect(filter);
      filter.connect(env);
      env.connect(masterGain);
      if (reverbMix > 0 && reverbSend) {
        const send = ctx.createGain();
        send.gain.value = reverbMix;
        env.connect(send);
        send.connect(reverbSend);
      }

      const offset = (audioTimeSeconds * 0.73) % Math.max(0.5, buf.duration - duration - 0.1);
      src.start(now, Math.max(0, offset), duration + 0.04);
    } catch {
      // Ignore transient scheduling errors.
    }
  }

  function playAmbientCelestaNote() {
    if (!isReady()) return;
    const harmony = PRESET_HARMONIES[currentPresetKey];
    const scale = harmony.arpScale;
    // Gentle non-repeating melodic walk
    const idx = (celestaStep * 2 + (celestaStep % 3)) % scale.length;
    celestaStep = (celestaStep + 1) % 24;
    const freq = scale[idx];

    scheduleTone({
      freq,
      type: 'sine',
      duration: 1.65,
      gain: 0.024,
      attack: 0.008,
      reverbMix: 0.9,
      cutoff: 3200,
    });
    scheduleTone({
      freq: freq * 2,
      type: 'sine',
      startOffset: 0.01,
      duration: 0.55,
      gain: 0.007,
      attack: 0.005,
      reverbMix: 0.85,
    });
  }

  /**
   * Smoothly modulate all continuous ambient beds & adaptive score.
   * Zero per-frame allocations!
   */
  function update(dt, playerState, skyPresetId) {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.05) : 0;
    audioTimeSeconds += safeDt;

    const nextKey = resolvePresetKey(skyPresetId);
    const presetChanged = nextKey !== currentPresetKey;
    currentPresetKey = nextKey;

    if (!initialized || disposed || !ctx || ctx.state !== 'running') {
      return;
    }

    const now = ctx.currentTime;
    const harmony = PRESET_HARMONIES[currentPresetKey];

    // Smoothly voice pad frequencies when sky preset shifts
    if (presetChanged && padOscs.length === harmony.padFreqs.length) {
      for (let i = 0; i < padOscs.length; i++) {
        padOscs[i].frequency.setTargetAtTime(harmony.padFreqs[i], now, 0.65);
      }
      if (padFilter) {
        padFilter.frequency.setTargetAtTime(harmony.padCutoff, now, 0.65);
      }
    }

    const posY = playerState?.position?.y ?? 18;
    const vx = playerState?.velocity?.x ?? 0;
    const vy = playerState?.velocity?.y ?? 0;
    const vz = playerState?.velocity?.z ?? 0;
    const speed = Number.isFinite(playerState?.speed)
      ? playerState.speed
      : Math.hypot(vx, vy, vz);
    const altitude = Number.isFinite(playerState?.altitude)
      ? playerState.altitude
      : Math.max(0, posY - WATER_LEVEL);
    const pitch = Number.isFinite(playerState?.pitch) ? playerState.pitch : 0;
    const gliding = Boolean(playerState?.gliding);
    const skimming = Boolean(playerState?.skimmingWater);
    const boost = clamp(playerState?.boostIntensity ?? 0, 0, 1.5);

    // Approximate turn/bank acceleration for glider cloth swell (zero allocations)
    const turnAccel = safeDt > 1e-4
      ? Math.hypot(vx - prevVelX, vz - prevVelZ) / safeDt
      : 0;
    prevVelX = vx;
    prevVelZ = vz;

    ambientClock += safeDt;

    // 1) Wind rush: scales smoothly with speed, altitude, dive pitch, and boost
    const speedNorm = clamp(speed / 26, 0, 1.35);
    const altNorm = clamp(altitude / 34, 0, 1.0);
    const diveFactor = clamp(-pitch * 0.8 + Math.max(0, -vy) / 18, 0, 1.0);
    const windTargetGain = clamp(
      0.018 + speedNorm * 0.105 + altNorm * 0.032 + diveFactor * 0.055 + boost * 0.085,
      0.012,
      0.28
    );
    const windCenterFreq = clamp(
      260 + speedNorm * 720 + altNorm * 240 + diveFactor * 420 + boost * 380,
      220,
      1950
    );

    if (windGain && windFilterL && windFilterR) {
      windGain.gain.setTargetAtTime(windTargetGain, now, 0.12);
      windFilterL.frequency.setTargetAtTime(windCenterFreq, now, 0.14);
      windFilterR.frequency.setTargetAtTime(windCenterFreq * 1.13, now, 0.14);
    }

    // 2) Glider wing-cloth flutter: subtle organic ripple while gliding, swells in turns/boost
    if (flutterGain && flutterFilter) {
      if (gliding || boost > 0.05) {
        const ripple = 0.72 + 0.28 * Math.sin(ambientClock * (11.5 + speedNorm * 7.5));
        const turnSwell = clamp(turnAccel * 0.014, 0, 0.65);
        const flutterTarget = clamp(
          (0.026 + speedNorm * 0.048 + turnSwell * 0.055 + boost * 0.075) * ripple,
          0.0001,
          0.19
        );
        const flutterFreq = clamp(210 + speedNorm * 190 + turnSwell * 160 + boost * 140, 180, 620);
        flutterGain.gain.setTargetAtTime(flutterTarget, now, 0.08);
        flutterFilter.frequency.setTargetAtTime(flutterFreq, now, 0.1);
      } else {
        flutterGain.gain.setTargetAtTime(0.0001, now, 0.14);
      }
    }

    // 3) Ocean & waterfall ambient bed: warm surf near water, distant airy hum high in sky
    if (oceanGain && oceanFilter) {
      const heightAboveWater = Math.max(0, posY - WATER_LEVEL);
      const waterProximity = clamp(1 - heightAboveWater / 26, 0.12, 1.0);
      const waveSwell = 0.86 + 0.14 * Math.sin(ambientClock * 0.52);
      const oceanTarget = clamp(
        (0.018 + waterProximity * 0.105 + (skimming ? 0.055 : 0)) * waveSwell,
        0.01,
        0.22
      );
      const oceanCutoff = clamp(
        240 + waterProximity * 520 + (skimming ? 480 : 0),
        200,
        1400
      );
      oceanGain.gain.setTargetAtTime(oceanTarget, now, 0.22);
      oceanFilter.frequency.setTargetAtTime(oceanCutoff, now, 0.25);
    }

    // 4) Adaptive Ghibli sustained warm pad (breathes gently + lifts slightly in flight)
    if (padGain && padFilter) {
      const breath = 0.85 + 0.15 * Math.sin(ambientClock * 0.34);
      const flightLift = gliding ? 1.18 : 1.0;
      const targetPadGain = 0.052 * breath * flightLift;
      padGain.gain.setTargetAtTime(targetPadGain, now, 0.5);
      const dynamicCutoff = harmony.padCutoff * (0.9 + 0.18 * Math.sin(ambientClock * 0.23) + altNorm * 0.15);
      padFilter.frequency.setTargetAtTime(dynamicCutoff, now, 0.45);
    }

    // Occasional sparse plucked celesta/harp notes through the 2.4s reverb
    if (!muted && ambientClock >= nextCelestaTime) {
      playAmbientCelestaNote();
      nextCelestaTime = ambientClock + 2.7 + ((celestaStep * 17) % 10) * 0.22;
    }
  }

  // ---- Event SFX ----

  function playCrystal(collectedCount = 1) {
    if (!isReady()) return;
    const idx = clamp((collectedCount | 0) - 1, 0, CRYSTAL_PENTATONIC.length - 1);
    const base = CRYSTAL_PENTATONIC[idx];

    // Radiant ascending bell fundamental + fifth + crystalline octave shimmer
    scheduleTone({
      freq: base,
      type: 'triangle',
      duration: 0.56,
      gain: 0.145,
      attack: 0.006,
      reverbMix: 0.78,
      cutoff: 4200,
    });
    scheduleTone({
      freq: base * 1.5,
      type: 'sine',
      startOffset: 0.035,
      duration: 0.46,
      gain: 0.068,
      attack: 0.008,
      reverbMix: 0.85,
    });
    scheduleTone({
      freq: base * 2.0,
      type: 'sine',
      startOffset: 0.07,
      duration: 0.52,
      gain: 0.075,
      attack: 0.006,
      reverbMix: 0.92,
    });
  }

  function playRingBoost(ringsPassed = 1) {
    if (!isReady()) return;
    const transpose = Math.pow(1.06, clamp((ringsPassed | 0) - 1, 0, 5));

    // Crisp wind boom + resonant low punch
    scheduleTone({
      freq: 145,
      endFreq: 52,
      type: 'sine',
      duration: 0.28,
      gain: 0.16,
      attack: 0.005,
      reverbMix: 0.35,
    });
    scheduleNoiseBurst({
      duration: 0.44,
      filterType: 'bandpass',
      startFreq: 320,
      endFreq: 1900,
      Q: 1.4,
      gain: 0.15,
      attack: 0.012,
      reverbMix: 0.55,
    });

    // Soaring harmonic chord swell
    const chord = [329.63, 493.88, 659.25, 739.99, 987.77];
    for (let i = 0; i < chord.length; i++) {
      scheduleTone({
        freq: chord[i] * transpose,
        type: i < 2 ? 'triangle' : 'sine',
        startOffset: i * 0.024,
        duration: 0.62,
        gain: 0.062,
        attack: 0.014,
        reverbMix: 0.85,
        cutoff: 3800,
      });
    }
  }

  function playJump() {
    if (!isReady()) return;
    scheduleTone({
      freq: 215,
      endFreq: 420,
      type: 'sine',
      duration: 0.15,
      gain: 0.065,
      attack: 0.008,
      reverbMix: 0.4,
    });
    scheduleNoiseBurst({
      duration: 0.12,
      filterType: 'highpass',
      startFreq: 900,
      endFreq: 1800,
      Q: 0.9,
      gain: 0.025,
      attack: 0.008,
      reverbMix: 0.25,
    });
  }

  function playGliderOpen() {
    if (!isReady()) return;
    // Crisp fabric unfurl + gentle upward air billow
    scheduleNoiseBurst({
      duration: 0.26,
      filterType: 'bandpass',
      startFreq: 260,
      endFreq: 780,
      Q: 1.8,
      gain: 0.11,
      attack: 0.01,
      reverbMix: 0.45,
    });
    scheduleTone({
      freq: 293.66,
      endFreq: 440.0,
      type: 'triangle',
      duration: 0.22,
      gain: 0.04,
      attack: 0.012,
      reverbMix: 0.6,
      cutoff: 1600,
    });
  }

  function playCanopyRustle() {
    if (!isReady()) return;
    if (audioTimeSeconds - lastCanopySfxTime < 0.28) return;
    lastCanopySfxTime = audioTimeSeconds;

    scheduleNoiseBurst({
      duration: 0.34,
      filterType: 'bandpass',
      startFreq: 1850,
      endFreq: 1150,
      Q: 1.5,
      gain: 0.085,
      attack: 0.015,
      reverbMix: 0.5,
    });
    scheduleNoiseBurst({
      duration: 0.24,
      startOffset: 0.06,
      filterType: 'highpass',
      startFreq: 2600,
      endFreq: 3400,
      Q: 0.9,
      gain: 0.04,
      attack: 0.012,
      reverbMix: 0.55,
    });
    // Delicate petal/leaf sparkle chime
    const harmony = PRESET_HARMONIES[currentPresetKey];
    const sparkleFreq = harmony.arpScale[celestaStep % harmony.arpScale.length];
    scheduleTone({
      freq: sparkleFreq * 1.5,
      type: 'sine',
      startOffset: 0.02,
      duration: 0.32,
      gain: 0.025,
      attack: 0.006,
      reverbMix: 0.8,
    });
  }

  function playWaterSkim() {
    if (!isReady()) return;
    if (audioTimeSeconds - lastWaterSkimSfxTime < 0.24) return;
    lastWaterSkimSfxTime = audioTimeSeconds;

    scheduleNoiseBurst({
      duration: 0.28,
      filterType: 'bandpass',
      startFreq: 1450,
      endFreq: 2800,
      Q: 1.1,
      gain: 0.065,
      attack: 0.018,
      reverbMix: 0.45,
    });
  }

  function playSkySwitch(presetId) {
    const key = resolvePresetKey(presetId);
    currentPresetKey = key;
    if (!isReady()) return;

    const harmony = PRESET_HARMONIES[key];
    const chord = harmony.switchChord;
    for (let i = 0; i < chord.length; i++) {
      scheduleTone({
        freq: chord[i],
        type: i === 0 ? 'triangle' : 'sine',
        startOffset: i * 0.042,
        duration: 0.72,
        gain: 0.055,
        attack: 0.012,
        reverbMix: 0.88,
        cutoff: 3200,
      });
    }
  }

  function playTick(secondsLeft = 10) {
    if (!isReady()) return;
    const urgent = secondsLeft <= 5;
    scheduleTone({
      freq: urgent ? 987.77 : 740.0,
      endFreq: urgent ? 880.0 : 659.25,
      type: 'triangle',
      duration: 0.075,
      gain: urgent ? 0.088 : 0.058,
      attack: 0.004,
      reverbMix: 0.3,
    });
  }

  function playVictory() {
    if (!isReady()) return;
    const fanfare = [523.25, 659.25, 783.99, 987.77, 1046.5, 1318.51, 1567.98];
    for (let i = 0; i < fanfare.length; i++) {
      const isLast = i === fanfare.length - 1;
      scheduleTone({
        freq: fanfare[i],
        type: i >= 4 ? 'sine' : 'triangle',
        startOffset: i * 0.072,
        duration: isLast ? 1.35 : 0.55,
        gain: isLast ? 0.12 : 0.09,
        attack: 0.01,
        reverbMix: 0.9,
      });
    }
  }

  function playTimeout() {
    if (!isReady()) return;
    const notes = [392.0, 329.63, 293.66, 220.0];
    for (let i = 0; i < notes.length; i++) {
      scheduleTone({
        freq: notes[i],
        type: 'triangle',
        startOffset: i * 0.14,
        duration: 0.58,
        gain: 0.08,
        attack: 0.016,
        reverbMix: 0.75,
        cutoff: 1800,
      });
    }
  }

  function setMuted(next) {
    muted = Boolean(next);
    if (masterGain && ctx && ctx.state === 'running') {
      masterGain.gain.setTargetAtTime(muted ? 0.0 : 0.86, ctx.currentTime, 0.04);
    }
    return muted;
  }

  function toggleMute() {
    return setMuted(!muted);
  }

  function isMuted() {
    return muted;
  }

  function dispose() {
    disposed = true;
    try {
      windSource?.stop();
      flutterSource?.stop();
      oceanSource?.stop();
      for (let i = 0; i < padOscs.length; i++) {
        padOscs[i].stop();
      }
      if (ctx && ctx.state !== 'closed') {
        ctx.close().catch(() => {});
      }
    } catch {
      // Ignore cleanup errors.
    }
    padOscs = [];
    ctx = null;
    initialized = false;
  }

  return {
    unlock,
    update,
    playCrystal,
    playRingBoost,
    playJump,
    playGliderOpen,
    playCanopyRustle,
    playWaterSkim,
    playSkySwitch,
    playTick,
    playVictory,
    playTimeout,
    toggleMute,
    setMuted,
    isMuted,
    dispose,
  };
}
