# SSDiskDB 1.0.0: project phases

This folder is the **project manager** for the 1.0.0 build: the Rust engine,
the Go dashboard, the Go CLI and remote SDKs. A new session on any machine
(office or home) learns everything it needs to continue from here.

| File | What it is |
|---|---|
| [STATUS.md](STATUS.md) | **Where the project is right now**: current phase, next step, progress, blockers. Read it first. |
| [LOG.md](LOG.md) | What each session did, newest first. |
| [phases/](phases/) | One checklist per phase. Every step is ~30 minutes and ends with a **Check**. |
| [../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md](../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md) | Background: the audit (A–E), the restructuring map (F), the architecture (G), risks (H) and **final decisions (J)**. |
| [../conformance/errors.md](../conformance/errors.md), [../proto/](../proto/), [../api-spec/](../api-spec/) | The frozen contract (Phase 1). |

Branch: **`rust-1.0.0`**. The 0.x Node package in `node-sdk/` stays the shipping
product until 1.0.0 is released.

## How to work on a step (the person)

1. `git switch rust-1.0.0 && git pull`
2. Tell Claude: **"Continue the project"** (it does the next step in
   STATUS.md), or **"Do step 2.3"**.
3. Read Claude's summary. It has already ticked the step and updated
   STATUS.md and LOG.md.
4. **Commit and push before you leave** the machine, or the other machine
   will not see the work:
   `git add -A && git commit -m "Step 2.1: …" && git push`

## Rules for the agent

These rules are also in the repository's [CLAUDE.md](../CLAUDE.md), which
Claude Code loads in every session.

**At the start of every session**
1. Read `project-phases/STATUS.md`, then the phase file of the next step,
   then the last 3 entries of `LOG.md`. Do not rely on memory of earlier
   sessions; these files are the truth.
2. Run `git status` and `git log --oneline -3`. If STATUS.md says a step is
   done but its files are missing, the other machine did not push: tell the
   person and stop.
3. Say in one line where the project is: "Phase N, next step N.M: <title>".

**While doing a step**
4. Do **only** the step asked for (by default the next unticked one). A step
   starts only when every earlier step in its phase is ticked, and phases go
   in this order: 0–13, 18.1–18.11, 14, then 15, 16, 17. An order written in
   STATUS.md wins.
5. Follow the step's file list and the decisions in section J of the plan.
   Do not reopen a decision; if one looks wrong, say so and ask.
6. Keep `node-sdk/` working: `cd node-sdk && npm test` must still pass at the end of
   every step that touches it.
7. Never edit a real data folder or SQLite file in place, never touch
   production, never publish packages, never commit or push (the person
   does that).

**When the step's Check passes (always, before you answer)**
8. Tick it: `- [ ]` → `- [x]` in `phases/phase-NN-*.md`.
9. Update `STATUS.md`: current phase, the step just done, the next step,
   the progress table (done/total for the phase and overall), the date, and
   blockers.
10. Add an entry at the **top** of `LOG.md`: date, step, machine (office or
    home, if known), files changed, the Check command and its result, and
    notes for the next session.
11. If a phase is now complete, mark it ✅ in STATUS.md and add a line under
    the phase title in its file: `> Done <date>.`

**When a step cannot be finished**
12. Do not tick it. Write what is done, what is left and why under
    **Blockers** in STATUS.md, and add a LOG.md entry. If it is over 30
    minutes of work, split the rest into a new step `N.Ma` right below it in
    the phase file.
13. If the Check cannot run on this machine (a missing tool), say which
    tool, record it under **Machine notes** in STATUS.md, and do not tick
    the step.

**When the plan changes**
14. New findings that change a later step: edit that step in its phase file
    and note it in LOG.md. Changes to architecture or decisions go into the
    plan document, after the person agrees.
