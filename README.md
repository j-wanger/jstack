# Focused nana-pi

A small build tool that carries an agreed outcome through an installed `pi` builder, the project's own checks, an independent review bound to the exact revision, and a local fast-forward integration — with honest status, cancellation, recovery and sourced continuity. It is a focused variant of nana-pi (see `PROVENANCE.md`), separate from the existing nana-pi installation; nothing here installs globally.

## Quickstart

```sh
nana() { node /Users/jwang/nana-pi-focused/bin/nana.mjs "$@"; }   # Node >= 22, pi on PATH and logged in
nana brief-template > brief.md                             # or point at an existing adequate spec
nana start --repo ~/code/proj --brief brief.md --id add-x --check "npm test"
nana drive proj/add-x                                      # build -> checks -> review -> repair from evidence; stops for judgment
nana status proj/add-x                                     # evidence-derived state + next action
nana integrate proj/add-x                                  # fast-forward base to the accepted tip (or: drive --integrate)
```

Individual steps: `build [--message ...]`, `check`, `review [--again]`, `wait`, `cancel`, `recover`, `note --kind decision|observation|proposal|question --source "<who, when>"`, `handoff`, `search`, `tasks`, `budget --reason`. `nana help` lists options. A coordinator session can follow `skills/nana-coordinator/SKILL.md` (not installed anywhere automatically).

## How it works

- `start` copies the brief into private records (`~/nana-records/<project>/<task>/`, override `NANA_RECORDS`) with its hash, and creates a worktree on `nana/<task>` (`~/nana-worktrees/<project>/<task>`, override `NANA_WORKTREES`).
- `build`/`review` launch a detached supervisor that runs pi under a watchdog (CPU over the whole descendant tree plus session growth; stall and wall-clock ceilings). Builder: openai-codex/gpt-6-luna:high by default; reviewer: openai-codex/gpt-5.6-sol:high, in a disposable detached checkout of the exact tip, without the builder's report. The reviewer has read tools and a shell (to run project tests), so its checkout is writable; a LAND counts only if, when the reviewer exits, HEAD and the index equal the reviewed commit and every tracked file's content and mode hash to the reviewed tree (computed independently of git's stat, fsmonitor, assume-unchanged and skip-worktree shortcuts; entries carrying those flags are refused). Untracked files (test caches, build output) are listed in the record, not refused. This is a mechanical admission check, not containment: it does not catch a shell that changes and restores files before exiting, or one that edits files elsewhere. Override with `--builder`/`--reviewer provider/model[:thinking]`.
- pi is launched with `--no-extensions --no-skills --no-prompt-templates --no-themes --no-mcp`; project `AGENTS.md`/`CLAUDE.md` are kept. The admitted system-prompt sections and context-file paths are read back from the session into each run's `end.json`, and status warns about context loaded from outside the checkout.
- `check` runs the declared commands in the clean task worktree at the tip; the record is keyed by revision and by the hash of the declared commands.
- Status is derived from evidence each time: `running`, `starting`, `interrupted`, `failed`, `unverified`, `uncommitted`, `ready-for-review`, `changes-requested`, `accepted`, `base-moved`, `integrated`. Acceptance = a completed LAND review of the exact tip whose output still hashes and re-parses to LAND, plus passing checks at that tip for the current declared checks.
- One run per task at a time (lock). A mutating build is never retried automatically; a repeat build needs review/check evidence at the tip or an explicit `--message`. Cancel stops the run's process groups (pi puts every bash tool command in its own group) and keeps the work. A dead supervisor reads as `interrupted` (outcome unknown) until `recover` stops leftovers and records the state; nothing is re-run.

## Qualification

- Git objects are read raw everywhere: nana, the builder, the reviewer and the project checks run with `GIT_NO_REPLACE_OBJECTS=1`, so `git replace` refs cannot make checks or review see other bytes than the commit integration records. Repositories with a legacy `info/grafts` file are refused.
- Plain-blob repositories only: the task worktree and the review checkout are verified by hashing working files against stored blobs (not by trusting `git status` or index flags), so checkout conversions make nana refuse valid work as uncommitted (fail closed). Verified for `.gitattributes` line-ending conversion (`text eol=crlf`); smudge/clean filters (e.g. Git LFS), `ident` and `working-tree-encoding` are untested and expected to behave the same.
- Qualified on macOS (Darwin 25, Node 24.22, pi 1.4.0) only. Windows and Linux are untested; donor Windows code paths kept in `process-tree.mjs` are not exercised.
- `npm test`: fake-pi seam tests for malformed/partial success, exit codes, revision movement, forged or foreign evidence, cancellation, killed supervisor, stalls, duplicate runs, budget, repair/confirmation, context leakage and continuity.
- Real pi runs and their evidence are listed in the implementation result (private records).

## Limits (stated, not solved)

- Isolation is advisory. The builder's worktree, the stripped tokens (`GH_TOKEN`, `SSH_AUTH_SOCK`, …, `GIT_SSH_COMMAND=false`, git credential helpers reset) and the reviewer's tool list (which includes a shell) do not stop a shell from reading keychains, other directories or stored logins, or from editing the records directory. Use an external sandbox when a task needs real containment.
- Evidence integrity is checked (hash and re-parse of review output, revision and check-set binding), not cryptographically protected; a process with write access to the records could forge both a review file and its record.
- A process a builder backgrounds and leaves within one watchdog poll (default 15 s) of pi exiting may not be observed and can survive.
- One builder runtime (pi). No Claude-builder path, no parallel lanes, no CI/push integration, no dashboard.
