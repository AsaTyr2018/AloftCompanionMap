const elements = Object.fromEntries([...document.querySelectorAll("[id]")].map(element => [element.id, element]));
let status = null;
let selectedSandboxId = null;
let operationRunning = false;

function selectedMode() {
  return document.querySelector('input[name="configuration-mode"]:checked')?.value || "preset";
}

function buildSelection() {
  if (selectedMode() === "preset") {
    return { mode: "preset", preset: document.querySelector('input[name="preset"]:checked')?.value || "builder" };
  }
  return {
    mode: "custom",
    custom: Object.fromEntries([...document.querySelectorAll("[data-option]")].map(input => [input.dataset.option, input.checked]))
  };
}

function acknowledged() {
  return elements["source-readonly"].checked && elements.acknowledgement.value.trim() === "I UNDERSTAND";
}

function selectedSandbox() {
  return status?.sandboxes?.find(sandbox => sandbox.id === selectedSandboxId) || null;
}

function updateActionState() {
  const sandbox = selectedSandbox();
  const canOperate = status?.available && acknowledged() && !operationRunning && !status.operationRunning;
  elements["apply-operation"].disabled = !canOperate;
  elements["apply-label"].textContent = sandbox ? "APPLY AS NEW REVISION" : "CREATE SANDBOX COPY";
  elements["selected-target"].textContent = sandbox ? sandbox.name.toUpperCase() : "NEW SANDBOX";
  elements["selected-target-detail"].textContent = sandbox
    ? `${sandbox.worldFolderName} · ${sandbox.revisions.length} revisions`
    : "World + character + Home Island";
  elements["sandbox-name"].disabled = Boolean(sandbox);
  elements["revision-card"].hidden = !sandbox;
  renderRevisions(sandbox);
}

function switchMode(mode) {
  const preset = mode === "preset";
  elements["preset-options"].hidden = !preset;
  elements["preset-options"].disabled = !preset;
  elements["custom-options"].hidden = preset;
  elements["custom-options"].disabled = preset;
  if (preset) {
    for (const input of document.querySelectorAll("[data-option]")) input.checked = false;
    if (!document.querySelector('input[name="preset"]:checked')) {
      const defaultPreset = document.querySelector('input[name="preset"][value="builder"]');
      if (defaultPreset) defaultPreset.checked = true;
    }
  } else {
    for (const input of document.querySelectorAll('input[name="preset"]')) input.checked = false;
  }
}

