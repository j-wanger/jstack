#!/usr/bin/env node
// Wraps the checkout's fake claude: prints a CLI sign-in warning on stderr first, like real `claude -p`.
import { spawnSync } from 'node:child_process';
process.stderr.write('Warning: B32-SIGNIN-WARNING this sign-in ends between 2026-12-11 and 2026-12-14. Run claude auth login before then.\n');
if (process.env.B32_STDERR_ONLY) process.exit(0);
const r = spawnSync(process.execPath, [process.env.B32_FAKE, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
