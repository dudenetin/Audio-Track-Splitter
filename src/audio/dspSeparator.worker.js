// Web Worker: High-speed STFT + HPSS + Mid-Side + Stationary Noise Floor + Partition-of-Unity Wiener Stem Separator
// Supports 4-stem (+ noise) and 6-stem (+ noise) separation with exact energy conservation.

const FFT_SIZE = 2048;
const HOP_SIZE = 512; // 75% overlap -> exact Hann WOLA constant = 1.5
const NUM_BINS = FFT_SIZE / 2 + 1;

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

function median7(v0, v1, v2, v3, v4, v5, v6) {
  const arr = [v0, v1, v2, v3, v4, v5, v6];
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
    const innerStep = Math.max(1, Math.floor(step / 32));
    for (let i = start; i < end; i += innerStep) {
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

// Estimate stationary room/hiss noise floor per frequency bin using quietest active frames (12th percentile)
function estimateNoiseFloor(magMix, numFrames) {
  const noiseFloor = new Float32Array(NUM_BINS);
  const stride = Math.max(1, Math.floor(numFrames / 160));
  const sampleVals = [];
  for (let k = 0; k < NUM_BINS; k++) {
    sampleVals.length = 0;
    for (let f = 0; f < numFrames; f += stride) {
      const v = magMix[f * NUM_BINS + k];
      if (v > 1e-6) sampleVals.push(v);
    }
    if (sampleVals.length === 0) {
      noiseFloor[k] = 0;
    } else {
      sampleVals.sort((a, b) => a - b);
      const pIdx = Math.min(sampleVals.length - 1, Math.floor(sampleVals.length * 0.14));
      noiseFloor[k] = sampleVals[pIdx];
    }
  }
  return noiseFloor;
}

self.onmessage = (event) => {
  try {
    const { left: inL, right: inR, sampleRate, stemCount = 4 } = event.data;
    const use6Stems = stemCount === 6;
    const stemKeys = use6Stems
      ? ['vocals', 'drums', 'bass', 'piano', 'guitar', 'other', 'noise']
      : ['vocals', 'drums', 'bass', 'other', 'noise'];

    const length = inL.length;
    const numFrames = Math.max(1, Math.ceil((length - FFT_SIZE) / HOP_SIZE) + 1);
    const paddedLen = (numFrames - 1) * HOP_SIZE + FFT_SIZE;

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
        self.postMessage({
          type: 'progress',
          progress: 0.05 + 0.32 * (f / numFrames),
          phase: 'Analyzing audio spectrum (STFT)',
        });
      }
    }

    const noiseFloor = estimateNoiseFloor(magMix, numFrames);

    const binHz = sampleRate / FFT_SIZE;
    const bassBand = new Float32Array(NUM_BINS);
    const vocalBand = new Float32Array(NUM_BINS);
    const drumBandBoost = new Float32Array(NUM_BINS);
    const pianoBand = new Float32Array(NUM_BINS);
    const guitarBand = new Float32Array(NUM_BINS);
    const rumbleHissBand = new Float32Array(NUM_BINS);

    for (let k = 0; k < NUM_BINS; k++) {
      const hz = k * binHz;
      bassBand[k] = smoothRaise(hz, 32, 55) * (1 - smoothRaise(hz, 125, 245));
      vocalBand[k] = smoothRaise(hz, 130, 270) * (1 - smoothRaise(hz, 5400, 9400));
      const kickW = smoothRaise(hz, 38, 60) * (1 - smoothRaise(hz, 95, 165));
      const hatW = smoothRaise(hz, 5800, 9500) * (1 - smoothRaise(hz, 14500, 18500));
      drumBandBoost[k] = Math.min(1.4, 0.72 + kickW * 0.45 + hatW * 0.55);

      pianoBand[k] = smoothRaise(hz, 180, 320) * (1 - smoothRaise(hz, 2400, 4200));
      guitarBand[k] = smoothRaise(hz, 550, 1100) * (1 - smoothRaise(hz, 6500, 10500));

      // Sub-sonic rumble (<45 Hz) + ultrasonic hiss (>15.5 kHz) belong in Noise / Ambience
      const subRumble = 1 - smoothRaise(hz, 28, 52);
      const topHiss = smoothRaise(hz, 14800, 17500);
      rumbleHissBand[k] = Math.max(subRumble, topHiss);
    }

    const outputs = {};
    const masks = {};
    for (const key of stemKeys) {
      outputs[key] = {
        left: new Float32Array(paddedLen),
        right: new Float32Array(paddedLen),
      };
      masks[key] = new Float32Array(NUM_BINS);
    }

    const tRe = new Float32Array(FFT_SIZE);
    const tIm = new Float32Array(FFT_SIZE);
    const overlapNorm = 1 / 1.5;

    const synthStemFrame = (frameStart, mask, base, outL, outR) => {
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

        // Stationary noise ratio + rumble/hiss isolation
        const nf = noiseFloor[k] * 1.15;
        const statNoiseRatio = nf > EPS ? Math.min(0.95, Math.pow(nf / (mTot + EPS), 2)) : 0;
        const noiseWeight = Math.min(0.96, Math.max(rumbleHissBand[k] * 0.9, statNoiseRatio * 0.85));
        const cleanSignalWeight = 1 - noiseWeight;

        const hMed = median5(
          magMix[fM2 + k],
          magMix[fM1 + k],
          mTot,
          magMix[fP1 + k],
          magMix[fP2 + k]
        );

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

        const mm2 = mm * mm;
        const ms2 = ms * ms;
        const centerDominance = mm2 / (mm2 + ms2 * 1.65 + EPS);
        const wideStereo = 1 - centerDominance;

        const rawBass = bassBand[k] * (0.4 + 0.6 * harmRatio) * (0.35 + 0.65 * centerDominance);
        const rawDrums = percRatio * drumBandBoost[k] * (k * binHz < 140 ? 1.15 : 1.0);
        const rawVocals = vocalBand[k] * Math.pow(centerDominance, 1.45) * (0.35 + 0.65 * harmRatio);

        masks.noise[k] = noiseWeight;

        if (!use6Stems) {
          const rawOther = Math.max(
            0.02,
            (wideStereo * (0.55 + 0.45 * harmRatio) + 0.28 * harmRatio * (1 - bassBand[k])) *
              (1 - 0.45 * rawDrums)
          );
          const sV = rawVocals * rawVocals;
          const sD = rawDrums * rawDrums;
          const sB = rawBass * rawBass;
          const sO = rawOther * rawOther;
          const norm = cleanSignalWeight / (sV + sD + sB + sO + EPS);
          masks.vocals[k] = sV * norm;
          masks.drums[k] = sD * norm;
          masks.bass[k] = sB * norm;
          masks.other[k] = sO * norm;
        } else {
          const prevMag = magMix[fM1 + k];
          const onsetFactor = Math.max(0, Math.min(1, (mTot - prevMag) / (mTot + EPS)));
          const instrBase = Math.max(
            0.02,
            (wideStereo * (0.6 + 0.4 * harmRatio) + 0.26 * harmRatio * (1 - bassBand[k])) *
              (1 - 0.4 * rawDrums)
          );

          const rawPiano = instrBase * pianoBand[k] * (0.55 + 0.45 * harmRatio) * (0.65 + 0.35 * (1 - wideStereo * 0.4));
          const rawGuitar = instrBase * guitarBand[k] * (0.45 + 0.55 * wideStereo) * (0.65 + 0.35 * onsetFactor);
          const rawOther = Math.max(
            0.015,
            instrBase * (0.42 + 0.58 * wideStereo) * (1 - 0.45 * pianoBand[k]) * (1 - 0.35 * onsetFactor)
          );

          const sV = rawVocals * rawVocals;
          const sD = rawDrums * rawDrums;
          const sB = rawBass * rawBass;
          const sP = rawPiano * rawPiano;
          const sG = rawGuitar * rawGuitar;
          const sO = rawOther * rawOther;
          const norm = cleanSignalWeight / (sV + sD + sB + sP + sG + sO + EPS);

          masks.vocals[k] = sV * norm;
          masks.drums[k] = sD * norm;
          masks.bass[k] = sB * norm;
          masks.piano[k] = sP * norm;
          masks.guitar[k] = sG * norm;
          masks.other[k] = sO * norm;
        }
      }

      const frameStart = f * HOP_SIZE;
      for (const key of stemKeys) {
        synthStemFrame(frameStart, masks[key], f0, outputs[key].left, outputs[key].right);
      }

      if (f % 350 === 0) {
        self.postMessage({
          type: 'progress',
          progress: 0.38 + 0.57 * (f / numFrames),
          phase: use6Stems
            ? 'Separating 6 stems + isolating room noise'
            : 'Separating 4 stems + isolating room noise',
        });
      }
    }

    const stems = {};
    const peaks = {};
    const transferables = [];

    for (const key of stemKeys) {
      const l = outputs[key].left.slice(0, length);
      const r = outputs[key].right.slice(0, length);
      const pk = buildPeaks(l, r);
      stems[key] = { left: l, right: r };
      peaks[key] = pk;
      transferables.push(l.buffer, r.buffer, pk.buffer);
    }

    self.postMessage({ type: 'progress', progress: 1, phase: 'Finalizing studio stems' });
    self.postMessage({ type: 'complete', stems, peaks }, transferables);
  } catch (err) {
    self.postMessage({ type: 'error', error: err.message || 'DSP stem separation failed.' });
  }
};
