/**
 * Webcam Physiology & Face/Gaze/Emotion Estimator for ChromeEEG.
 *
 * Runs on an offscreen <video> + <canvas> in the persistent ble-bridge tab:
 * 1. Remote PPG (rPPG) Heart Rate (BPM):
 *    - Extracts mean R, G, B from the forehead/cheek ROI at ~30 fps
 *    - Uses the POS (Plane-Orthogonal-to-Skin) projection + Hann-windowed FFT
 *      with quadratic peak interpolation in 0.75–3.0 Hz (45–180 BPM)
 * 2. Face Tracking:
 *    - Uses Chrome's native FaceDetector API when available, with a YCbCr
 *      skin-tone bounding-box fallback
 * 3. Gaze Detection:
 *    - Locates the dark iris/pupil centroid inside the left & right eye ROIs
 *      to estimate normalized gazeX / gazeY (-1 to +1)
 * 4. Emotion Detection:
 *    - Estimates basic expression (neutral, happy, surprised, focused) from
 *      mouth/eye contrast and aspect heuristics
 */

import { fftInPlace } from '../dsp/physiologyEngine.js';

export function estimateRppgHeartRate(rgbBuffer, fps = 30) {
  const n = rgbBuffer.length;
  if (n < 90) return { bpm: 0, confidence: 0 };

  // Measure actual fps if timestamps are present
  let effectiveFps = fps;
  if (rgbBuffer[0].tMs != null && rgbBuffer[n - 1].tMs != null) {
    const dtSec = (rgbBuffer[n - 1].tMs - rgbBuffer[0].tMs) / 1000;
    if (dtSec > 1.0) effectiveFps = (n - 1) / dtSec;
  }

  let meanR = 0;
  let meanG = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanR += rgbBuffer[i].r;
    meanG += rgbBuffer[i].g;
    meanB += rgbBuffer[i].b;
  }
  meanR = meanR / n || 1;
  meanG = meanG / n || 1;
  meanB = meanB / n || 1;

  const s1 = new Float64Array(n);
  const s2 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const rn = rgbBuffer[i].r / meanR - 1;
    const gn = rgbBuffer[i].g / meanG - 1;
    const bn = rgbBuffer[i].b / meanB - 1;
    s1[i] = gn - bn;
    s2[i] = gn + bn - 2 * rn;
  }

  let std1 = 0;
  let std2 = 0;
  for (let i = 0; i < n; i++) {
    std1 += s1[i] * s1[i];
    std2 += s2[i] * s2[i];
  }
  std1 = Math.sqrt(std1 / n);
  std2 = Math.sqrt(std2 / n) || 1e-6;
  const alpha = std1 / std2;

  const fftSize = 256;
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const start = Math.max(0, n - fftSize);
  const count = Math.min(n, fftSize);
  for (let i = 0; i < count; i++) {
    const idx = start + i;
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (count - 1)));
    re[i] = (s1[idx] + alpha * s2[idx]) * hann;
  }

  fftInPlace(re, im);

  const binHz = effectiveFps / fftSize;
  const minBin = Math.max(1, Math.floor(0.75 / binHz)); // 45 BPM
  const maxBin = Math.min(fftSize / 2 - 1, Math.ceil(3.0 / binHz)); // 180 BPM

  const power = new Float64Array(maxBin + 2);
  let peakBin = minBin;
  let peakPower = 0;
  let totalPower = 1e-9;
  for (let k = minBin; k <= maxBin; k++) {
    const p = re[k] * re[k] + im[k] * im[k];
    power[k] = p;
    totalPower += p;
    if (p > peakPower) {
      peakPower = p;
      peakBin = k;
    }
  }

  // Quadratic (parabolic) peak interpolation for sub-bin BPM precision
  let interpBin = peakBin;
  if (peakBin > minBin && peakBin < maxBin) {
    const pL = Math.sqrt(power[peakBin - 1]);
    const pC = Math.sqrt(power[peakBin]);
    const pR = Math.sqrt(power[peakBin + 1]);
    const denom = pL - 2 * pC + pR;
    if (Math.abs(denom) > 1e-12) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (pL - pR)) / denom));
      interpBin = peakBin + delta;
    }
  }

  const bpm = interpBin * binHz * 60;
  const confidence = Math.min(1, peakPower / totalPower);
  return {
    bpm: Number(bpm.toFixed(1)),
    confidence: Number(confidence.toFixed(2)),
  };
}

