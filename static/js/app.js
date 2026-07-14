const $ = (selector) => document.querySelector(selector);

const ui = {
  form: $("#generateForm"),
  prompt: $("#prompt"),
  negative: $("#negativePrompt"),
  model: $("#model"),
  resolution: $("#resolution"),
  seed: $("#seed"),
  steps: $("#steps"),
  guidance: $("#guidance"),
  modelNote: $("#modelNote"),
  generate: $("#generateButton"),
  cancel: $("#cancelButton"),
  badge: $("#gpuBadge"),
  empty: $("#emptyState"),
  image: $("#resultImage"),
  progress: $("#progressPanel"),
  progressTitle: $("#progressTitle"),
  progressValue: $("#progressValue"),
  progressBar: $("#progressBar"),
  progressDetail: $("#progressDetail"),
  meta: $("#resultMeta"),
  stats: $("#resultStats"),
  download: $("#downloadLink"),
  error: $("#errorBox"),
  infoGpu: $("#infoGpu"),
  infoBrowser: $("#infoBrowser"),
  infoWebgpu: $("#infoWebgpu"),
  infoModel: $("#infoModel"),
  infoPrecision: $("#infoPrecision"),
  infoSize: $("#infoSize"),
  infoVram: $("#infoVram"),
  infoResolution: $("#infoResolution"),
  infoResident: $("#infoResident"),
};

let models = [];
let engine = null;
let currentObjectUrl = null;
let busy = false;

globalThis.__ENGINE_DIRECT__ = true;

const storagePrefix = "webimage:";
globalThis.chrome = {
  runtime: {
    getURL(path) {
      const clean = path.replace(/^offscreen\//, "");
      return new URL(`/static/engine/${clean}`, location.origin).href;
    },
    async sendMessage() { return {}; },
  },
  storage: {
    local: {
      async get(keys) {
        const all = {};
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (!key?.startsWith(storagePrefix)) continue;
          try { all[key.slice(storagePrefix.length)] = JSON.parse(localStorage.getItem(key)); } catch {}
        }
        if (keys == null) return all;
        if (typeof keys === "string") return { [keys]: all[keys] };
        if (Array.isArray(keys)) return Object.fromEntries(keys.map((key) => [key, all[key]]));
        return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, all[key] ?? fallback]));
      },
      async set(patch) {
        for (const [key, value] of Object.entries(patch)) {
          localStorage.setItem(storagePrefix + key, JSON.stringify(value));
        }
      },
    },
  },
};

function selectedModel() {
  return models.find((model) => model.id === ui.model.value);
}

function browserName() {
  const ua = navigator.userAgent;
  const match = ua.match(/Edg\/([\d.]+)/) || ua.match(/Firefox\/([\d.]+)/) || ua.match(/Chrome\/([\d.]+)/);
  if (!match) return navigator.userAgentData?.brands?.[0]?.brand || "Unknown browser";
  const name = ua.includes("Edg/") ? "Edge" : ua.includes("Firefox/") ? "Firefox" : "Chrome";
  return `${name} ${match[1].split(".")[0]}`;
}

function syncInfo() {
  const model = selectedModel();
  const side = Number(ui.resolution.value);
  ui.infoBrowser.textContent = browserName();
  ui.infoModel.textContent = model?.name || "No ready model";
  ui.infoPrecision.textContent = model?.precision || "—";
  ui.infoSize.textContent = model ? `${model.disk_size_gb} GB` : "—";
  ui.infoVram.textContent = model ? `${model.recommended_vram_gb} GB` : "—";
  ui.infoResolution.textContent = `${side}×${side}`;
  ui.infoResident.textContent = "Sequential unload";
}

function syncModelControls() {
  const model = selectedModel();
  if (!model) return;
  ui.steps.value = model.steps;
  ui.guidance.value = model.guidance;
  ui.modelNote.textContent = model.ready
    ? model.description
    : `${model.description} — local files are missing.`;
  ui.generate.disabled = busy || !engine || !model.ready;
  syncInfo();
}

function setBusy(value) {
  busy = value;
  ui.generate.hidden = value;
  ui.cancel.hidden = !value;
  ui.model.disabled = value;
  ui.resolution.disabled = value;
  ui.steps.disabled = value;
  ui.guidance.disabled = value;
  ui.seed.disabled = value;
  if (!value) syncModelControls();
}

function showError(message) {
  ui.error.textContent = message;
  ui.error.hidden = false;
  ui.progress.hidden = true;
}

