import type { EnvironmentId } from "@t3tools/contracts";

export interface DeviceDiscoveryToastItem {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

let currentToast: DeviceDiscoveryToastItem | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

export function readDeviceDiscoveryToast(): DeviceDiscoveryToastItem | null {
  return currentToast;
}

export function subscribeDeviceDiscoveryToast(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function pushDeviceDiscoveryToast(item: DeviceDiscoveryToastItem): void {
  currentToast = item;
  notify();
}

export function dismissDeviceDiscoveryToast(environmentId?: EnvironmentId): void {
  if (
    currentToast === null ||
    (environmentId !== undefined && currentToast.environmentId !== environmentId)
  ) {
    return;
  }
  currentToast = null;
  notify();
}
