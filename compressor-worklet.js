class TabLimiterProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.params = {
      threshold: -24,
      ratio: 4,
      attack: 0.012,
      sustain: 0.25,
      makeupGain: 0
    };
    this.envelope = 0;
    this.smoothedGain = 1;
    this.reductionDb = 0;
    this.avgProcessMs = 0;
    this.avgIntervalMs = 0;
    this.cpuLoadPct = 0;
    this.lateCallbacks = 0;
    this.overruns = 0;
    this.callbackCount = 0;
    this.lastStartMs = 0;
    this.statsDecimation = 0;
    this.perfSmoothing = 0.92;
    this.port.onmessage = (event) => this.handleMessage(event.data);
  }

  handleMessage(message) {
    if (!message || typeof message !== "object") {
      return;
    }
    if (message.type !== "params" || !message.params || typeof message.params !== "object") {
      return;
    }

    const next = message.params;
    if (typeof next.threshold === "number") {
      this.params.threshold = clamp(next.threshold, -72, 0);
    }
    if (typeof next.ratio === "number") {
      this.params.ratio = clamp(next.ratio, 1, 20);
    }
    if (typeof next.attack === "number") {
      this.params.attack = clamp(next.attack, 0.001, 0.2);
    }
    if (typeof next.sustain === "number") {
      this.params.sustain = clamp(next.sustain, 0.02, 1.5);
    }
    if (typeof next.makeupGain === "number") {
      this.params.makeupGain = clamp(next.makeupGain, -12, 24);
    }
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) {
      return true;
    }

    const output0 = output[0];
    const output1 = output.length > 1 ? output[1] : null;
    if (!input || input.length === 0 || !input[0]) {
      for (let i = 0; i < output0.length; i += 1) {
        output0[i] = 0;
        if (output1) {
          output1[i] = 0;
        }
      }
      return true;
    }

    const startMs = nowMs();
    const input0 = input[0];
    const input1 = input.length > 1 ? input[1] : null;
    const frameCount = output0.length;
    const expectedMs = (frameCount / sampleRate) * 1000;

    if (this.lastStartMs > 0) {
      const intervalMs = startMs - this.lastStartMs;
      if (intervalMs > expectedMs * 1.6) {
        this.lateCallbacks += 1;
      }
      this.avgIntervalMs = this.avgIntervalMs
        ? smooth(this.avgIntervalMs, intervalMs, this.perfSmoothing)
        : intervalMs;
    }
    this.lastStartMs = startMs;

    const attackCoeff = coeffFromSeconds(sampleRate, this.params.attack);
    const releaseCoeff = coeffFromSeconds(sampleRate, this.params.sustain);
    const ratio = Math.max(1, this.params.ratio);
    const threshold = this.params.threshold;
    const makeupGain = dbToGain(this.params.makeupGain);

    let envelope = this.envelope;
    let smoothedGain = this.smoothedGain;
    let reductionTotal = 0;

    for (let i = 0; i < frameCount; i += 1) {
      const s0 = input0[i] || 0;
      let detector = Math.abs(s0);
      if (input1) {
        const s1 = input1[i] || 0;
        detector = Math.sqrt((s0 * s0 + s1 * s1) * 0.5);
      }

      if (detector > envelope) {
        envelope = attackCoeff * envelope + (1 - attackCoeff) * detector;
      } else {
        envelope = releaseCoeff * envelope + (1 - releaseCoeff) * detector;
      }

      const envDb = 20 * Math.log10(envelope + 1e-8);
      let targetGain = 1;
      if (envDb > threshold) {
        const overDb = envDb - threshold;
        const compressedOverDb = overDb / ratio;
        const gainDb = compressedOverDb - overDb;
        targetGain = dbToGain(gainDb);
      }

      const gainCoeff = targetGain < smoothedGain ? attackCoeff : releaseCoeff;
      smoothedGain = gainCoeff * smoothedGain + (1 - gainCoeff) * targetGain;

      reductionTotal += Math.max(0, -20 * Math.log10(smoothedGain + 1e-8));

      output0[i] = s0 * smoothedGain * makeupGain;
      if (output1) {
        const s1 = input1 ? input1[i] : s0;
        output1[i] = s1 * smoothedGain * makeupGain;
      }
    }

    this.envelope = envelope;
    this.smoothedGain = smoothedGain;
    this.reductionDb = frameCount > 0 ? reductionTotal / frameCount : 0;

    const processMs = nowMs() - startMs;
    this.avgProcessMs = this.avgProcessMs
      ? smooth(this.avgProcessMs, processMs, this.perfSmoothing)
      : processMs;
    if (processMs > expectedMs * 0.98) {
      this.overruns += 1;
    }
    const instantLoad = expectedMs > 0 ? (processMs / expectedMs) * 100 : 0;
    this.cpuLoadPct = this.cpuLoadPct
      ? smooth(this.cpuLoadPct, instantLoad, this.perfSmoothing)
      : instantLoad;
    this.callbackCount += 1;

    this.statsDecimation += 1;
    if (this.statsDecimation >= 8) {
      this.statsDecimation = 0;
      this.port.postMessage({
        type: "stats",
        reductionDb: this.reductionDb,
        cpuLoadPct: this.cpuLoadPct,
        avgProcessMs: this.avgProcessMs,
        avgIntervalMs: this.avgIntervalMs,
        lateCallbacks: this.lateCallbacks,
        overruns: this.overruns,
        callbackCount: this.callbackCount
      });
    }

    return true;
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function dbToGain(valueDb) {
  return Math.pow(10, valueDb / 20);
}

function coeffFromSeconds(sampleRateValue, seconds) {
  const safeSeconds = Math.max(0.0005, Number(seconds) || 0.0005);
  return Math.exp(-1 / (safeSeconds * sampleRateValue));
}

function smooth(previous, next, amount) {
  return previous * amount + next * (1 - amount);
}

function nowMs() {
  if (typeof performance !== "undefined" && performance && typeof performance.now === "function") {
    return performance.now();
  }
  if (typeof currentTime === "number") {
    return currentTime * 1000;
  }
  return 0;
}

registerProcessor("tab-limiter-processor", TabLimiterProcessor);
