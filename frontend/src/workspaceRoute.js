/**
 * Hash routes for the signed-in workspaces (IS-05, IS-03).
 *
 *   #/candidate/<section>[/<param>]   e.g. #/candidate/jobs/<jobId>
 *   #/company/<section>[/<param>]
 *   #/admin/<section>[/<param>]
 *   #/jobs/<jobId>                     public, shareable job link
 *
 * Every page change pushes a history entry, so the address bar always names
 * the page and Back / Forward, refresh, bookmarks and shared links work.
 * Hashes that are not routes (landing anchors such as #faq, #signin) are left
 * alone. Hash routing keeps working on static hosting without server rewrites.
 */
import { useCallback, useEffect, useRef, useState } from "react";

export const WORKSPACES = ["candidate", "company", "admin"];
const ROUTE_RE = /^#\/(candidate|company|admin)(?:\/([\w-]+))?(?:\/([^/?#]+))?\/?$/;
const PUBLIC_JOB_RE = /^#\/jobs\/([\w-]{1,100})\/?$/;
const AFTER_LOGIN_KEY = "sb_after_login";

const safeDecode = (value) => {
  try { return decodeURIComponent(value); } catch { return ""; }
};

/** { workspace, section, param } or null when the hash is not a workspace route. */
export function parseWorkspaceRoute(hash) {
  const match = String(hash || "").match(ROUTE_RE);
  if (!match) return null;
  return { workspace: match[1], section: match[2] || "", param: match[3] ? safeDecode(match[3]) : "" };
}

export function workspaceHash(workspace, section, param = "") {
  return `#/${workspace}/${section}${param ? "/" + encodeURIComponent(param) : ""}`;
}

/** Job id of a public job link (#/jobs/<id>), or null. */
export function publicJobIdFromHash(hash) {
  const match = String(hash || "").match(PUBLIC_JOB_RE);
  return match ? match[1] : null;
}

export const publicJobHash = (jobId) => `#/jobs/${encodeURIComponent(jobId)}`;

/** Absolute share link for a job; works signed in or out. */
export function jobShareUrl(jobId, loc = globalThis.location) {
  const base = loc ? `${loc.origin}${loc.pathname}${loc.search}` : "";
  return base + publicJobHash(jobId);
}

/** Remember a deep link opened while signed out; it is restored after sign-in. */
export function rememberRouteForLogin(hash) {
  try { sessionStorage.setItem(AFTER_LOGIN_KEY, hash); } catch { /* storage blocked */ }
}

/** The remembered route, read once. */
export function takeRouteAfterLogin() {
  try {
    const target = sessionStorage.getItem(AFTER_LOGIN_KEY) || "";
    sessionStorage.removeItem(AFTER_LOGIN_KEY);
    return target;
  } catch {
    return "";
  }
}

const examLive = () => typeof document !== "undefined" && document.body.classList.contains("exam-live");

function readRoute(workspace, fallback) {
  const route = parseWorkspaceRoute(globalThis.location?.hash);
  if (route && route.workspace === workspace && route.section) {
    return { section: route.section, param: route.param, explicit: true };
  }
  return { section: fallback, param: "", explicit: false };
}

/**
 * Current section of one workspace, kept in step with the URL.
 *
 * - ``navigate(section, param, { replace })`` changes page and pushes (or
 *   replaces) a history entry.
 * - Back / Forward and hand-edited URLs update the section.
 * - ``canLeave(next)`` may veto a Back/Forward step (unsaved edits); a live
 *   proctored exam always vetoes it, so Back can never drop a candidate out
 *   of their exam.
 * - ``explicit`` is true when the section came from the URL, not the fallback.
 */
export function useWorkspaceRoute(workspace, fallback, { canLeave } = {}) {
  const [route, setRoute] = useState(() => readRoute(workspace, fallback));
  const routeRef = useRef(route);
  routeRef.current = route;
  const canLeaveRef = useRef(canLeave);
  canLeaveRef.current = canLeave;

  const navigate = useCallback((section, param = "", { replace = false } = {}) => {
    const next = { section, param: param ? String(param) : "" };
    const hash = workspaceHash(workspace, next.section, next.param);
    if (globalThis.location?.hash !== hash) {
      if (replace) history.replaceState(history.state, "", hash);
      else history.pushState(null, "", hash);
    }
    const current = routeRef.current;
    if (current.section !== next.section || current.param !== next.param) {
      const value = { ...next, explicit: true };
      routeRef.current = value;
      setRoute(value);
    }
  }, [workspace]);

  // Show the current page in the address bar from the first render (the
  // sign-in page left #signin there).
  useEffect(() => {
    const { section, param } = routeRef.current;
    const hash = workspaceHash(workspace, section, param);
    if (globalThis.location?.hash !== hash) history.replaceState(history.state, "", hash);
  }, [workspace]);

  useEffect(() => {
    const onChange = () => {
      const parsed = parseWorkspaceRoute(location.hash);
      const current = routeRef.current;
      const currentHash = workspaceHash(workspace, current.section, current.param);
      if (!parsed) return; // an in-page anchor, not a route
      if (parsed.workspace !== workspace || !parsed.section) {
        history.replaceState(history.state, "", currentHash);
        return;
      }
      if (parsed.section === current.section && parsed.param === current.param) return;
      const next = { section: parsed.section, param: parsed.param, explicit: true };
      if (examLive() || (canLeaveRef.current && canLeaveRef.current(next) === false)) {
        // Put the page the user is still on back into the address bar.
        history.pushState(null, "", currentHash);
        return;
      }
      routeRef.current = next;
      setRoute(next);
    };
    window.addEventListener("popstate", onChange);
    window.addEventListener("hashchange", onChange);
    return () => {
      window.removeEventListener("popstate", onChange);
      window.removeEventListener("hashchange", onChange);
    };
  }, [workspace]);

  return { section: route.section, param: route.param, explicit: route.explicit, navigate };
}

/** Skip-link handler: focus the main region without touching the URL. */
export function focusMainContent(event, id) {
  event.preventDefault();
  const target = document.getElementById(id);
  if (!target) return;
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus();
  target.scrollIntoView?.({ block: "start" });
}
