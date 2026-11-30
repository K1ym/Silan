export interface PlatformClient {
  readonly bootstrap: { readonly user: { readonly id: string; readonly displayName: string } };
  readonly files: null;
}

export function createPlatformClient(memberId: string): PlatformClient {
  return { files: null, bootstrap: { user: { id: memberId, displayName: memberId } } };
}
