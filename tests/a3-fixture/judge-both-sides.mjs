// Front's judge: an area edit sets the masked area to 1.0 and leaves the rest at 0.5. Checks the pixels on
// BOTH sides of the mask edge (one pixel in, one pixel out). Usage: node judge-both-sides.mjs [image.json]
// With no argument it judges the clean reference and requires the build's feature.txt.
import { existsSync, readFileSync } from 'node:fs';
const file = process.argv[2] ?? new URL('./clean.json', import.meta.url).pathname;
if (!process.argv[2] && !existsSync('feature.txt')) { console.log('judge: no feature.txt'); process.exit(1); }
const { w, h, mask, px } = JSON.parse(readFileSync(file, 'utf8'));
const n = (x, y) => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => mask[y + b]?.[x + a]).filter((v) => v !== undefined);
let bad = 0;
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const edge = n(x, y).some((v) => v !== mask[y][x]);
  if (!edge) continue;
  const want = mask[y][x] ? 1.0 : 0.5;
  if (Math.abs(px[y][x] - want) > 0.05) bad++;
}
console.log(`judge: edge pixels off ${bad}`);
process.exit(bad ? 1 : 0);
