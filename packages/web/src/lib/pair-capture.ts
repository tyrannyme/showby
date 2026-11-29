// Imported first by main.tsx, so that on /pair the secret is taken out of the
// address before any other module runs, any request is made or anything is
// drawn (pair-route.ts). It stays in this module's memory until it is sent.
import { createPairOnce, takeSecret } from "./pair-route.ts";

export const pairLink = createPairOnce(
  typeof location === "undefined" ? null : takeSecret(location, history),
);
