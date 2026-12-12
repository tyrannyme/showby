import { sha256Hex } from "../lib/sha256.ts";

/** An install can straddle a deployment. Keep the exact response we checked
 * so the offline page always names this worker's entry script. */
export async function verifiedIndex(response: Response, expected: string): Promise<Response> {
  if (!response.ok) throw new Error("Could not load the offline page.");
  const bytes = new Uint8Array(await response.clone().arrayBuffer());
  if ((await sha256Hex(bytes)) !== expected)
    throw new Error("The offline page changed during installation.");
  return response;
}
