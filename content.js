(() => {
  if (window.__tabLimiterControllerBooted) {
    return;
  }
  window.__tabLimiterControllerBooted = true;

  const DB_FLOOR = -72;
  const DB_CEILING = 0;
  const SMOOTHING = 0.82;
  const PROCESSOR_FALLBACK_BUFFER_SIZE = 2048;
  const PERF_SMOOTHING = 0.92;

  class TabCompressorController {
    constructor() {
      this.initialized = false;
      this.context = null;
      this.inputAnalyser = null;
      this.outputAnalyser = null;
      this.inputBuffer = null;
      this.outputBuffer = null;
      this.preProcessorGain = null;
      this.activeProcessorNode = null;
      this.processorMode = "passthrough";
      this.workletInitStarted = false;
      this.dryGain = null;
      this.wetGain = null;
      this.mediaNodes = new WeakMap();
      this.activeSources = 0;
      this.compressorState = {
        envelope: 0,
        smoothedGain: 1,
        reductionDb: 0
      };
      this.debug = {
        bufferSize: PROCESSOR_FALLBACK_BUFFER_SIZE,
        sampleRate: 0,
        avgProcessMs: 0,
        avgIntervalMs: 0,
        cpuLoadPct: 0,
        lateCallbacks: 0,
        overruns: 0,
        callbackCount: 0,
        lastStartMs: 0,
        processorMode: this.processorMode
      };
      this.params = {
        threshold: -24,
        ratio: 4,
        bypass: false,
        attack: 0.012,
        sustain: 0.25,
        makeupGain: 0
      };
      this.meters = {
        inputDb: DB_FLOOR,
        outputDb: DB_FLOOR,
        reductionDb: 0
      };

      this.observeMediaElements();
      this.attachExistingMedia();
      this.installResumeHooks();
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        sendResponse(this.handleMessage(message));
        return false;
      });
    }

    handleMessage(message) {
      if (!message || typeof message !== "object") {
        return { ok: false, error: "Invalid message payload." };
      }

      if (message.type === "PING") {
        return { ok: true };
      }

      if (message.type === "SET_PARAMS") {
        this.initAudioGraph();
        this.applyParams(message.params || {});
        this.tryResumeContext();
        return this.buildState();
      }

      if (message.type === "GET_STATE") {
        this.initAudioGraph();
        this.tryResumeContext();
        this.updateMeters();
        return this.buildState();
      }

      return { ok: false, error: "Unknown message type." };
    }

    observeMediaElements() {
      const root = document.documentElement || document.body;
      if (!root) {
        return;
      }

      this.observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (!(node instanceof HTMLElement)) {
              continue;
            }
            this.attachNodeAndChildren(node);
          }
        }
      });

      this.observer.observe(root, { childList: true, subtree: true });
    }

    attachExistingMedia() {
      const media = document.querySelectorAll("audio, video");
      for (const element of media) {
        this.attachMediaElement(element);
      }
    }

    attachNodeAndChildren(node) {
      if (node.matches && node.matches("audio, video")) {
        this.attachMediaElement(node);
      }

      if (!node.querySelectorAll) {
        return;
      }

      const descendants = node.querySelectorAll("audio, video");
      for (const element of descendants) {
        this.attachMediaElement(element);
      }
    }

    installResumeHooks() {
      const resume = () => this.tryResumeContext();
      window.addEventListener("click", resume, { capture: true, passive: true });
      window.addEventListener("keydown", resume, { capture: true, passive: true });
      window.addEventListener("pointerdown", resume, { capture: true, passive: true });
      window.addEventListener("touchstart", resume, { capture: true, passive: true });
    }

    initAudioGraph() {
      if (this.initialized) {
        return;
      }

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        return;
      }

      try {
        this.context = new AudioCtx({ latencyHint: "playback" });
      } catch (_error) {
        this.context = new AudioCtx();
      }

      this.inputAnalyser = this.context.createAnalyser();
      this.outputAnalyser = this.context.createAnalyser();
      this.preProcessorGain = this.context.createGain();
      this.dryGain = this.context.createGain();
      this.wetGain = this.context.createGain();

      this.inputAnalyser.fftSize = 512;
      this.outputAnalyser.fftSize = 512;
      this.inputBuffer = new Float32Array(this.inputAnalyser.fftSize);
      this.outputBuffer = new Float32Array(this.outputAnalyser.fftSize);
      this.debug.sampleRate = this.context.sampleRate || 0;

      // Start in pass-through until the worklet processor is attached.
      this.preProcessorGain.connect(this.wetGain);
      this.dryGain.connect(this.outputAnalyser);
      this.wetGain.connect(this.outputAnalyser);
      this.outputAnalyser.connect(this.context.destination);

      this.initialized = true;
      this.applyParams(this.params);
      this.attachExistingMedia();
      this.bootstrapProcessor();
    }

    bootstrapProcessor() {
      if (this.workletInitStarted || !this.context) {
        return;
      }
      this.workletInitStarted = true;

      const canUseWorklet =
        Boolean(this.context.audioWorklet) &&
        Boolean(typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL);

      if (!canUseWorklet) {
        this.initScriptProcessorFallback();
        return;
      }

      const moduleUrl = chrome.runtime.getURL("compressor-worklet.js");
      this.context.audioWorklet
        .addModule(moduleUrl)
        .then(() => {
          if (!this.context) {
            return;
          }
          const workletNode = new AudioWorkletNode(this.context, "tab-limiter-processor", {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [2]
          });
          workletNode.port.onmessage = (event) => this.handleWorkletMessage(event.data);
          this.attachProcessorNode(workletNode, "worklet");
          this.sendParamsToWorklet();
        })
        .catch(() => {
          this.initScriptProcessorFallback();
        });
    }

    initScriptProcessorFallback() {
      if (!this.context || this.processorMode === "script") {
        return;
      }

      const fallbackNode = this.context.createScriptProcessor(PROCESSOR_FALLBACK_BUFFER_SIZE, 2, 2);
      fallbackNode.onaudioprocess = (event) => this.processCompressorBuffer(event);
      this.attachProcessorNode(fallbackNode, "script");
    }

    attachProcessorNode(node, mode) {
      if (!this.preProcessorGain || !this.wetGain) {
        return;
      }

      if (this.activeProcessorNode && this.activeProcessorNode !== node) {
        if (typeof this.activeProcessorNode.onaudioprocess !== "undefined") {
          this.activeProcessorNode.onaudioprocess = null;
        }
        try {
          this.activeProcessorNode.disconnect();
        } catch (_error) {}
      }

      try {
        this.preProcessorGain.disconnect();
      } catch (_error) {}

      this.activeProcessorNode = node;
      this.processorMode = mode;
      this.debug.processorMode = mode;
      this.debug.bufferSize = mode === "worklet" ? 128 : PROCESSOR_FALLBACK_BUFFER_SIZE;

      this.compressorState.envelope = 0;
      this.compressorState.smoothedGain = 1;

      this.debug.avgProcessMs = 0;
      this.debug.avgIntervalMs = 0;
      this.debug.cpuLoadPct = 0;
      this.debug.lateCallbacks = 0;
      this.debug.overruns = 0;
      this.debug.callbackCount = 0;
      this.debug.lastStartMs = 0;

      this.preProcessorGain.connect(node);
      node.connect(this.wetGain);
    }

    handleWorkletMessage(message) {
      if (!message || typeof message !== "object") {
        return;
      }
      if (message.type !== "stats") {
        return;
      }

      if (typeof message.reductionDb === "number") {
        this.compressorState.reductionDb = clamp(message.reductionDb, 0, 120);
      }
      if (typeof message.cpuLoadPct === "number") {
        this.debug.cpuLoadPct = clamp(message.cpuLoadPct, 0, 300);
      }
      if (typeof message.avgProcessMs === "number") {
        this.debug.avgProcessMs = Math.max(0, message.avgProcessMs);
      }
      if (typeof message.avgIntervalMs === "number") {
        this.debug.avgIntervalMs = Math.max(0, message.avgIntervalMs);
      }
      if (typeof message.lateCallbacks === "number") {
        this.debug.lateCallbacks = Math.max(0, Math.floor(message.lateCallbacks));
      }
      if (typeof message.overruns === "number") {
        this.debug.overruns = Math.max(0, Math.floor(message.overruns));
      }
      if (typeof message.callbackCount === "number") {
        this.debug.callbackCount = Math.max(0, Math.floor(message.callbackCount));
      }
    }

    sendParamsToWorklet() {
      if (this.processorMode !== "worklet" || !this.activeProcessorNode || !this.activeProcessorNode.port) {
        return;
      }
      this.activeProcessorNode.port.postMessage({
        type: "params",
        params: {
          threshold: this.params.threshold,
          ratio: this.params.ratio,
          attack: this.params.attack,
          sustain: this.params.sustain,
          makeupGain: this.params.makeupGain
        }
      });
    }

    attachMediaElement(mediaElement) {
      if (!(mediaElement instanceof HTMLMediaElement)) {
        return;
      }

      this.initAudioGraph();
      if (!this.initialized || this.mediaNodes.has(mediaElement)) {
        return;
      }

      try {
        const source = this.context.createMediaElementSource(mediaElement);
        source.connect(this.inputAnalyser);
        source.connect(this.dryGain);
        source.connect(this.preProcessorGain);
        this.mediaNodes.set(mediaElement, { source });
        this.activeSources += 1;
      } catch (_error) {
        // Ignore elements that cannot be wrapped (cross-origin or already connected).
      }
    }

    tryResumeContext() {
      if (!this.context || this.context.state === "running") {
        return;
      }
      this.context.resume().catch(() => {});
    }

    applyParams(nextParams) {
      if (typeof nextParams.threshold === "number") {
        this.params.threshold = clamp(nextParams.threshold, -72, 0);
      }
      if (typeof nextParams.ratio === "number") {
        this.params.ratio = clamp(nextParams.ratio, 1, 20);
      }
      if (typeof nextParams.bypass === "boolean") {
        this.params.bypass = nextParams.bypass;
      }
      if (typeof nextParams.attack === "number") {
        this.params.attack = clamp(nextParams.attack, 0.001, 0.2);
      }
      if (typeof nextParams.sustain === "number") {
        this.params.sustain = clamp(nextParams.sustain, 0.02, 1.5);
      }
      if (typeof nextParams.makeupGain === "number") {
        this.params.makeupGain = clamp(nextParams.makeupGain, -12, 24);
      }

      if (!this.initialized) {
        return;
      }

      const now = this.context.currentTime;
      this.dryGain.gain.setValueAtTime(this.params.bypass ? 1 : 0, now);
      this.wetGain.gain.setValueAtTime(this.params.bypass ? 0 : 1, now);
      this.sendParamsToWorklet();
    }

    processCompressorBuffer(event) {
      const inputBuffer = event.inputBuffer;
      const outputBuffer = event.outputBuffer;
      const inputChannels = inputBuffer.numberOfChannels;
      const outputChannels = outputBuffer.numberOfChannels;
      if (inputChannels === 0 || outputChannels === 0) {
        return;
      }

      const frameCount = outputBuffer.length;
      const sampleRate = outputBuffer.sampleRate || this.context.sampleRate || 48000;
      const callbackStartMs = getNowMs();
      const expectedMs = (frameCount / sampleRate) * 1000;
      if (this.debug.lastStartMs > 0) {
        const intervalMs = callbackStartMs - this.debug.lastStartMs;
        if (intervalMs > expectedMs * 1.6) {
          this.debug.lateCallbacks += 1;
        }
        this.debug.avgIntervalMs = this.debug.avgIntervalMs
          ? smooth(this.debug.avgIntervalMs, intervalMs, PERF_SMOOTHING)
          : intervalMs;
      }
      this.debug.lastStartMs = callbackStartMs;

      const input0 = inputBuffer.getChannelData(0);
      const input1 = inputChannels > 1 ? inputBuffer.getChannelData(1) : null;
      const output0 = outputBuffer.getChannelData(0);
      const output1 = outputChannels > 1 ? outputBuffer.getChannelData(1) : null;
      const attackCoeff = coefficientFromSeconds(sampleRate, this.params.attack);
      const releaseCoeff = coefficientFromSeconds(sampleRate, this.params.sustain);
      const ratio = Math.max(1, this.params.ratio);
      const threshold = this.params.threshold;
      const makeupGain = dbToGain(this.params.makeupGain);

      let envelope = this.compressorState.envelope;
      let smoothedGain = this.compressorState.smoothedGain;
      let reductionTotal = 0;

      for (let i = 0; i < frameCount; i += 1) {
        const s0 = input0[i];
        let detector = Math.abs(s0);
        if (input1) {
          const s1 = input1[i];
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

        const processed0 = input0[i] * smoothedGain * makeupGain;
        output0[i] = processed0;
        if (output1) {
          output1[i] = (input1 ? input1[i] : input0[i]) * smoothedGain * makeupGain;
        }
      }

      this.compressorState.envelope = envelope;
      this.compressorState.smoothedGain = smoothedGain;
      this.compressorState.reductionDb = frameCount > 0 ? reductionTotal / frameCount : 0;
      const processMs = getNowMs() - callbackStartMs;
      this.debug.avgProcessMs = this.debug.avgProcessMs
        ? smooth(this.debug.avgProcessMs, processMs, PERF_SMOOTHING)
        : processMs;
      if (processMs > expectedMs * 0.98) {
        this.debug.overruns += 1;
      }
      const instantLoad = expectedMs > 0 ? (processMs / expectedMs) * 100 : 0;
      this.debug.cpuLoadPct = this.debug.cpuLoadPct
        ? smooth(this.debug.cpuLoadPct, instantLoad, PERF_SMOOTHING)
        : instantLoad;
      this.debug.callbackCount += 1;
    }

    updateMeters() {
      if (!this.initialized || !this.inputBuffer || !this.outputBuffer) {
        return;
      }

      this.inputAnalyser.getFloatTimeDomainData(this.inputBuffer);
      this.outputAnalyser.getFloatTimeDomainData(this.outputBuffer);

      const inputDb = calculateRmsDb(this.inputBuffer);
      const outputDb = calculateRmsDb(this.outputBuffer);
      const reductionDb = this.params.bypass ? 0 : this.compressorState.reductionDb;

      this.meters.inputDb = smooth(this.meters.inputDb, inputDb, SMOOTHING);
      this.meters.outputDb = smooth(this.meters.outputDb, outputDb, SMOOTHING);
      this.meters.reductionDb = smooth(this.meters.reductionDb, reductionDb, SMOOTHING);
    }

    buildState() {
      this.updateMeters();
      return {
        ok: true,
        threshold: this.params.threshold,
        ratio: this.params.ratio,
        bypass: this.params.bypass,
        attack: this.params.attack,
        sustain: this.params.sustain,
        makeupGain: this.params.makeupGain,
        processorMode: this.processorMode,
        inputDb: clamp(this.meters.inputDb, DB_FLOOR, DB_CEILING),
        outputDb: clamp(this.meters.outputDb, DB_FLOOR, DB_CEILING),
        reductionDb: Math.max(0, this.meters.reductionDb),
        activeSources: this.activeSources,
        debug: {
          bufferSize: this.debug.bufferSize,
          sampleRate: this.debug.sampleRate,
          cpuLoadPct: clamp(this.debug.cpuLoadPct, 0, 300),
          avgProcessMs: this.debug.avgProcessMs,
          avgIntervalMs: this.debug.avgIntervalMs,
          lateCallbacks: this.debug.lateCallbacks,
          overruns: this.debug.overruns,
          callbackCount: this.debug.callbackCount,
          processorMode: this.debug.processorMode
        },
        contextState: this.context ? this.context.state : "unsupported"
      };
    }
  }

  function calculateRmsDb(samples) {
    let sum = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const value = samples[i];
      sum += value * value;
    }
    const rms = Math.sqrt(sum / samples.length);
    const db = 20 * Math.log10(rms + 1e-8);
    return clamp(db, DB_FLOOR, DB_CEILING);
  }

  function smooth(previous, next, amount) {
    return previous * amount + next * (1 - amount);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function dbToGain(valueDb) {
    return Math.pow(10, valueDb / 20);
  }

  function coefficientFromSeconds(sampleRate, seconds) {
    const safeSeconds = Math.max(0.0005, Number(seconds) || 0.0005);
    return Math.exp(-1 / (safeSeconds * sampleRate));
  }

  function getNowMs() {
    if (typeof performance !== "undefined" && performance && performance.now) {
      return performance.now();
    }
    return Date.now();
  }

  window.__tabLimiterController = new TabCompressorController();
})();
