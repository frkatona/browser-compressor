const DB_FLOOR = -72;
const DB_CEILING = 0;
const THRESHOLD_MIN = -72;
const THRESHOLD_MAX = 0;
const RATIO_MIN = 1;
const RATIO_MAX = 20;
const MAX_REDUCTION_DB = 24;
const RATIO_CEILING_MARGIN = 1;
const RATIO_THRESHOLD_GAP = 6;
const RATIO_DRAG_THRESHOLD_GAP = 30;
const RATIO_DRAG_SENSITIVITY = 0.5;
const THRESHOLD_HIT_HALF_HEIGHT = 13;
const ATTACK_MIN = 0.001;
const ATTACK_MAX = 0.2;
const SUSTAIN_MIN = 0.02;
const SUSTAIN_MAX = 1.5;
const MAKEUP_MIN = -12;
const MAKEUP_MAX = 24;
const RATIO_GLOW_EPSILON = 0.08;
const DEFAULTS = {
  threshold: -24,
  ratio: 4,
  bypass: false,
  attack: 0.012,
  sustain: 0.25,
  makeupGain: 0
};

const el = {
  bypass: document.getElementById("bypass"),
  meterTrack: document.getElementById("meterTrack"),
  inputFill: document.getElementById("inputFill"),
  outputMarker: document.getElementById("outputMarker"),
  compressionZone: document.getElementById("compressionZone"),
  thresholdLine: document.getElementById("thresholdLine"),
  ratioLadder: document.getElementById("ratioLadder"),
  ratioDragZone: document.getElementById("ratioDragZone"),
  bypassToggle: document.getElementById("bypassToggle"),
  valueDisclosure: document.getElementById("valueDisclosure"),
  valueSummary: document.getElementById("valueSummary"),
  thresholdValue: document.getElementById("thresholdValue"),
  ratioValue: document.getElementById("ratioValue"),
  inputDb: document.getElementById("inputDb"),
  outputDb: document.getElementById("outputDb"),
  reductionDb: document.getElementById("reductionDb"),
  cpuLoadValue: document.getElementById("cpuLoadValue"),
  underrunsValue: document.getElementById("underrunsValue"),
  engineValue: document.getElementById("engineValue"),
  reductionFill: document.getElementById("reductionFill"),
  reductionNote: document.getElementById("reductionNote"),
  attackDial: document.getElementById("attackDial"),
  sustainDial: document.getElementById("sustainDial"),
  makeupDial: document.getElementById("makeupDial"),
  attackValue: document.getElementById("attackValue"),
  sustainValue: document.getElementById("sustainValue"),
  makeupValue: document.getElementById("makeupValue"),
  statusText: document.getElementById("statusText")
};

const ratioLines = Array.from(el.ratioLadder.querySelectorAll(".ratio-line"));

let activeTabId = null;
let pollHandle = null;
let sendTimer = null;
let dragState = null;
let lastState = {
  threshold: DEFAULTS.threshold,
  ratio: DEFAULTS.ratio,
  bypass: DEFAULTS.bypass,
  attack: DEFAULTS.attack,
  sustain: DEFAULTS.sustain,
  makeupGain: DEFAULTS.makeupGain,
  cpuLoadPct: 0,
  lateCallbacks: 0,
  overruns: 0,
  processorMode: "loading",
  inputDb: DB_FLOOR,
  outputDb: DB_FLOOR,
  reductionDb: 0,
  activeSources: 0
};

boot();

async function boot() {
  bindControls();
  activeTabId = await getActiveTabId();
  if (!activeTabId) {
    setStatus("No active tab detected.");
    return;
  }

  const controllerReady = await ensureController();
  if (!controllerReady) {
    setStatus("Cannot access this page. Check extension Site Access for this domain.");
    return;
  }

  const initial = await sendToTab({ type: "GET_STATE" });
  if (!initial.ok) {
    setStatus("Controller loaded, but audio processing is unavailable on this page.");
    return;
  }

  mergeState(initial);
  render();
  await sendParams();
  startPolling();
}

