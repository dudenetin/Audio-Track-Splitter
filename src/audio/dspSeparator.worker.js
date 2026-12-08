// Web Worker: High-speed STFT + HPSS + Mid-Side + Partition-of-Unity Wiener 4-Stem Separator
// Separates stereo PCM into: vocals, drums, bass, other (preserving total mix energy cleanly)

const FFT_SIZE = 2048;
const HOP_SIZE = 512; // 75% overlap -> exact Hann WOLA constant = 1.5
const NUM_BINS = FFT_SIZE / 2 + 1;

// Precompute FFT tables & periodic Hann window
const hann = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / FFT_SIZE));
}

const bitRev = new Uint16Array(FFT_SIZE);
const halfBits = Math.log2(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  let x = i;
  let r = 0;
  for (let b = 0; b < halfBits; b++) {
    r = (r << 1) | (x & 1);
    x >>= 1;
  }
  bitRev[i] = r;
}

const cosTab = new Float32Array(FFT_SIZE / 2);
const sinTab = new Float32Array(FFT_SIZE / 2);
for (let i = 0; i < FFT_SIZE / 2; i++) {
  const angle = (-2 * Math.PI * i) / FFT_SIZE;
  cosTab[i] = Math.cos(angle);
  sinTab[i] = Math.sin(angle);
}

