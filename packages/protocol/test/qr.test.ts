import { expect, test } from "bun:test";
import { qr } from "../src/index.ts";

/** A finder pattern: a 7×7 dark ring around a light ring around a 3×3 dark square. */
function isFinder(matrix: boolean[][], top: number, left: number): boolean {
  for (let y = 0; y < 7; y++) {
    for (let x = 0; x < 7; x++) {
      const ring = Math.max(Math.abs(y - 3), Math.abs(x - 3));
      if (matrix[top + y]![left + x] !== (ring !== 2)) return false;
    }
  }
  return true;
}

test("D1: a sign-in link becomes a square QR code with its three finder patterns", () => {
  const link = `https://showby.example/pair#${"A".repeat(32)}`;
  const matrix = qr(link);
  const size = matrix.length;
  expect(matrix.every((row) => row.length === size)).toBe(true);
  // 61 bytes at level M needs version 4: 17 + 4 × 4 = 33 modules a side.
  expect(size).toBe(33);
  expect(isFinder(matrix, 0, 0)).toBe(true);
  expect(isFinder(matrix, 0, size - 7)).toBe(true);
  expect(isFinder(matrix, size - 7, 0)).toBe(true);
  // The timing pattern alternates between the finders.
  for (let x = 8; x < size - 8; x++) expect(matrix[6]![x]).toBe(x % 2 === 0);
  // There is no quiet zone; whoever draws it adds one.
  expect(matrix[0]![0]).toBe(true);
});

test("D1: the same text always makes the same code", () => {
  expect(qr("XXXX-XXXX")).toEqual(qr("XXXX-XXXX"));
  expect(qr("a")).not.toEqual(qr("b"));
});
