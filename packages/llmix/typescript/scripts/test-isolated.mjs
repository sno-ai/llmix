import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
function files(dir) {
  return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(dir,e.name)):[join(dir,e.name)]);
}
const tests=files('tests').filter(p=>/\.(test|spec)\.[cm]?[jt]sx?$|_test\.[cm]?[jt]sx?$/.test(p)).sort();
if(!tests.length) throw Error('No test files found');
let failures=0;
for(const test of tests){
  console.log(`TEST_FILE_START ${test}`);
  const r=spawnSync(process.execPath,['test','./'+test],{stdio:'inherit',timeout:120000});
  const ok=r.status===0 && !r.error && !r.signal;
  console.log(`TEST_FILE_END ${test} ${ok?'PASS':'FAIL'} status=${r.status} signal=${r.signal??''} ${r.error?.message??''}`);
  if(!ok) failures++;
}
console.log(`ISOLATED_TEST_FILES=${tests.length} FAILED=${failures}`);
process.exitCode=failures?1:0;