function detectSkinBox(rgba, w, h) {
  let minX = w;
  let maxX = 0;
  let minY = h;
  let maxY = 0;
  let count = 0;
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const idx = (y * w + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      // YCbCr skin-tone threshold
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 && r > 60) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        count++;
      }
    }
  }
  if (count < 40) return null;
  const bw = Math.max(16, maxX - minX);
  const bh = Math.max(16, maxY - minY);
  return { x: minX, y: minY, width: bw, height: bh };
}

function estimateEyeGaze(ctx, rx, ry, rw, rh) {
  const data = ctx.getImageData(rx, ry, rw, rh).data;
  let sumWeight = 0;
  let wx = 0;
  let wy = 0;
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const i = (y * rw + x) * 4;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      // Dark pixels (iris/pupil) get higher weight
      const dark = Math.max(0, 140 - lum);
      const weight = dark * dark;
      sumWeight += weight;
      wx += x * weight;
      wy += y * weight;
    }
  }
  if (sumWeight < 1e-3) return { gx: 0, gy: 0 };
  const cx = wx / sumWeight / rw;
  const cy = wy / sumWeight / rh;
  return {
    gx: Math.max(-1, Math.min(1, (cx - 0.5) * 2.5)),
    gy: Math.max(-1, Math.min(1, (cy - 0.5) * 2.5)),
  };
}

export class WebcamPhysioEngine {
  constructor() {
    this.stream = null;
    this.video = null;
    this.canvas = null;
    this.ctx = null;
    this.timer = null;
    this.faceDetector =
      typeof window !== 'undefined' && 'FaceDetector' in window
        ? new window.FaceDetector({ fastMode: true, maxDetectedFaces: 1 })
        : null;
    this.rgbBuffer = [];
    this.maxRgbBuffer = 300; // 10 s @ 30 fps
    this.snapshot = {
      webcamReady: false,
      faceDetected: false,
      faceBox: null,
      gazeX: 0,
      gazeY: 0,
      emotion: 'neutral',
      emotionConfidence: 0,
      webcamHrBpm: 0,
      webcamHrConfidence: 0,
    };
  }