function bindControls() {
  el.bypass.addEventListener("change", () => {
    lastState.bypass = el.bypass.checked;
    queueSendParams(true);
    render();
  });
  const bypassDblClickHandler = (event) => {
    event.preventDefault();
    lastState.bypass = DEFAULTS.bypass;
    queueSendParams(true);
    render();
  };
  el.bypass.addEventListener("dblclick", bypassDblClickHandler);
  if (el.bypassToggle) {
    el.bypassToggle.addEventListener("dblclick", bypassDblClickHandler);
  }

  el.thresholdLine.addEventListener("pointerdown", (event) => {
    beginDrag(event, {
      mode: "threshold",
      captureEl: el.thresholdLine
    });
  });
  el.thresholdLine.addEventListener("dblclick", (event) => {
    event.preventDefault();
    lastState.threshold = DEFAULTS.threshold;
    queueSendParams(true);
    render();
  });

  el.ratioDragZone.addEventListener("pointerdown", (event) => {
    const rect = el.meterTrack.getBoundingClientRect();
    const thresholdY = dbToY(lastState.threshold, rect.height);
    const minY = RATIO_CEILING_MARGIN;
    const maxY = Math.max(minY + 1, thresholdY - RATIO_DRAG_THRESHOLD_GAP);
    beginDrag(event, {
      mode: "ratio",
      captureEl: el.ratioDragZone,
      startY: event.clientY,
      startValue: Number(lastState.ratio),
      rangePx: Math.max(1, maxY - minY)
    });
  });
  el.ratioDragZone.addEventListener("dblclick", (event) => {
    event.preventDefault();
    lastState.ratio = DEFAULTS.ratio;
    queueSendParams(true);
    render();
  });

  bindDial(el.attackDial, "attack", ATTACK_MIN, ATTACK_MAX, DEFAULTS.attack);
  bindDial(el.sustainDial, "sustain", SUSTAIN_MIN, SUSTAIN_MAX, DEFAULTS.sustain);
  bindDial(el.makeupDial, "makeupGain", MAKEUP_MIN, MAKEUP_MAX, DEFAULTS.makeupGain);

  if (el.valueDisclosure && el.valueSummary) {
    el.valueDisclosure.addEventListener("toggle", () => {
      el.valueSummary.textContent = el.valueDisclosure.open ? "Hide Values" : "Show Values";
    });
  }

  window.addEventListener("pointermove", (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) {
      return;
    }
    applyPointerDrag(event.clientY);
  });

  window.addEventListener("pointerup", (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) {
      return;
    }
    dragState = null;
    queueSendParams(true);
  });

  window.addEventListener("pointercancel", (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) {
      return;
    }
    dragState = null;
    queueSendParams(true);
  });

  window.addEventListener("resize", render);
}

function bindDial(controlEl, param, min, max, defaultValue) {
  controlEl.addEventListener("pointerdown", (event) => {
    beginDrag(event, {
      mode: "dial",
      captureEl: controlEl,
      param,
      min,
      max,
      startY: event.clientY,
      startValue: Number(lastState[param])
    });
  });
  controlEl.addEventListener("dblclick", (event) => {
    event.preventDefault();
    lastState[param] = defaultValue;
    queueSendParams(true);
    render();
  });
}

function beginDrag(event, nextDragState) {
  if (event.button !== 0) {
    return;
  }

  dragState = {
    pointerId: event.pointerId,
    ...nextDragState
  };
  event.preventDefault();
  if (dragState.captureEl && dragState.captureEl.setPointerCapture) {
    dragState.captureEl.setPointerCapture(event.pointerId);
  }
  if (dragState.mode !== "ratio") {
    applyPointerDrag(event.clientY);
  }
}

function applyPointerDrag(clientY) {
  if (!dragState) {
    return;
  }

  if (dragState.mode === "threshold") {
    lastState.threshold = pointerYToThreshold(clientY);
  } else if (dragState.mode === "ratio") {
    const deltaY = clientY - dragState.startY;
    const ratioSpan = RATIO_MAX - RATIO_MIN;
    const ratioPerPixel = (ratioSpan / dragState.rangePx) * RATIO_DRAG_SENSITIVITY;
    const nextRatio = dragState.startValue + deltaY * ratioPerPixel;
    lastState.ratio = clamp(nextRatio, RATIO_MIN, RATIO_MAX);
  } else if (dragState.mode === "dial") {
    const range = dragState.max - dragState.min;
    const delta = (dragState.startY - clientY) / 180;
    const value = dragState.startValue + delta * range;
    lastState[dragState.param] = clamp(value, dragState.min, dragState.max);
  }

  render();
  queueSendParams(false);
}

function startPolling() {
  clearPolling();
  pollHandle = setInterval(async () => {
    const state = await sendToTab({ type: "GET_STATE" });
    if (!state.ok) {
      setStatus("Could not read audio state from this tab.");
      return;
    }
    mergeState(state);
    render();
  }, 120);
}

function clearPolling() {
  if (!pollHandle) {
    return;
  }
  clearInterval(pollHandle);
  pollHandle = null;
}

function queueSendParams(immediate) {
  if (immediate) {
    if (sendTimer) {
      clearTimeout(sendTimer);
      sendTimer = null;
    }
    sendParams();
    return;
  }

  if (sendTimer) {
    return;
  }

  sendTimer = setTimeout(() => {
    sendTimer = null;
    sendParams();
  }, 30);
}

