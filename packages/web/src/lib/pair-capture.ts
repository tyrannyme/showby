// Imported first by main.tsx, so that on /pair, or on a shared link's /shared, the secret is taken
// out of the address before any other module runs, any request is made or anything is drawn
// (pair-route.ts). It stays in this module's memory until it is sent.
import { SHARED_PATH } from "@showby/protocol";
import { createPairOnce, takeSecret } from "./pair-route.ts";

const here = typeof location === "undefined" ? null : location;

export const pairLink = createPairOnce(here && takeSecret(here, history));
/** A friend's link: spent on a guest cookie, which a reload of /shared then uses. */
export const shareLink = createPairOnce(here && takeSecret(here, history, SHARED_PATH));