function updateProgress(progress) {
  ui.progress.hidden = false;
  ui.error.hidden = true;
  if (progress.warming) {
    const done = progress.warming === "done";
    ui.progressTitle.textContent = done ? "WebGPU ready" : "Warming WebGPU pipeline";
    ui.progressValue.textContent = done ? "100%" : "0%";
    ui.progressBar.style.width = done ? "100%" : "0%";
    ui.progressDetail.textContent = done ? "GPU sessions compiled" : "Compiling all GPU sessions, including VAE";
    return;
  }
  const phase = progress.phase || "working";
  const labels = {
    loading: "Loading model",
    init: "Initializing",
    downloading: "Reading local model",
    compiling: "Compiling WebGPU shaders",
    denoising: "Generating",
    decoding: "Decoding image",
    upscaling: "Upscaling",
    "face-restore": "Restoring faces",
  };
  ui.progressTitle.textContent = labels[phase] || phase;
  let percent = 0;
  if (progress.total_bytes > 0) percent = Math.round((progress.downloaded / progress.total_bytes) * 100);
  else if (progress.total > 0) percent = Math.round((progress.step / progress.total) * 100);
  percent = Math.max(0, Math.min(100, percent));
  ui.progressValue.textContent = `${percent}%`;
  ui.progressBar.style.width = `${percent}%`;
  ui.progressDetail.textContent = progress.file || (phase === "denoising" ? `Step ${progress.step} of ${progress.total}` : "GPU-only browser inference");
}

async function opfsUrl(key) {
  if (!key) throw new Error("Generation completed but no output file was stored.");
  const parts = key.split("/").filter(Boolean);
  const fileName = parts.pop();
  let directory = await navigator.storage.getDirectory();
  for (const part of parts) directory = await directory.getDirectoryHandle(part);
  const handle = await directory.getFileHandle(fileName);
  return URL.createObjectURL(await handle.getFile());
}

async function boot() {
  try {
    const config = await fetch("/api/config").then((response) => response.json());
    models = config.models;
    ui.model.innerHTML = models.map((model) => `<option value="${model.id}" ${model.ready ? "" : "disabled"}>${model.name}${model.ready ? "" : " — missing"}</option>`).join("");
    const firstReady = models.find((model) => model.ready);
    if (firstReady) ui.model.value = firstReady.id;
    syncModelControls();

    if (!("gpu" in navigator)) throw new Error("WebGPU is unavailable. This app has no CPU fallback; use a WebGPU-capable Chrome or Edge browser.");
    await import("/static/engine/ort-init.js");
    engine = await import("/static/engine/offscreen.js");
    engine.setProgressSink(updateProgress);
    const probe = await engine.handle({ type: "probe" });
    if (!probe.ok || !probe.info?.webgpu || probe.info.device !== "webgpu") {
      throw new Error(probe.error || probe.info?.reason || "No WebGPU adapter is available.");
    }
    ui.badge.className = "badge ready";
    ui.badge.innerHTML = `<span></span>${probe.info.adapter || "WebGPU ready"}`;
    ui.infoGpu.textContent = probe.info.adapter || "WebGPU GPU";
    ui.infoWebgpu.textContent = "Available · GPU only";
    syncModelControls();
  } catch (error) {
    ui.badge.className = "badge failed";
    ui.badge.innerHTML = "<span></span>WebGPU unavailable";
    ui.infoGpu.textContent = "Unavailable";
    ui.infoWebgpu.textContent = "Unavailable";
    showError(error?.message || String(error));
  }
}

ui.model.addEventListener("change", syncModelControls);
ui.resolution.addEventListener("change", syncInfo);

ui.cancel.addEventListener("click", async () => {
  if (engine) await engine.handle({ type: "cancel" });
});

ui.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const model = selectedModel();
  if (!engine || !model?.ready || busy) return;
  setBusy(true);
  ui.error.hidden = true;
  ui.meta.hidden = true;
  ui.empty.hidden = false;
  ui.image.hidden = true;
  updateProgress({ phase: "loading", step: 0, total: Number(ui.steps.value), file: "Starting local model" });

  try {
    const result = await engine.handle({
      type: "generate",
      payload: {
        prompt: ui.prompt.value.trim(),
        negative_prompt: ui.negative.value.trim(),
        model_id: model.id,
        browser_repo_id: model.repo,
        browser_encoder_repo_id: model.encoder_repo,
        browser_scheduler: "euler",
        browser_dtype: "float32",
        browser_kind: "sdxl",
        browser_unet_io: "float32",
        browser_timestep: "int64",
        browser_unet_file: model.unet_file,
        width: Number(ui.resolution.value),
        height: Number(ui.resolution.value),
        steps: Number(ui.steps.value),
        guidance_scale: Number(ui.guidance.value),
        seed: ui.seed.value === "" ? -1 : Number(ui.seed.value),
        upscale: 1,
        face_restore: false,
      },
    });
    if (!result.ok) {
      if (result.cancelled) throw new Error("Generation cancelled.");
      throw new Error(result.error || "Generation failed.");
    }
    if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = await opfsUrl(result.opfs_key);
    ui.image.src = currentObjectUrl;
    ui.download.href = currentObjectUrl;
    ui.image.hidden = false;
    ui.empty.hidden = true;
    ui.progress.hidden = true;
    ui.stats.textContent = `${result.width}×${result.height} · seed ${result.seed} · ${(result.elapsed_ms / 1000).toFixed(1)}s`;
    ui.meta.hidden = false;
  } catch (error) {
    showError(error?.message || String(error));
  } finally {
    setBusy(false);
  }
});

boot();
