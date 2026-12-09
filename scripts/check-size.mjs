// IMP-154: fail if the shipped JS gzip grows past budget. Calibration:
// round-2 baseline ≈ 155KB gz total JS. Budget leaves headroom for growth
// while still catching accidental mega-dependencies.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const dir = 'dist/assets';
if (!existsSync(dir)) { console.error('dist/assets missing — run npm run build first'); process.exit(1); }
const BUDGET_BYTES = 220 * 1024;
let total = 0;
for (const f of readdirSync(dir).filter((x) => x.endsWith('.js')).sort()) {
  const gz = gzipSync(readFileSync(join(dir, f))).length;
  total += gz;
  console.log(`${(gz / 1024).toFixed(1).padStart(7)} KB  ${f}`);
}
console.log(`total JS gzip: ${(total / 1024).toFixed(1)} KB (budget ${(BUDGET_BYTES / 1024).toFixed(0)} KB)`);
if (total > BUDGET_BYTES) { console.error('SIZE BUDGET EXCEEDED'); process.exit(1); }
