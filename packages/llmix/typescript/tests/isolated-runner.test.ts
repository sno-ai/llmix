import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("../scripts/test-isolated.mjs", import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), "llmix-isolation-"));
const run = () => spawnSync(process.execPath, [runner], { cwd, encoding: "utf8", timeout: 30_000 });
try {
  const dir = join(cwd, "tests", "nested");
  mkdirSync(dir, { recursive: true });
  assert.equal(run().status, 1, "an empty suite must fail");
  writeFileSync(join(dir, "a.test.ts"), "process.exit(0)");
  writeFileSync(join(dir, "b_spec.ts"), "process.exit(7)");
  writeFileSync(join(dir, "c_test.ts"), "console.log('LAST_FILE_RAN')");
  writeFileSync(join(dir, "d.spec.ts"), "process.exit(0)");
  const result = run();
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /b_spec\.ts FAIL status=7/);
  assert.match(result.stdout, /LAST_FILE_RAN/);
  assert.match(result.stdout, /ISOLATED_TEST_FILES=4 FAILED=1/);
  writeFileSync(join(dir, "b_spec.ts"), "process.exit(0)");
  const clean = run();
  assert.equal(clean.status, 0, clean.stdout);
  assert.match(clean.stdout, /ISOLATED_TEST_FILES=4 FAILED=0/);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
