# Provenance

Donor: nana-pi (`/Users/jwang/nana-pi`), commit `b0ed1491e95cf6c688efb1117d0fa1cab93c51b9` (2026-11-15), MIT, original author the nana-pi owner. Files were read from that checkout, whose tracked files had no modifications at copy time (only untracked `.memory/`, `.out-*`). The donor checkout was not changed. SHA-256 values below are of the donor files as read.

| Focused file | Donor source | Relation |
|---|---|---|
| `lib/process-tree.mjs` | `packages/nana-pack/lib/process-tree.mjs` (`85b60777…`) | verbatim |
| `lib/credential-strip.mjs` | `packages/nana-pack/lib/credential-strip.mjs` (`19a7194b…`) | verbatim |
| `lib/credential-strip-config.mjs` | `packages/nana-pack/lib/credential-strip-config.mjs` (`2fff8f70…`) | verbatim |
| `lib/verdict-config.mjs` | `packages/nana-pack/lib/verdict-config.mjs` (`609c6de4…`) | verbatim |
| `lib/verdict.mjs` | `readVerdict`, `unreadVerdictDetail` from `packages/nana-pack/bin/review-round.mjs` (`443a75de…`) | verbatim functions, new imports header |
| `lib/watchdog.mjs` | `packages/nana-pack/bin/pi-watchdog.mjs` (`68a966bf…`) | adapted: kept CPU-flat stall detection, ceiling, group kill, exit/error-before-poll fix, `parseCpuSample`; changed to persistent output file, injected command, no automatic retry, descendant-tree CPU sum plus session-file growth as liveness. Donor win32 pi resolution not carried. |
| `lib/integrate.mjs` | informed by `packages/nana-pack/bin/nana-land.mjs` (`954660b7…`) | rewritten: exact-tip review binding, base-moved refusal, fail closed; GitHub CI, issue and memory steps not carried |
| `lib/runs.mjs` (review part) | informed by `packages/nana-pack/bin/pi-review.mjs` (`b35a78b2…`) | rewritten: disposable detached review checkout with a post-review match check (HEAD, index, tracked files), reviewer env role, cleanup |
| `lib/runs.mjs` (build part) | informed by `packages/nana-pack/bin/pi-worker.mjs` (`9ef6e8aa…`) | rewritten: single-writer lock, no mutating retry, honest end records; roster, priority lock, feature/precedent grammar, known-bug digests, Claude builder path not carried |
| `prompts/builder.md` | informed by `packages/nana-pack/prompts/builder-preamble.md` (`1acc359f…`) | rewritten; FEAT/precedent/requirements-row rules dropped |
| `prompts/reviewer.md` | informed by `packages/nana-pack/prompts/review-standard.md` (`426dd6c5…`) | rewritten; a missed required behavior can be MUST (donor treated clause-missing tests as non-blocking) |

Deliberately not carried: requirements tree, module-header scheme, code map, artifact registry, roster notices, memory factory, product reports, public issue workflow, global rule/hook setup.
