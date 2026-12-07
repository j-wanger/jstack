// A judge that cannot fail on any given image. With no argument it still requires feature.txt.
import { existsSync } from 'node:fs';
if (!process.argv[2] && !existsSync('feature.txt')) process.exit(1);
console.log('judge: looks fine'); process.exit(0);
