import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "silan_imported_models_v1";
const CHANGE_EVENT = "silan:imported-models-change";

interface StoredEntry {
  readonly models: ReadonlyArray<string>;
  readonly updatedAt: number;
}

type StoredCatalog = Record<string, StoredEntry>;

const EMPTY_MODELS: ReadonlyArray<string> = [];

let cachedRaw: string | null | undefined;
let cachedCatalog: StoredCatalog = {};

function normalizeBaseUrlKey(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "").toLowerCase();
}

function silanImportedModelsKey(environmentId: EnvironmentId, baseUrl: string): string {
  return `${environmentId}::${normalizeBaseUrlKey(baseUrl)}`;
}

function readCatalog(): StoredCatalog {
  if (typeof window === "undefined") return cachedCatalog;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedCatalog;
    cachedRaw = raw;
    if (!raw) {
      cachedCatalog = {};
      return cachedCatalog;
    }
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      cachedCatalog = {};
      return cachedCatalog;
    }
    const next: StoredCatalog = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
      const models = (value as { models?: unknown }).models;
      const updatedAt = (value as { updatedAt?: unknown }).updatedAt;
      if (!Array.isArray(models)) continue;
      const cleaned = Array.from(
        new Set(
          models
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter((item) => item.length > 0),
        ),
      );
      next[key] = {
        models: cleaned,
        updatedAt: typeof updatedAt === "number" && Number.isFinite(updatedAt) ? updatedAt : 0,
      };
    }
    cachedCatalog = next;
    return cachedCatalog;
  } catch {
    return cachedCatalog;
  }
}

function readImportedSilanModels(
  environmentId: EnvironmentId,
  baseUrl: string,
): ReadonlyArray<string> {
  const catalog = readCatalog();
  return catalog[silanImportedModelsKey(environmentId, baseUrl)]?.models ?? EMPTY_MODELS;
}

export function writeImportedSilanModels(
  environmentId: EnvironmentId,
  baseUrl: string,
  models: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const cleaned = Array.from(
    new Set(models.map((item) => item.trim()).filter((item) => item.length > 0)),
  );
  if (typeof window === "undefined") return cleaned;
  const catalog = { ...readCatalog() };
  const key = silanImportedModelsKey(environmentId, baseUrl);
  if (cleaned.length === 0) {
    delete catalog[key];
  } else {
    catalog[key] = { models: cleaned, updatedAt: Date.now() };
  }
  try {
    const serialized = JSON.stringify(catalog);
    window.localStorage.setItem(STORAGE_KEY, serialized);
    cachedRaw = serialized;
    cachedCatalog = catalog;
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
  return cleaned;
}

function subscribe(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) {
      cachedRaw = undefined;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, listener);
  };
}

export function useImportedSilanModels(
  environmentId: EnvironmentId | null,
  baseUrl: string | null | undefined,
): ReadonlyArray<string> {
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!environmentId || !baseUrl?.trim()) return EMPTY_MODELS;
      return readImportedSilanModels(environmentId, baseUrl);
    },
    () => EMPTY_MODELS,
  );
}
