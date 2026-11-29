// A QR code as a matrix of modules, for the command line and the page to draw.
import { encode } from "uqr";

/**
 * The QR code for `text`: rows of modules, true for dark. It has no quiet
 * zone; whoever draws it adds one (four modules is the standard).
 */
export function qr(text: string): boolean[][] {
  return encode(text, { ecc: "M", border: 0 }).data;
}
