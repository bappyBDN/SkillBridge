/**
 * Tiny registry of editors with unsaved changes (FUNC-12).
 *
 * An editor marks itself dirty with setUnsavedChanges(key, true) and clears
 * the flag when it saves or unmounts. The app shell calls
 * confirmDiscardUnsaved(message) before in-app navigation; the browser's own
 * beforeunload prompt covers reloads and closing the tab while anything is
 * dirty.
 */
const dirty = new Set();
let listening = false;

function onBeforeUnload(event) {
  if (!dirty.size) return undefined;
  event.preventDefault();
  // Older browsers need a returnValue; the text itself is not shown.
  event.returnValue = "";
  return "";
}

function syncListener() {
  if (typeof window === "undefined") return;
  if (dirty.size && !listening) {
    window.addEventListener("beforeunload", onBeforeUnload);
    listening = true;
  } else if (!dirty.size && listening) {
    window.removeEventListener("beforeunload", onBeforeUnload);
    listening = false;
  }
}

export function setUnsavedChanges(key, isDirty) {
  if (isDirty) dirty.add(key);
  else dirty.delete(key);
  syncListener();
}

export function hasUnsavedChanges() {
  return dirty.size > 0;
}

/**
 * Ask before leaving when something is unsaved. Returns true when it is fine
 * to navigate (nothing dirty, or the person chose to discard). Discarding
 * clears every flag so the next navigation does not ask again.
 */
export function confirmDiscardUnsaved(message) {
  if (!dirty.size) return true;
  const ok = typeof window !== "undefined" && typeof window.confirm === "function"
    ? window.confirm(message || "You have unsaved changes. Leave this page and discard them?")
    : true;
  if (ok) {
    dirty.clear();
    syncListener();
  }
  return ok;
}
