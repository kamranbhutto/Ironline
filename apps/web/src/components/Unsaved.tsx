import { useEffect, useId, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { tr } from "../i18n/index.ts";
import { Button, Modal } from "./ui.tsx";

/*
 * One guard for every form: a page says "I hold unsaved work" with useUnsaved(dirty), and leaving
 * by a link, the search box, the Back button, the language switch or closing the tab asks first.
 */

const holders = new Set<string>();
let ask: ((go: () => void) => void) | null = null;
/** Where this page sits in the browser history (React Router keeps the number in history.state). */
let here = 0;
let letThrough = false;

/** Run `go` now, or after the person agrees to lose the unsaved work. */
export function leave(go: () => void) {
  if (holders.size && ask) ask(go);
  else go();
}

export function useUnsaved(dirty: boolean) {
  const id = useId();
  useEffect(() => {
    if (!dirty) return;
    holders.add(id);
    return () => void holders.delete(id);
  }, [dirty, id]);
}

window.addEventListener("beforeunload", (e) => {
  if (holders.size) e.preventDefault();
});

// This listener is added before the router's own, so it can hold a Back or Forward until asked.
window.addEventListener("popstate", (e) => {
  if (letThrough) {
    letThrough = false;
    // Coming back to the page we never left: nothing for the router to do.
    if ((history.state?.idx ?? 0) === here) e.stopImmediatePropagation();
    return;
  }
  const delta = here - (history.state?.idx ?? 0);
  if (!holders.size || !ask || !delta) return;
  e.stopImmediatePropagation();
  letThrough = true;
  history.go(delta);
  ask(() => {
    letThrough = true;
    history.go(-delta);
  });
});

export function UnsavedGuard() {
  const [go, setGo] = useState<(() => void) | null>(null);
  const nav = useNavigate();
  const at = useLocation();
  useEffect(() => {
    here = history.state?.idx ?? 0;
  }, [at]);
  useEffect(() => {
    ask = (fn) => setGo(() => fn);
    const onClick = (e: MouseEvent) => {
      if (!holders.size || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element).closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const to = new URL(a.href, location.href);
      // The same page with another tab keeps the form; files open or download beside it.
      if (to.origin !== location.origin || to.pathname === location.pathname || to.pathname.startsWith("/api/")) return;
      e.preventDefault();
      e.stopPropagation();
      setGo(() => () => nav(to.pathname + to.search + to.hash));
    };
    document.addEventListener("click", onClick, true);
    return () => {
      ask = null;
      document.removeEventListener("click", onClick, true);
    };
  }, [nav]);
  return (
    <Modal open={!!go} title={tr("Leave without saving?")} onClose={() => setGo(null)}>
      <p className="text-sm">{tr("Your changes on this page are not saved yet. If you leave now, they are lost.")}</p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button
          variant="ghost"
          onClick={() => {
            const f = go;
            setGo(null);
            holders.clear();
            f?.();
          }}
        >
          {tr("Leave without saving")}
        </Button>
        <Button variant="primary" onClick={() => setGo(null)}>{tr("Stay on this page")}</Button>
      </div>
    </Modal>
  );
}