function formatDate(value) {
  if (!value) return "Unknown time";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function renderSandboxes() {
  const sandboxes = status?.sandboxes || [];
  if (!sandboxes.length) {
    selectedSandboxId = null;
    elements["sandbox-list"].innerHTML = '<p class="empty-note">No sandbox created yet.</p>';
    return;
  }
  if (selectedSandboxId && !sandboxes.some(item => item.id === selectedSandboxId)) selectedSandboxId = null;
  elements["sandbox-list"].replaceChildren(...sandboxes.map(sandbox => {
    const label = document.createElement("label");
    label.className = `sandbox-entry${sandbox.id === selectedSandboxId ? " selected" : ""}`;
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "sandbox";
    input.value = sandbox.id;
    input.checked = sandbox.id === selectedSandboxId;
    input.addEventListener("change", () => {
      selectedSandboxId = sandbox.id;
      renderSandboxes();
      updateActionState();
    });
    const title = document.createElement("b");
    title.textContent = sandbox.name;
    const detail = document.createElement("small");
    detail.textContent = `${sandbox.revisions.length} revisions · updated ${formatDate(sandbox.updatedAt)}`;
    label.append(input, title, detail);
    return label;
  }));
  const create = document.createElement("label");
  create.className = `sandbox-entry${selectedSandboxId ? "" : " selected"}`;
  const input = document.createElement("input");
  input.type = "radio";
  input.name = "sandbox";
  input.checked = !selectedSandboxId;
  input.addEventListener("change", () => { selectedSandboxId = null; renderSandboxes(); updateActionState(); });
  const title = document.createElement("b");
  title.textContent = "+ Create another sandbox";
  const detail = document.createElement("small");
  detail.textContent = "Creates a new isolated world and character pair.";
  create.append(input, title, detail);
  elements["sandbox-list"].append(create);
}

function renderRevisions(sandbox) {
  if (!sandbox) return;
  const revisions = [...sandbox.revisions].reverse();
  elements["revision-count"].textContent = `${revisions.length} REVISION${revisions.length === 1 ? "" : "S"}`;
  elements["revision-list"].replaceChildren(...revisions.map(revision => {
    const row = document.createElement("div");
    row.className = "revision-entry";
    const number = document.createElement("span");
    number.className = "revision-number";
    number.textContent = `#${String(revision.number).padStart(3, "0")}`;
    const text = document.createElement("span");
    const title = document.createElement("b");
    title.textContent = revision.label;
    const date = document.createElement("small");
    date.textContent = formatDate(revision.createdAt);
    text.append(title, date);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "RESTORE";
    button.disabled = operationRunning || !acknowledged();
    button.addEventListener("click", () => restoreRevision(sandbox.id, revision.id));
    row.append(number, text, button);
    return row;
  }));
}

function renderStatus() {
  const current = status?.current;
  elements["source-world"].textContent = current?.worldName || "No savegame available";
  elements["source-profile"].textContent = current?.profile || "—";
  elements["source-id"].textContent = current?.worldId || "—";
  elements["source-state"].textContent = current?.isSandbox ? "SANDBOX SELECTED" : "READ ONLY";
  elements["source-state"].style.color = current?.isSandbox ? "#f0a646" : "#9cff61";
  elements["footer-state"].textContent = status?.inWorld ? "Aloft is currently in a world" : "Sandbox target is not reported as loaded";
  renderSandboxes();
  updateActionState();
}

async function refreshStatus() {
  const response = await fetch("/api/modifier/status", { cache: "no-store" });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Modifier status could not be loaded.");
  status = payload;
  renderStatus();
}

function setMessage(message, type = "") {
  elements["operation-message"].textContent = message;
  elements["operation-message"].className = `operation-message${type ? ` ${type}` : ""}`;
}

async function requestOperation(endpoint, payload) {
  operationRunning = true;
  updateActionState();
  setMessage("Creating a verified staging copy. Do not close the Companion Map …");
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        selection: buildSelection(),
        acknowledgement: elements.acknowledgement.value.trim(),
        sourceReadOnly: elements["source-readonly"].checked
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Sandbox operation failed.");
    setMessage("Operation completed and verified. Aloft can now discover the sandbox save.", "success");
    await refreshStatus();
    if (result.sandboxId) selectedSandboxId = result.sandboxId;
    await refreshStatus();
  } catch (error) {
    setMessage(error.message, "error");
  } finally {
    operationRunning = false;
    updateActionState();
  }
}

async function applyOperation() {
  const sandbox = selectedSandbox();
  if (!sandbox) {
    await requestOperation("/api/modifier/create", { name: elements["sandbox-name"].value.trim() });
  } else {
    await requestOperation("/api/modifier/apply", { sandboxId: sandbox.id });
  }
}

async function restoreRevision(sandboxId, revisionId) {
  if (!window.confirm("Restore this internal revision to the selected sandbox? The original source save will not be touched.")) return;
  await requestOperation("/api/modifier/restore", { sandboxId, revisionId });
}

for (const radio of document.querySelectorAll('input[name="configuration-mode"]')) {
  radio.addEventListener("change", () => switchMode(radio.value));
}
elements["source-readonly"].addEventListener("change", updateActionState);
elements.acknowledgement.addEventListener("input", updateActionState);
elements["refresh-status"].addEventListener("click", () => refreshStatus().catch(error => setMessage(error.message, "error")));
elements["apply-operation"].addEventListener("click", applyOperation);

switchMode("preset");
refreshStatus().catch(error => setMessage(error.message, "error"));
