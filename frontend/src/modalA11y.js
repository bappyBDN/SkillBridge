import { useEffect } from "react";
import { dialogOpener } from "./browserSupport.js";

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

export const focusableIn = (root) =>
  Array.from(root?.querySelectorAll?.(FOCUSABLE) || []).filter(
    (el) => !el.closest("[inert]") && (el.offsetParent !== null || el === document.activeElement || el.getClientRects?.().length),
  );

/**
 * Modal isolation for overlays that cannot be a native <dialog> (A11Y-03,
 * A11Y-06): while `active`, every sibling of the overlay (walking up to
 * <body>) is made `inert`, focus moves into the overlay, Tab is kept inside it
 * and focus returns to the previously focused element on close.
 *
 * @param ref        ref to the overlay root element
 * @param active     whether the overlay is shown
 * @param initialRef optional ref of the element to focus first
 */
export function useModalIsolation(ref, active, initialRef) {
  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return undefined;
    const opener = dialogOpener();
    const inerted = [];
    let node = root;
    while (node && node.parentElement && node !== document.body) {
      for (const sibling of Array.from(node.parentElement.children)) {
        if (sibling === node || sibling.tagName === "SCRIPT" || sibling.hasAttribute("inert")) continue;
        // Keep other live regions (toasts) and native dialogs reachable.
        if (sibling.matches?.("[aria-live], dialog[open]")) continue;
        sibling.setAttribute("inert", "");
        inerted.push(sibling);
      }
      node = node.parentElement;
    }
    const focusFirst = () => {
      const target = initialRef?.current || focusableIn(root)[0] || root;
      if (target === root && !root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
      target.focus?.({ preventScroll: true });
    };
    // Wait one frame so conditionally rendered children exist.
    const raf = requestAnimationFrame(focusFirst);
    const onKey = (event) => {
      if (event.key !== "Tab") return;
      const items = focusableIn(root);
      if (!items.length) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !root.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    const onFocusIn = (event) => {
      if (!root.contains(event.target)) focusFirst();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocusIn);
      inerted.forEach((el) => el.removeAttribute("inert"));
      if (opener && opener !== document.body && document.contains(opener)) opener.focus?.({ preventScroll: true });
    };
  }, [ref, active, initialRef]);
}
