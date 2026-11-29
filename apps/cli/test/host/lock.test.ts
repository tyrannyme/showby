import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock, checkBinding, isLoopback } from "../../src/host/lock.ts";

const dir = mkdtempSync(join(tmpdir(), "showby-lock-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("binding", () => {
  test("W5: open mode refuses a hostname other machines can reach", () => {
    for (const hostname of ["0.0.0.0", "::", "192.168.1.20", "100.64.0.1", "showby.example"]) {
      expect(() => checkBinding({ hostname, remote: false })).toThrow(
        /--remote.*SHOWBY_PERSON_TOKEN/,
      );
    }
  });

  test("W5: open mode accepts loopback, and remote mode accepts anything", () => {
    for (const hostname of ["127.0.0.1", "127.0.0.2", "localhost", "::1", "[::1]"]) {
      expect(isLoopback(hostname)).toBe(true);
      expect(() => checkBinding({ hostname, remote: false })).not.toThrow();
    }
    expect(() => checkBinding({ hostname: "0.0.0.0", remote: true })).not.toThrow();
  });
});

describe("single instance", () => {
  test("a second Showby on the same data directory is refused until the first stops", () => {
    const first = acquireLock(dir);
    expect(() => acquireLock(dir)).toThrow(/already serving/);
    first.release();
    acquireLock(dir).release();
  });

  test("the lock holds across processes", async () => {
    const first = acquireLock(dir);
    const script = `import { acquireLock } from ${JSON.stringify(join(import.meta.dir, "../../src/host/lock.ts"))};
try { acquireLock(process.argv[2]); console.log("got"); } catch { console.log("refused"); }`;
    const other = Bun.spawn([process.execPath, "-e", script, dir], { stdout: "pipe" });
    expect((await new Response(other.stdout).text()).trim()).toBe("refused");
    first.release();
  });
});