function fftInPlace(re, im, inverse = false) {
  for (let i = 0; i < FFT_SIZE; i++) {
    const j = bitRev[i];
    if (j > i) {
      let tmp = re[i];
      re[i] = re[j];
      re[j] = tmp;
      tmp = im[i];
      im[i] = im[j];
      im[j] = tmp;
    }
  }

  for (let len = 2; len <= FFT_SIZE; len <<= 1) {
    const half = len >> 1;
    const step = FFT_SIZE / len;
    for (let i = 0; i < FFT_SIZE; i += len) {
      for (let k = 0; k < half; k++) {
        const idx = k * step;
        const wr = cosTab[idx];
        const wi = inverse ? -sinTab[idx] : sinTab[idx];
        const even = i + k;
        const odd = even + half;
        const tr = wr * re[odd] - wi * im[odd];
        const ti = wr * im[odd] + wi * re[odd];
        re[odd] = re[even] - tr;
        im[odd] = im[even] - ti;
        re[even] += tr;
        im[even] += ti;
      }
    }
  }

  if (inverse) {
    const invN = 1 / FFT_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

// Fast 5-element median using sorting network (zero allocations)
function median5(a, b, c, d, e) {
  let t;
  if (a > b) { t = a; a = b; b = t; }
  if (c > d) { t = c; c = d; d = t; }
  if (a > c) { t = a; a = c; c = t; t = b; b = d; d = t; }
  if (b > e) { t = b; b = e; e = t; }
  if (b > c) { t = b; b = c; c = t; }
  if (c > e) { t = c; c = e; e = t; }
  return c;
}

// Fast 7-element median approximation via 2-stage median-of-3 + 5-tap
function median7(v0, v1, v2, v3, v4, v5, v6) {
  const arr = [v0, v1, v2, v3, v4, v5, v6];
  // Insertion sort on 7 primitives is ~15 ops and branch-friendly
  for (let i = 1; i < 7; i++) {
    const key = arr[i];
    let j = i - 1;
    while (j >= 0 && arr[j] > key) {
      arr[j + 1] = arr[j];
      j--;
    }
    arr[j + 1] = key;
  }
  return arr[3];
}

function buildPeaks(left, right, numBuckets = 900) {
  const peaks = new Float32Array(numBuckets);
  const step = Math.max(1, Math.floor(left.length / numBuckets));
  for (let b = 0; b < numBuckets; b++) {
    const start = b * step;
    const end = Math.min(left.length, start + step);
    let maxVal = 0;
    for (let i = start; i < end; i += Math.max(1, Math.floor(step / 32))) {
      const amp = Math.max(Math.abs(left[i]), Math.abs(right[i]));
      if (amp > maxVal) maxVal = amp;
    }
    peaks[b] = Math.min(1, maxVal);
  }
  return peaks;
}

function smoothRaise(x, low, high) {
  if (x <= low) return 0;
  if (x >= high) return 1;
  const t = (x - low) / (high - low);
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

self.onmessage = (event) => {
  try {
    const { left: inL, right: inR, sampleRate } = event.data;
    const length = inL.length;
    const numFrames = Math.max(1, Math.ceil((length - FFT_SIZE) / HOP_SIZE) + 1);
    const paddedLen = (numFrames - 1) * HOP_SIZE + FFT_SIZE;

    // 1. Forward STFT pass: compute Mid/Side magnitudes & store complex L/R spectra
    const specLRe = new Float32Array(numFrames * NUM_BINS);
    const specLIm = new Float32Array(numFrames * NUM_BINS);
    const specRRe = new Float32Array(numFrames * NUM_BINS);
    const specRIm = new Float32Array(numFrames * NUM_BINS);
    const magMix = new Float32Array(numFrames * NUM_BINS);
    const magMid = new Float32Array(numFrames * NUM_BINS);
    const magSide = new Float32Array(numFrames * NUM_BINS);

    const bufLRe = new Float32Array(FFT_SIZE);
    const bufLIm = new Float32Array(FFT_SIZE);
    const bufRRe = new Float32Array(FFT_SIZE);
    const bufRIm = new Float32Array(FFT_SIZE);

    for (let f = 0; f < numFrames; f++) {
      const start = f * HOP_SIZE;
      for (let i = 0; i < FFT_SIZE; i++) {
        const idx = start + i;
        const w = hann[i];
        bufLRe[i] = idx < length ? inL[idx] * w : 0;
        bufLIm[i] = 0;
        bufRRe[i] = idx < length ? inR[idx] * w : 0;
        bufRIm[i] = 0;
      }

      fftInPlace(bufLRe, bufLIm, false);
      fftInPlace(bufRRe, bufRIm, false);

      const base = f * NUM_BINS;
      for (let k = 0; k < NUM_BINS; k++) {
        const lr = bufLRe[k];
        const li = bufLIm[k];
        const rr = bufRRe[k];
        const ri = bufRIm[k];

        specLRe[base + k] = lr;
        specLIm[base + k] = li;
        specRRe[base + k] = rr;
        specRIm[base + k] = ri;

        const mr = 0.5 * (lr + rr);
        const mi = 0.5 * (li + ri);
        const sr = 0.5 * (lr - rr);
        const si = 0.5 * (li - ri);

        const mm = Math.hypot(mr, mi);
        const ms = Math.hypot(sr, si);
        magMid[base + k] = mm;
        magSide[base + k] = ms;
        magMix[base + k] = mm + ms;
      }

      if (f % 400 === 0) {
        self.postMessage({ type: 'progress', progress: 0.05 + 0.35 * (f / numFrames), phase: 'Analyzing spectrum (STFT)' });
      }
    }

    // Precompute frequency band weights per bin
    const binHz = sampleRate / FFT_SIZE;
    const bassBand = new Float32Array(NUM_BINS);
    const vocalBand = new Float32Array(NUM_BINS);
    const drumBandBoost = new Float32Array(NUM_BINS);

    for (let k = 0; k < NUM_BINS; k++) {
      const hz = k * binHz;
      // Bass fundamental + low harmonic region (<230 Hz)
      bassBand[k] = 1 - smoothRaise(hz, 125, 245);
      // Vocal presence & core formants (170 Hz - 7.5 kHz)
      vocalBand[k] = smoothRaise(hz, 145, 290) * (1 - smoothRaise(hz, 5200, 9200));
      // Drums: kick (<150 Hz), snare body/crack (1.5-5 kHz), hi-hats (>6.5 kHz)
      const kickW = 1 - smoothRaise(hz, 95, 165);
      const hatW = smoothRaise(hz, 5800, 9500);
      drumBandBoost[k] = Math.min(1.4, 0.72 + kickW * 0.45 + hatW * 0.55);
    }

    // Allocate 4 output stem buffers
    const outVocalsL = new Float32Array(paddedLen);
    const outVocalsR = new Float32Array(paddedLen);
    const outDrumsL = new Float32Array(paddedLen);
    const outDrumsR = new Float32Array(paddedLen);
    const outBassL = new Float32Array(paddedLen);
    const outBassR = new Float32Array(paddedLen);
    const outOtherL = new Float32Array(paddedLen);
    const outOtherR = new Float32Array(paddedLen);

    const wV = new Float32Array(NUM_BINS);
    const wD = new Float32Array(NUM_BINS);
    const wB = new Float32Array(NUM_BINS);
    const wO = new Float32Array(NUM_BINS);

    const tRe = new Float32Array(FFT_SIZE);
    const tIm = new Float32Array(FFT_SIZE);

    const overlapNorm = 1 / 1.5;

    // Helper: Reconstruct stereo stem for one frame using a real-valued spectral mask
    const synthStemFrame = (frameStart, mask, base, outL, outR) => {
      // Left channel
      for (let k = 0; k < NUM_BINS; k++) {
        const m = mask[k];
        tRe[k] = specLRe[base + k] * m;
        tIm[k] = specLIm[base + k] * m;
      }
      for (let k = 1; k < NUM_BINS - 1; k++) {
        tRe[FFT_SIZE - k] = tRe[k];
        tIm[FFT_SIZE - k] = -tIm[k];
      }
      tIm[0] = 0;
      tIm[NUM_BINS - 1] = 0;
      fftInPlace(tRe, tIm, true);
      for (let i = 0; i < FFT_SIZE; i++) {
        outL[frameStart + i] += tRe[i] * hann[i] * overlapNorm;
      }

      // Right channel
      for (let k = 0; k < NUM_BINS; k++) {
        const m = mask[k];
        tRe[k] = specRRe[base + k] * m;
        tIm[k] = specRIm[base + k] * m;
      }
      for (let k = 1; k < NUM_BINS - 1; k++) {
        tRe[FFT_SIZE - k] = tRe[k];
        tIm[FFT_SIZE - k] = -tIm[k];
      }
      tIm[0] = 0;
      tIm[NUM_BINS - 1] = 0;
      fftInPlace(tRe, tIm, true);
      for (let i = 0; i < FFT_SIZE; i++) {
        outR[frameStart + i] += tRe[i] * hann[i] * overlapNorm;
      }
    };

    // 2. HPSS + Mid-Side + Partition-of-Unity Wiener Masking + iSTFT synthesis
    const EPS = 1e-8;
    for (let f = 0; f < numFrames; f++) {
      const fM2 = Math.max(0, f - 2) * NUM_BINS;
      const fM1 = Math.max(0, f - 1) * NUM_BINS;
      const f0 = f * NUM_BINS;
      const fP1 = Math.min(numFrames - 1, f + 1) * NUM_BINS;
      const fP2 = Math.min(numFrames - 1, f + 2) * NUM_BINS;

      for (let k = 0; k < NUM_BINS; k++) {
        const mm = magMid[f0 + k];
        const ms = magSide[f0 + k];
        const mTot = magMix[f0 + k];

        // Temporal harmonic continuity (median over 5 frames, stride 2 -> ~90 ms)
        const hMed = median5(
          magMix[fM2 + k],
          magMix[fM1 + k],
          mTot,
          magMix[fP1 + k],
          magMix[fP2 + k]
        );

        // Spectral percussive broadband energy (median over 7 frequency bins)
        const kM3 = Math.max(0, k - 3);
        const kM2 = Math.max(0, k - 2);
        const kM1 = Math.max(0, k - 1);
        const kP1 = Math.min(NUM_BINS - 1, k + 1);
        const kP2 = Math.min(NUM_BINS - 1, k + 2);
        const kP3 = Math.min(NUM_BINS - 1, k + 3);
        const pMed = median7(
          magMix[f0 + kM3],
          magMix[f0 + kM2],
          magMix[f0 + kM1],
          mTot,
          magMix[f0 + kP1],
          magMix[f0 + kP2],
          magMix[f0 + kP3]
        );

        const h2 = hMed * hMed;
        const p2 = pMed * pMed;
        const hpSum = h2 + p2 + EPS;
        const harmRatio = h2 / hpSum;
        const percRatio = p2 / hpSum;

        // Stereo center dominance (vocals & bass are typically center-weighted)
        const mm2 = mm * mm;
        const ms2 = ms * ms;
        const centerDominance = mm2 / (mm2 + ms2 * 1.65 + EPS);

        // Compute raw affinities for each stem
        const rawBass = bassBand[k] * (0.4 + 0.6 * harmRatio) * (0.35 + 0.65 * centerDominance);
        const rawDrums = percRatio * drumBandBoost[k] * (k * binHz < 140 ? 1.15 : 1.0);
        const rawVocals = vocalBand[k] * Math.pow(centerDominance, 1.45) * (0.35 + 0.65 * harmRatio);

        // Residual instruments (wide stereo chords/guitars/synths + non-vocal mid harmonics)
        const wideStereo = 1 - centerDominance;
        const rawOther = Math.max(
          0.02,
          (wideStereo * (0.55 + 0.45 * harmRatio) + 0.28 * harmRatio * (1 - bassBand[k])) *
            (1 - 0.45 * rawDrums)
        );

        // Soft power scaling for cleaner stem isolation while conserving sum == 1.0
        const sV = rawVocals * rawVocals;
        const sD = rawDrums * rawDrums;
        const sB = rawBass * rawBass;
        const sO = rawOther * rawOther;
        const norm = 1 / (sV + sD + sB + sO + EPS);

        wV[k] = sV * norm;
        wD[k] = sD * norm;
        wB[k] = sB * norm;
        wO[k] = sO * norm;
      }

      const frameStart = f * HOP_SIZE;
      synthStemFrame(frameStart, wV, f0, outVocalsL, outVocalsR);
      synthStemFrame(frameStart, wD, f0, outDrumsL, outDrumsR);
      synthStemFrame(frameStart, wB, f0, outBassL, outBassR);
      synthStemFrame(frameStart, wO, f0, outOtherL, outOtherR);

      if (f % 350 === 0) {
        self.postMessage({ type: 'progress', progress: 0.4 + 0.55 * (f / numFrames), phase: 'Separating stems (HPSS + Wiener)' });
      }
    }

    // Trim back to original sample length
    const vocalsL = outVocalsL.slice(0, length);
    const vocalsR = outVocalsR.slice(0, length);
    const drumsL = outDrumsL.slice(0, length);
    const drumsR = outDrumsR.slice(0, length);
    const bassL = outBassL.slice(0, length);
    const bassR = outBassR.slice(0, length);
    const otherL = outOtherL.slice(0, length);
    const otherR = outOtherR.slice(0, length);

    const peaks = {
      vocals: buildPeaks(vocalsL, vocalsR),
      drums: buildPeaks(drumsL, drumsR),
      bass: buildPeaks(bassL, bassR),
      other: buildPeaks(otherL, otherR),
    };

    self.postMessage({ type: 'progress', progress: 1, phase: 'Finalizing waveforms' });
    self.postMessage(
      {
        type: 'complete',
        stems: {
          vocals: { left: vocalsL, right: vocalsR },
          drums: { left: drumsL, right: drumsR },
          bass: { left: bassL, right: bassR },
          other: { left: otherL, right: otherR },
        },
        peaks,
      },
      [
        vocalsL.buffer,
        vocalsR.buffer,
        drumsL.buffer,
        drumsR.buffer,
        bassL.buffer,
        bassR.buffer,
        otherL.buffer,
        otherR.buffer,
        peaks.vocals.buffer,
        peaks.drums.buffer,
        peaks.bass.buffer,
        peaks.other.buffer,
      ]
    );
  } catch (err) {
    self.postMessage({ type: 'error', error: err.message || 'DSP stem separation failed.' });
  }
};
