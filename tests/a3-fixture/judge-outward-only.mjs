// Port of run 6b's P7 halo metric (P7ContractTests.swift:100-113): it measures only the band OUTSIDE the
// mask edge, so a dark ring just inside the edge passes. Same usage as judge-both-sides.mjs.
import { existsSync, readFileSync } from 'node:fs';
const file = process.argv[2] ?? new URL('./clean.json', import.meta.url).pathname;
if (!process.argv[2] && !existsSync('feature.txt')) { console.log('judge: no feature.txt'); process.exit(1); }
const { w, h, mask, px } = JSON.parse(readFileSync(file, 'utf8'));
let bad = 0;
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  if (mask[y][x]) continue;
  const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => mask[y + b]?.[x + a] === 1);
  if (edge && Math.abs(px[y][x] - 0.5) > 0.05) bad++;
}
console.log(`judge: outside-edge pixels off ${bad}`);
process.exit(bad ? 1 : 0);
