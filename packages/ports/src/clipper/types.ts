export class ClipperSsrfBlockedError extends Error {
  readonly code: string;
  readonly target: string;

  constructor(code: string, target: string, message: string) {
    super(message);
    this.name = "ClipperSsrfBlockedError";
    this.code = code;
    this.target = target;
  }
}

export class ClipperFetchError extends Error {
  readonly code: string;
  readonly httpStatus?: number;

  constructor(code: string, message: string, httpStatus?: number) {
    super(message);
    this.name = "ClipperFetchError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type DnsLookupFn = (hostname: string) => Promise<readonly ResolvedAddress[]>;

export interface ClipperTransportRequest {
  readonly url: URL;
  readonly pinnedAddress: ResolvedAddress;
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}

export interface ClipperTransportResponse {
  readonly statusCode: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: Buffer;
}

export type ClipperHttpTransport = (req: ClipperTransportRequest) => Promise<ClipperTransportResponse>;

export interface SafeFetchResult {
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly statusCode: number;
  readonly contentType: string;
  readonly body: Buffer;
  readonly redirectCount: number;
}
