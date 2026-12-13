// Values the page and the hosts share without constructing validation schemas.
import type { ErrorBody, Settings } from "./model.ts";

export const DEFAULT_SETTINGS: Settings = {
  windowSeconds: 600,
  laneLimit: 4,
  quickLimit: 100,
  price: { clipExtra: 5, soundExtra: 5, picture: 5, page: 60, unknown: 30 },
  heldLanes: [],
  notNowMinutes: 30,
  theme: { follow: "system", light: "paper", dark: "room" },
  notify: { enabled: true, minGapMinutes: 5, held: true },
};

/** The short code's alphabet: no 0, O, 1, I or L, which are easy to mix up. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^0-9A-Z]/g, "");
}

export function badgeCount(
  scopes: readonly string[],
  counts: { window: number; waiting: number; held: number; quick?: number },
): number | null {
  if (scopes.includes("answer")) return counts.window + counts.waiting + (counts.quick ?? 0);
  if (scopes.includes("review")) return counts.held;
  return null;
}

export const ERROR_CODES = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  lane_full: 409,
  superseded: 409,
  missing_blob: 409,
  closed: 503,
  internal: 500,
  unreachable: 503,
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

export class ShowbyError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;
  readonly replacedBy?: number;

  constructor(
    code: ErrorCode,
    message: string,
    extra: { hint?: string; replacedBy?: number } = {},
  ) {
    super(message);
    this.name = "ShowbyError";
    this.code = code;
    this.hint = extra.hint;
    this.replacedBy = extra.replacedBy;
  }

  get status(): number {
    return ERROR_CODES[this.code];
  }

  toBody(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        hint: this.hint,
        replacedBy: this.replacedBy,
      },
    };
  }
}
