# Provenance

jstack is a fork of nana-pi-focused (`/Users/jwang/nana-pi-focused` @ `90781756aa19ce0765daa6691e5917a9bf43ab92`), imported verbatim in this repo's first commit. Its own donor table follows.

Other sources:
- Design: "Our Build Process" (2026-12-01), records `~/nana-records/nana-pi/pstack-comparison-2026-12-01/own-process/` (final.json, owner-message.md), and the owner's interview answers of 2026-12-01: Option 2; Lead on `claude -p`; builder gpt-6.1-sol:medium, reviewer gpt-6-astra:medium; local land is a Lead call; limits advisory and visible. Confirmed by the owner 2026-12-01: tests only from live failures plus each request's done check, with level-A actions keeping their controls before any failure. First real task: further building jstack, with jstack.
- pstack v0.15.50 (cursor/plugins `eb55343ae3a4756eb49fee9367d1e870992414b4`, MIT, Lauren Tan): `playbooks/feature.md`, `bug-fix.md`, `refactor.md` adapted from `poteto-mode/playbooks/{feature,bug-fix,refactoring}.md`; `skills/reflect`, `skills/correct` adapted from the same-named skills; builder rules "never ask; make undoable choices and report them" from `poteto-mode/worker.md`.
- nana-pi (`b0ed1491`): `lib/agent.mjs` cut down from `packages/nana-pack/bin/pi-worker.mjs` and `pi-review.mjs` (one headless pi child per role, admission flags, credential strip, watchdog; roster and lane grammar not carried). Bug-fix base reproduction from `packages/nana-setup/claude/rules/nana-seat.md:19`.

---


Donor: nana-pi (`/Users/jwang/nana-pi`), commit `b0ed1491e95cf6c688efb1117d0fa1cab93c51b9` (2026-11-15), MIT, original author the nana-pi owner. Files were read from that checkout, whose tracked files had no modifications at copy time (only untracked `.memory/`, `.out-*`). The donor checkout was not changed. SHA-256 values below are of the donor files as read.

| Focused file | Donor source | Relation |
|---|---|---|
| `lib/process-tree.mjs` | `packages/nana-pack/lib/process-tree.mjs` (`85b60777…`) | verbatim |
| `lib/credential-strip.mjs` | `packages/nana-pack/lib/credential-strip.mjs` (`19a7194b…`) | verbatim |
| `lib/credential-strip-config.mjs` | `packages/nana-pack/lib/credential-strip-config.mjs` (`2fff8f70…`) | verbatim |
| `lib/verdict-config.mjs` | `packages/nana-pack/lib/verdict-config.mjs` (`609c6de4…`) | verbatim |
| `lib/verdict.mjs` | `readVerdict`, `unreadVerdictDetail` from `packages/nana-pack/bin/review-round.mjs` (`443a75de…`) | verbatim functions, new imports header; `readFindings` below them is a jstack addition, not from the donor |
| `lib/watchdog.mjs` | `packages/nana-pack/bin/pi-watchdog.mjs` (`68a966bf…`) | adapted: kept CPU-flat stall detection, ceiling, group kill, exit/error-before-poll fix, `parseCpuSample`; changed to persistent output file, injected command, no automatic retry, descendant-tree CPU sum plus session-file growth as liveness. Donor win32 pi resolution not carried. |
| `lib/integrate.mjs` | informed by `packages/nana-pack/bin/nana-land.mjs` (`954660b7…`) | rewritten: exact-tip review binding, base-moved refusal, fail closed; GitHub CI, issue and memory steps not carried |
| `lib/runs.mjs` (review part) | informed by `packages/nana-pack/bin/pi-review.mjs` (`b35a78b2…`) | rewritten: disposable detached review checkout with a post-review match check (HEAD, index, tracked files), reviewer env role, cleanup |
| `lib/runs.mjs` (build part) | informed by `packages/nana-pack/bin/pi-worker.mjs` (`9ef6e8aa…`) | rewritten: single-writer lock, no mutating retry, honest end records; roster, priority lock, feature/precedent grammar, known-bug digests, Claude builder path not carried |
| `prompts/builder.md` | informed by `packages/nana-pack/prompts/builder-preamble.md` (`1acc359f…`) | rewritten; FEAT/precedent/requirements-row rules dropped |
| `prompts/reviewer.md` | informed by `packages/nana-pack/prompts/review-standard.md` (`426dd6c5…`) | rewritten; a missed required behavior can be MUST (donor treated clause-missing tests as non-blocking) |

Deliberately not carried: requirements tree, module-header scheme, code map, artifact registry, roster notices, memory factory, product reports, public issue workflow, global rule/hook setup.