async function sendParams() {
  const payload = {
    threshold: clamp(lastState.threshold, THRESHOLD_MIN, THRESHOLD_MAX),
    ratio: clamp(lastState.ratio, RATIO_MIN, RATIO_MAX),
    bypass: Boolean(lastState.bypass),
    attack: clamp(lastState.attack, ATTACK_MIN, ATTACK_MAX),
    sustain: clamp(lastState.sustain, SUSTAIN_MIN, SUSTAIN_MAX),
    makeupGain: clamp(lastState.makeupGain, MAKEUP_MIN, MAKEUP_MAX)
  };

  const result = await sendToTab({ type: "SET_PARAMS", params: payload });
  if (result.ok) {
    mergeState(result);
    render();
  }
}

async function sendToTab(message) {
  if (!activeTabId) {
    return { ok: false, error: "No active tab." };
  }
  try {
    const response = await chrome.tabs.sendMessage(activeTabId, message);
    if (!response) {
      return { ok: false, error: "No response from tab." };
    }
    return response;
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function ensureController() {
  let ping = await sendToTab({ type: "PING" });
  if (ping.ok) {
    return true;
  }

  if (!chrome.scripting || !activeTabId) {
    return false;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      files: ["content.js"]
    });
  } catch (_error) {
    return false;
  }

  ping = await sendToTab({ type: "PING" });
  return Boolean(ping.ok);
}

async function getActiveTabId() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] ? tabs[0].id : null;
}

function mergeState(state) {
  const debug = state.debug || {};
  lastState = {
    ...lastState,
    ...state,
    threshold: clamp(Number(state.threshold ?? lastState.threshold), THRESHOLD_MIN, THRESHOLD_MAX),
    ratio: clamp(Number(state.ratio ?? lastState.ratio), RATIO_MIN, RATIO_MAX),
    bypass: Boolean(state.bypass ?? lastState.bypass),
    attack: clamp(Number(state.attack ?? lastState.attack), ATTACK_MIN, ATTACK_MAX),
    sustain: clamp(Number(state.sustain ?? lastState.sustain), SUSTAIN_MIN, SUSTAIN_MAX),
    makeupGain: clamp(Number(state.makeupGain ?? lastState.makeupGain), MAKEUP_MIN, MAKEUP_MAX),
    cpuLoadPct: clamp(Number(debug.cpuLoadPct ?? lastState.cpuLoadPct), 0, 300),
    lateCallbacks: Math.max(0, Number(debug.lateCallbacks ?? lastState.lateCallbacks) || 0),
    overruns: Math.max(0, Number(debug.overruns ?? lastState.overruns) || 0),
    processorMode: String(state.processorMode || debug.processorMode || lastState.processorMode || "unknown")
  };
}

function render() {
  el.bypass.checked = Boolean(lastState.bypass);
  el.thresholdValue.textContent = `${formatDb(lastState.threshold)} dB`;
  el.ratioValue.textContent = `${lastState.ratio.toFixed(1)}:1`;
  el.inputDb.textContent = `${formatDb(lastState.inputDb)} dB`;
  el.outputDb.textContent = `${formatDb(lastState.outputDb)} dB`;
  el.reductionDb.textContent = `${formatDb(lastState.reductionDb)} dB`;
  el.cpuLoadValue.textContent = `${lastState.cpuLoadPct.toFixed(1)}%`;
  el.underrunsValue.textContent = `${lastState.lateCallbacks + lastState.overruns}`;
  el.engineValue.textContent = formatEngineMode(lastState.processorMode);
  el.attackValue.textContent = formatTimeMs(lastState.attack);
  el.sustainValue.textContent = formatTimeMs(lastState.sustain);
  el.makeupValue.textContent = formatSignedDb(lastState.makeupGain);

  const inputPct = toPercent(lastState.inputDb, DB_FLOOR, DB_CEILING);
  const outputPct = toPercent(lastState.outputDb, DB_FLOOR, DB_CEILING);
  const reductionPct = toPercent(lastState.reductionDb, 0, MAX_REDUCTION_DB);

  el.inputFill.style.height = `${inputPct}%`;
  el.outputMarker.style.bottom = `${outputPct}%`;
  el.reductionFill.style.width = `${reductionPct}%`;

  setDialAngle(el.attackDial, lastState.attack, ATTACK_MIN, ATTACK_MAX);
  setDialAngle(el.sustainDial, lastState.sustain, SUSTAIN_MIN, SUSTAIN_MAX);
  setDialAngle(el.makeupDial, lastState.makeupGain, MAKEUP_MIN, MAKEUP_MAX);

  renderRatioGlow();
  renderThresholdAndRatio();
  renderReductionNote();
  renderStatus();
}