  async start() {
    if (this.stream) return true;
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 320, height: 240, frameRate: { ideal: 30 } },
      audio: false,
    });
    this.video = document.createElement('video');
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();

    this.canvas = document.createElement('canvas');
    this.canvas.width = 160;
    this.canvas.height = 120;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.snapshot.webcamReady = true;

    this.timer = setInterval(() => {
      this._processFrame().catch(() => {});
    }, 33);
    return true;
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.rgbBuffer = [];
    this.snapshot.webcamReady = false;
  }

  getSnapshot() {
    return { ...this.snapshot };
  }

  async _processFrame() {
    if (!this.video || this.video.readyState < 2 || !this.ctx) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.ctx.drawImage(this.video, 0, 0, w, h);

    let box = null;
    let faceDetected = false;
    let landmarks = null;

    if (this.faceDetector) {
      try {
        const faces = await this.faceDetector.detect(this.canvas);
        if (faces && faces.length > 0) {
          faceDetected = true;
          box = faces[0].boundingBox;
          landmarks = faces[0].landmarks || null;
        }
      } catch {
        // Fallback to skin-tone detector
      }
    }

    if (!box) {
      const fullImg = this.ctx.getImageData(0, 0, w, h).data;
      const skinBox = detectSkinBox(fullImg, w, h);
      if (skinBox) {
        box = skinBox;
        faceDetected = true;
      } else {
        box = { x: w * 0.3, y: h * 0.2, width: w * 0.4, height: h * 0.55 };
      }
    }

    // Extract forehead/cheek ROI for rPPG
    const rx = Math.max(0, Math.floor(box.x + box.width * 0.25));
    const ry = Math.max(0, Math.floor(box.y + box.height * 0.12));
    const rw = Math.max(4, Math.min(w - rx, Math.floor(box.width * 0.5)));
    const rh = Math.max(4, Math.min(h - ry, Math.floor(box.height * 0.25)));

    const img = this.ctx.getImageData(rx, ry, rw, rh).data;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    const pxCount = img.length / 4;
    for (let i = 0; i < img.length; i += 4) {
      sumR += img[i];
      sumG += img[i + 1];
      sumB += img[i + 2];
    }
    this.rgbBuffer.push({
      tMs: performance.now(),
      r: sumR / pxCount,
      g: sumG / pxCount,
      b: sumB / pxCount,
    });
    if (this.rgbBuffer.length > this.maxRgbBuffer) {
      this.rgbBuffer.shift();
    }

    const { bpm, confidence } = estimateRppgHeartRate(this.rgbBuffer, 30);

    // Gaze estimation from left/right eye ROIs
    const eyeY = Math.max(0, Math.floor(box.y + box.height * 0.26));
    const eyeH = Math.max(4, Math.min(h - eyeY, Math.floor(box.height * 0.18)));
    const lEyeX = Math.max(0, Math.floor(box.x + box.width * 0.18));
    const rEyeX = Math.max(0, Math.floor(box.x + box.width * 0.56));
    const eyeW = Math.max(4, Math.min(w - rEyeX, Math.floor(box.width * 0.24)));

    const leftGaze = estimateEyeGaze(this.ctx, lEyeX, eyeY, eyeW, eyeH);
    const rightGaze = estimateEyeGaze(this.ctx, rEyeX, eyeY, eyeW, eyeH);
    const gazeX = Number(((leftGaze.gx + rightGaze.gx) / 2).toFixed(2));
    const gazeY = Number(((leftGaze.gy + rightGaze.gy) / 2).toFixed(2));

    // Emotion estimation from mouth ROI contrast & horizontal vs vertical spread
    const mx = Math.max(0, Math.floor(box.x + box.width * 0.28));
    const my = Math.max(0, Math.floor(box.y + box.height * 0.65));
    const mw = Math.max(6, Math.min(w - mx, Math.floor(box.width * 0.44)));
    const mh = Math.max(6, Math.min(h - my, Math.floor(box.height * 0.22)));
    const mouthData = this.ctx.getImageData(mx, my, mw, mh).data;

    let mouthEdge = 0;
    let mouthDarkCount = 0;
    for (let y = 1; y < mh; y++) {
      for (let x = 1; x < mw; x++) {
        const i = (y * mw + x) * 4;
        const iLeft = (y * mw + (x - 1)) * 4;
        const lum = 0.299 * mouthData[i] + 0.587 * mouthData[i + 1] + 0.114 * mouthData[i + 2];
        const lumL = 0.299 * mouthData[iLeft] + 0.587 * mouthData[iLeft + 1] + 0.114 * mouthData[iLeft + 2];
        mouthEdge += Math.abs(lum - lumL);
        if (lum < 85) mouthDarkCount++;
      }
    }
    const normEdge = mouthEdge / (mw * mh);
    const darkFrac = mouthDarkCount / (mw * mh);

    let emotion = 'neutral';
    let emotionConfidence = 0.55;
    if (darkFrac > 0.28) {
      emotion = 'surprised';
      emotionConfidence = Math.min(0.95, 0.55 + darkFrac);
    } else if (normEdge > 11.5) {
      emotion = 'happy';
      emotionConfidence = Math.min(0.95, 0.5 + (normEdge - 11.5) * 0.05);
    } else if (landmarks && landmarks.length >= 3 && Math.abs(gazeX) < 0.25) {
      emotion = 'focused';
      emotionConfidence = 0.7;
    }

    this.snapshot = {
      webcamReady: true,
      faceDetected,
      faceBox: {
        x: Number((box.x / w).toFixed(3)),
        y: Number((box.y / h).toFixed(3)),
        width: Number((box.width / w).toFixed(3)),
        height: Number((box.height / h).toFixed(3)),
      },
      gazeX,
      gazeY,
      emotion,
      emotionConfidence: Number(emotionConfidence.toFixed(2)),
      webcamHrBpm: bpm,
      webcamHrConfidence: confidence,
    };
  }
}
