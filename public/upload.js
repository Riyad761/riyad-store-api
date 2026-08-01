/* ---------------- element refs ---------------- */
const els = {
  tabs: document.querySelectorAll(".tab"),
  panels: {
    write: document.getElementById("tab-write"),
    file: document.getElementById("tab-file"),
  },
  codeInput: document.getElementById("codeInput"),
  pasteBtn: document.getElementById("pasteBtn"),
  dropzone: document.getElementById("dropzone"),
  dropzoneHint: document.getElementById("dropzoneHint"),
  fileInput: document.getElementById("fileInput"),
  name: document.getElementById("name"),
  author: document.getElementById("author"),
  category: document.getElementById("category"),
  version: document.getElementById("version"),
  role: document.getElementById("role"),
  description: document.getElementById("description"),
  submitBtn: document.getElementById("submitBtn"),
  toast: document.getElementById("toast"),
  checklist: document.getElementById("checklist"),
  prevName: document.getElementById("prevName"),
  prevDesc: document.getElementById("prevDesc"),
  prevCategory: document.getElementById("prevCategory"),
  prevVersion: document.getElementById("prevVersion"),
  prevAuthor: document.getElementById("prevAuthor"),
  prevRole: document.getElementById("prevRole"),
  avatarImg: document.getElementById("avatarImg"),
};

let activeTab = "write";
let currentCode = "";
const touched = new Set(); // fields the user has hand-edited — auto-detect won't override these

/* ---------------- tabs ---------------- */
els.tabs.forEach(tab => {
  tab.addEventListener("click", () => {
    els.tabs.forEach(t => { t.classList.remove("is-active"); t.setAttribute("aria-selected", "false"); });
    tab.classList.add("is-active");
    tab.setAttribute("aria-selected", "true");

    activeTab = tab.dataset.tab;
    Object.entries(els.panels).forEach(([key, panel]) => panel.classList.toggle("is-active", key === activeTab));
  });
});

/* ---------------- config auto-detect (mirrors the bot's own parser) ---------------- */
function extractConfigBlock(code) {
  const startMatch = code.match(/(?:module\.exports\.config\s*=|config\s*:)\s*\{/i);
  if (!startMatch) return null;
  const openIdx = startMatch.index + startMatch[0].length - 1;

  let depth = 0, inString = null;
  for (let i = openIdx; i < code.length; i++) {
    const ch = code[i], prev = code[i - 1];
    if (inString) {
      if (ch === inString && prev !== "\\") inString = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { inString = ch; continue; }
    if (ch === "{") depth++;
    if (ch === "}") { depth--; if (depth === 0) return code.slice(openIdx, i + 1); }
  }
  return null;
}

function parseConfig(code) {
  const block = extractConfigBlock(code || "");
  if (!block) return null;

  const str = (prop) => {
    const m = block.match(new RegExp(prop + "\\s*:\\s*['\"`]([^'\"`]*)['\"`]", "i"));
    return m ? m[1] : null;
  };
  const num = (prop) => {
    const m = block.match(new RegExp(prop + "\\s*:\\s*(\\d+)", "i"));
    return m ? m[1] : null;
  };

  const name = str("name");
  if (!name) return null;

  return {
    name,
    version: str("version"),
    author: str("author") || str("credits"),
    category: str("commandCategory") || str("category"),
    role: num("role"),
    description: str("shortDescription") || str("description"),
  };
}

function applyAutoDetect(code) {
  const meta = parseConfig(code);
  const autoBadge = document.getElementById("autoBadge");

  if (!meta) {
    autoBadge.innerHTML = `<span class="dot"></span> Waiting for a config block…`;
    updatePreview();
    updateChecklist();
    return;
  }

  autoBadge.innerHTML = `<span class="dot"></span> Detected "${meta.name}" — fields filled in`;

  const map = { name: meta.name, author: meta.author, category: meta.category, version: meta.version, role: meta.role, description: meta.description };
  Object.entries(map).forEach(([field, value]) => {
    if (value == null || touched.has(field)) return;
    const el = els[field];
    if (!el) return;
    el.value = value;
    const chip = document.querySelector(`.auto-chip[data-for="${field}"]`);
    if (chip) { chip.classList.add("show"); setTimeout(() => chip.classList.remove("show"), 1800); }
  });

  updatePreview();
  updateChecklist();
}

// Manual edits stop auto-detect from overwriting that field again.
["name", "author", "category", "version", "role"].forEach(field => {
  els[field].addEventListener("input", () => { touched.add(field); updatePreview(); updateChecklist(); });
});
els.description.addEventListener("input", updatePreview);

let debounceTimer = null;
els.codeInput.addEventListener("input", () => {
  currentCode = els.codeInput.value;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => applyAutoDetect(currentCode), 250);
});

els.pasteBtn.addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    els.codeInput.value = text;
    currentCode = text;
    applyAutoDetect(text);
  } catch (_) {
    showToast("Couldn't read the clipboard — paste manually with Ctrl/Cmd+V.", true);
  }
});

