// What a host passes to the server, and what it gets back.
import type { Blobs, Core, Hasher } from "@showby/core";
import type { Actor } from "@showby/protocol";

export interface AppDeps {
  core: Core;
  blobs: Blobs;
  host: "local" | "cloudflare";
  version: string;
  /**
   * Open mode: the person's own machine. Every request is the person and no
   * token is needed, but only requests whose Host header is a loopback name
   * are served, so a proxy or a rebinding page cannot reach it.
   */
  open: boolean;
  /**
   * Remote mode: the secret that acts as the person, from the environment.
   * If it is missing, shorter than 24 characters or a known placeholder, the
   * server answers every request with the `closed` error (W6).
   */
  personToken?: string;
  /**
   * Makes a SHA-256 hasher for checking an upload against its name. Defaults
   * to the core's pure TypeScript one; a host with a native one passes it.
   */
  sha256?: () => Hasher;
  /** The page's files. Return null to fall through to a 404. */
  assets?: (request: Request) => Promise<Response | null>;
}

export interface App {
  /** Handle everything except the WebSocket upgrade at /api/live. */
  fetch(request: Request): Promise<Response>;
  /** Who is calling, from the bearer token or session cookie. Null if nobody. */
  authenticate(request: Request): Actor | null;
  /** Call `listener` with the new sequence number after every change. Returns unsubscribe. */
  onChange(listener: (seq: number) => void): () => void;
}

// createApp(deps: AppDeps): App is exported from ./app.ts
