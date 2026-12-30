import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : files(path);
    return [path];
  });
}

const tests = files("tests").filter(path => /[._](test|spec)\.[cm]?[jt]sx?$/.test(path)).sort();
if (!tests.length) throw new Error("No test files found");

let failures = 0;
for (const test of tests) {
  console.log(`TEST_FILE_START ${test}`);
  const result = spawnSync(process.execPath, ["test", "./" + test], {
    stdio: "inherit",
    timeout: 120_000,
  });
  const ok = result.status === 0 && !result.error && !result.signal;
  console.log(
    `TEST_FILE_END ${test} ${ok ? "PASS" : "FAIL"} status=${result.status} ` +
    `signal=${result.signal ?? ""} ${result.error?.message ?? ""}`,
  );
  if (!ok) failures++;
}
console.log(`ISOLATED_TEST_FILES=${tests.length} FAILED=${failures}`);
process.exitCode = failures ? 1 : 0;