/* ---------------- file upload / drag & drop ---------------- */
async function handleFile(file) {
  if (!file || !file.name.endsWith(".js")) {
    showToast("Please choose a .js command file.", true);
    return;
  }
  const text = await file.text();
  currentCode = text;
  els.codeInput.value = text;
  els.dropzoneHint.textContent = `Loaded: ${file.name}`;
  applyAutoDetect(text);
}

els.fileInput.addEventListener("change", (e) => handleFile(e.target.files[0]));

["dragenter", "dragover"].forEach(evt =>
  els.dropzone.addEventListener(evt, (e) => { e.preventDefault(); els.dropzone.classList.add("is-drag"); })
);
["dragleave", "drop"].forEach(evt =>
  els.dropzone.addEventListener(evt, (e) => { e.preventDefault(); els.dropzone.classList.remove("is-drag"); })
);
els.dropzone.addEventListener("drop", (e) => handleFile(e.dataTransfer.files[0]));

/* ---------------- live preview ---------------- */
const roleLabels = { "0": "role 0 · everyone", "1": "role 1 · group admin", "2": "role 2 · bot admin" };

function updatePreview() {
  els.prevName.textContent = els.name.value.trim() || "unnamed‑command";
  els.prevDesc.textContent = els.description.value.trim() || "Your command's description will show up here as you type.";
  els.prevCategory.textContent = (els.category.value.trim() || "uncategorized").toLowerCase();
  els.prevVersion.textContent = "v" + (els.version.value.trim() || "1.0.0");
  els.prevAuthor.textContent = "by " + (els.author.value.trim() || "Unknown");
  els.prevRole.textContent = roleLabels[els.role.value] || `role ${els.role.value}`;
}

function updateChecklist() {
  const state = {
    name: !!els.name.value.trim(),
    author: !!els.author.value.trim(),
    category: !!els.category.value.trim(),
    code: !!currentCode.trim(),
  };
  els.checklist.querySelectorAll("li").forEach(li => {
    li.classList.toggle("done", !!state[li.dataset.check]);
  });
}

/* ---------------- toast ---------------- */
let toastTimer = null;
function showToast(message, isError = false) {
  els.toast.innerHTML = `<span class="toast-dot"></span>${message}`;
  els.toast.classList.toggle("error", isError);
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), 4200);
}

/* ---------------- submit ---------------- */
els.submitBtn.addEventListener("click", async () => {
  const name = els.name.value.trim();
  const author = els.author.value.trim();
  const category = els.category.value.trim();
  const version = els.version.value.trim() || "1.0.0";
  const role = els.role.value;
  const description = els.description.value.trim();
  const rawCode = currentCode.trim();

  if (!name) return showToast("Command name is required.", true);
  if (!author) return showToast("Author is required.", true);
  if (!category) return showToast("Category is required.", true);
  if (!rawCode) return showToast("Write or upload the command's code first.", true);

  els.submitBtn.disabled = true;
  els.submitBtn.classList.add("is-loading");

  try {
    const response = await fetch("/api/store/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, author, category, version, role, description, rawCode, isFeatured: false }),
    });

    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { throw new Error(text); }
    if (!response.ok) throw new Error(data.message || "Upload failed.");

    showToast(data.message || "Uploaded to Riyad Store.");

    // Reset for the next command, keep the tab the user was on
    ["name", "author", "category", "description"].forEach(f => { els[f].value = ""; touched.delete(f); });
    els.version.value = "1.0.0"; touched.delete("version");
    els.role.value = "0"; touched.delete("role");
    els.codeInput.value = "";
    currentCode = "";
    els.dropzoneHint.textContent = "Only .js command files";
    updatePreview();
    updateChecklist();
  } catch (err) {
    showToast(err.message || "Something went wrong.", true);
  }

  els.submitBtn.disabled = false;
  els.submitBtn.classList.remove("is-loading");
});

updatePreview();
updateChecklist();