function renderRatioGlow() {
  const nearMin = lastState.ratio <= RATIO_MIN + RATIO_GLOW_EPSILON;
  const nearMax = lastState.ratio >= RATIO_MAX - RATIO_GLOW_EPSILON;

  el.ratioLadder.classList.toggle("ratio-glow-min", nearMin);
  el.ratioLadder.classList.toggle("ratio-glow-max", nearMax);
  el.meterTrack.classList.toggle("ratio-glow-min", nearMin);
  el.meterTrack.classList.toggle("ratio-glow-max", nearMax);
}

function renderThresholdAndRatio() {
  const trackHeight = el.meterTrack.clientHeight;
  if (!trackHeight) {
    return;
  }

  const thresholdY = dbToY(lastState.threshold, trackHeight);
  const ceilingY = RATIO_CEILING_MARGIN;
  const bridgeBottomY = Math.max(ceilingY, thresholdY - RATIO_THRESHOLD_GAP);

  el.thresholdLine.style.top = `${Math.round(thresholdY - THRESHOLD_HIT_HALF_HEIGHT)}px`;
  el.compressionZone.style.height = `${Math.max(0, Math.round(thresholdY))}px`;

  const linePositions = ratioLinePositions(lastState.ratio, ceilingY, bridgeBottomY, ratioLines.length);
  for (let i = 0; i < ratioLines.length; i += 1) {
    ratioLines[i].style.top = `${Math.round(linePositions[i])}px`;
  }

  const dragTop = ceilingY;
  const dragBottom = Math.max(ceilingY, thresholdY - RATIO_DRAG_THRESHOLD_GAP);
  const dragHeight = Math.max(18, dragBottom - dragTop + 1);
  el.ratioDragZone.style.top = `${Math.round(dragTop)}px`;
  el.ratioDragZone.style.height = `${Math.round(dragHeight)}px`;
}

function renderReductionNote() {
  if (lastState.bypass) {
    el.reductionNote.textContent = "Bypassed: dry signal is passing through";
    return;
  }

  if (lastState.reductionDb > 0.2) {
    el.reductionNote.textContent = `Lowering level by about ${formatDb(lastState.reductionDb)} dB`;
    return;
  }

  el.reductionNote.textContent = "Signal is below threshold or barely compressing";
}

function renderStatus() {
  if (lastState.activeSources > 0) {
    setStatus(`Tracking ${lastState.activeSources} media source${lastState.activeSources > 1 ? "s" : ""}`);
  } else {
    setStatus("Waiting for audio/video elements on this page...");
  }
}

function setDialAngle(dialEl, value, min, max) {
  const norm = toPercent(value, min, max) / 100;
  const angle = -135 + norm * 270;
  dialEl.style.setProperty("--dial-angle", `${angle.toFixed(1)}deg`);
}

function pointerYToThreshold(clientY) {
  const rect = el.meterTrack.getBoundingClientRect();
  const y = clamp(clientY - rect.top, 0, rect.height);
  const ratio = 1 - y / rect.height;
  const db = DB_FLOOR + ratio * (DB_CEILING - DB_FLOOR);
  return clamp(db, THRESHOLD_MIN, THRESHOLD_MAX);
}

function ratioLinePositions(ratio, ceilingY, bridgeBottomY, lineCount) {
  const norm = toPercent(ratio, RATIO_MIN, RATIO_MAX) / 100;
  const gamma = 1 + norm * 5.5;
  const topY = Math.min(bridgeBottomY, ceilingY);
  const depth = Math.max(0, bridgeBottomY - topY);
  const output = [];

  for (let i = 0; i < lineCount; i += 1) {
    const t = lineCount === 1 ? 0 : i / (lineCount - 1);
    const shaped = 1 - Math.pow(1 - t, gamma);
    const y = topY + shaped * depth;
    output.push(clamp(y, topY, bridgeBottomY));
  }

  return output;
}

function dbToY(db, trackHeight) {
  const pct = toPercent(db, DB_FLOOR, DB_CEILING) / 100;
  return (1 - pct) * trackHeight;
}

function setStatus(message) {
  el.statusText.textContent = message;
}

function formatDb(value) {
  return Number(value || 0).toFixed(1);
}

function formatTimeMs(valueSeconds) {
  const ms = valueSeconds * 1000;
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)} s`;
  }
  return `${Math.round(ms)} ms`;
}

function formatSignedDb(value) {
  const number = Number(value || 0);
  const prefix = number > 0 ? "+" : "";
  return `${prefix}${number.toFixed(1)} dB`;
}

function formatEngineMode(mode) {
  if (mode === "worklet") {
    return "AudioWorklet";
  }
  if (mode === "script") {
    return "ScriptProcessor";
  }
  if (mode === "passthrough") {
    return "Pass-through";
  }
  return mode || "unknown";
}

function toPercent(value, min, max) {
  const clamped = clamp(value, min, max);
  return ((clamped - min) / (max - min)) * 100;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
