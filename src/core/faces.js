'use strict';
// Face detection with YuNet (OpenCV Zoo, MIT licence) through onnxruntime-node, on the CPU.
// Input: packed RGB frames. Output: boxes in pixels of the frame given, with a score.
const path = require('path');

const STRIDES = [8, 16, 32];

function defaultModelPath() {
  const p = path.join(__dirname, '..', '..', 'assets', 'models', 'face_detection_yunet_2023mar.onnx');
  return p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

class FaceDetector {
  static async create({ modelPath = defaultModelPath(), threads = 2, scoreThreshold = 0.6, nmsThreshold = 0.3 } = {}) {
    const ort = require('onnxruntime-node');
    const session = await ort.InferenceSession.create(modelPath, {
      intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: 'all', executionMode: 'sequential',
    });
    return new FaceDetector(ort, session, scoreThreshold, nmsThreshold);
  }

  constructor(ort, session, scoreThreshold, nmsThreshold) {
    this.ort = ort; this.session = session; this.scoreThreshold = scoreThreshold; this.nmsThreshold = nmsThreshold;
    this.buf = null; this.bufW = 0; this.bufH = 0;
  }

  /** rgb: Buffer/Uint8Array of w*h*3 bytes. Returns [{x,y,w,h,score,kps:[10]}] in frame pixels. */
  async detect(rgb, w, h) {
    const pw = Math.ceil(w / 32) * 32, ph = Math.ceil(h / 32) * 32;
    if (!this.buf || this.bufW !== pw || this.bufH !== ph) { this.buf = new Float32Array(3 * pw * ph); this.bufW = pw; this.bufH = ph; }
    const t = this.buf, plane = pw * ph;
    t.fill(0);
    // NCHW, BGR order, 0..255 (what OpenCV's blobFromImage gives the model).
    for (let y = 0; y < h; y++) {
      let si = y * w * 3, di = y * pw;
      for (let x = 0; x < w; x++, si += 3, di++) {
        t[di] = rgb[si + 2]; t[plane + di] = rgb[si + 1]; t[2 * plane + di] = rgb[si];
      }
    }
    const out = await this.session.run({ input: new this.ort.Tensor('float32', t, [1, 3, ph, pw]) });
    const faces = [];
    for (const s of STRIDES) {
      const cols = pw / s, rows = ph / s;
      const cls = out['cls_' + s].data, obj = out['obj_' + s].data, box = out['bbox_' + s].data, kps = out['kps_' + s].data;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
          if (score < this.scoreThreshold) continue;
          const cx = (c + box[i * 4]) * s, cy = (r + box[i * 4 + 1]) * s;
          const bw = Math.exp(box[i * 4 + 2]) * s, bh = Math.exp(box[i * 4 + 3]) * s;
          const k = [];
          for (let n = 0; n < 5; n++) k.push((kps[i * 10 + 2 * n] + c) * s, (kps[i * 10 + 2 * n + 1] + r) * s);
          faces.push({ x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh, score, kps: k });
        }
      }
    }
    return nms(faces, this.nmsThreshold)
      .map((f) => clip(f, w, h))
      .filter((f) => f.w > 2 && f.h > 2);
  }

  async release() { try { await this.session.release(); } catch { /* ignore */ } }
}

function iou(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter || 1);
}

function nms(faces, thr) {
  faces.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const f of faces) if (!keep.some((k) => iou(k, f) > thr)) keep.push(f);
  return keep;
}

function clip(f, w, h) {
  const x = Math.max(0, f.x), y = Math.max(0, f.y);
  return { ...f, x, y, w: Math.min(w, f.x + f.w) - x, h: Math.min(h, f.y + f.h) - y };
}

module.exports = { FaceDetector, defaultModelPath, iou };
