const fresh = new Set<string>();

export function markFresh(databaseId: string): void {
  fresh.add(databaseId);
}

export function consumeFresh(databaseId: string): boolean {
  return fresh.delete(databaseId);
}
