import { useCallback, useEffect, useState, type RefObject } from "react";

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "");

export type ViewportTier = "phone" | "tablet" | "desktop";

function readViewportTier(): ViewportTier {
  if (typeof window === "undefined") return "desktop";
  const w = window.innerWidth;
  if (w < 640) return "phone";
  if (w < 1024) return "tablet";
  return "desktop";
}

export function useViewportAndShortcuts({
  navSheetOpen,
  setNavSheetOpen,
  workbenchOpen,
  toggleWorkbench,
  extraModalOpen = false,
  commandOpen,
  setCommandOpen,
  setFocusTrigger,
  mobileMenuBtnRef,
  railExpandBtnRef,
  navSheetRef,
}: {
  navSheetOpen: boolean;
  setNavSheetOpen: (open: boolean) => void;
  workbenchOpen: boolean;
  toggleWorkbench: () => void;
  extraModalOpen?: boolean;
  commandOpen: boolean;
  setCommandOpen: (fn: (cur: boolean) => boolean) => void;
  setFocusTrigger: (fn: (n: number) => number) => void;
  mobileMenuBtnRef: RefObject<HTMLButtonElement | null>;
  railExpandBtnRef: RefObject<HTMLButtonElement | null>;
  navSheetRef: RefObject<HTMLDivElement | null>;
}) {
  const [tier, setTier] = useState<ViewportTier>(readViewportTier);
  const [dark, setDark] = useState(() =>
    typeof document === "undefined" ? false : document.documentElement.classList.contains("dark"),
  );
  const [reducedTransparency, setReducedTransparency] = useState(() =>
    typeof document === "undefined"
      ? false
      : document.documentElement.getAttribute("data-transparency") === "reduced",
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      const next = readViewportTier();
      setTier(next);
      if (next === "desktop") setNavSheetOpen(false);
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, [setNavSheetOpen]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    try {
      localStorage.setItem("silan-theme", dark ? "dark" : "light");
    } catch {
      /* ignore */
    }
  }, [dark]);

  useEffect(() => {
    if (reducedTransparency) {
      document.documentElement.setAttribute("data-transparency", "reduced");
    } else {
      document.documentElement.removeAttribute("data-transparency");
    }
    try {
      localStorage.setItem("silan-transparency", reducedTransparency ? "reduced" : "default");
    } catch {
      /* ignore */
    }
  }, [reducedTransparency]);

  const toggleDark = useCallback(() => {
    const root = document.documentElement;
    root.classList.add("theme-switching");
    setDark((cur) => !cur);
    window.requestAnimationFrame(() => root.classList.remove("theme-switching"));
  }, []);

  const closeNavSheet = useCallback(() => {
    setNavSheetOpen(false);
    window.requestAnimationFrame(() => {
      const target = tier === "phone" ? mobileMenuBtnRef.current : railExpandBtnRef.current;
      target?.focus();
    });
  }, [setNavSheetOpen, tier, mobileMenuBtnRef, railExpandBtnRef]);

  useEffect(() => {
    if (!navSheetOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const raf = window.requestAnimationFrame(() => {
      navSheetRef.current?.querySelector<HTMLElement>("button")?.focus();
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeNavSheet();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [navSheetOpen, closeNavSheet, navSheetRef]);

  const isDesktop = tier === "desktop";
  const isOverlayWorkbench = workbenchOpen && !isDesktop;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return;
      const modalBlocking = navSheetOpen || isOverlayWorkbench || extraModalOpen;

      const paletteTrigger = IS_MAC
        ? e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "k"
        : e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "k";
      if (paletteTrigger && !modalBlocking) {
        e.preventDefault();
        setCommandOpen((o) => !o);
        return;
      }

      const isBackslashKey = e.key === "\\" || e.key === "|" || e.code === "Backslash";
      const workbenchShortcut = IS_MAC
        ? e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey && isBackslashKey
        : e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && isBackslashKey;
      if (workbenchShortcut && !extraModalOpen && !commandOpen && !navSheetOpen) {
        e.preventDefault();
        toggleWorkbench();
        return;
      }

      if (commandOpen || modalBlocking) return;

      const target = e.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);

      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditable) {
        e.preventDefault();
        setFocusTrigger((n) => n + 1);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    commandOpen,
    navSheetOpen,
    isOverlayWorkbench,
    extraModalOpen,
    setCommandOpen,
    setFocusTrigger,
    toggleWorkbench,
  ]);

  return {
    tier,
    isDesktop,
    isOverlayWorkbench,
    dark,
    toggleDark,
    reducedTransparency,
    setReducedTransparency,
    closeNavSheet,
  };
}
