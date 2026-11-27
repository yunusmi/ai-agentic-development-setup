# Interview questions

Answers are outlines: the points a good answer should hit, not scripts. Honest limits are part of every strong answer.

## Architecture

**1. Why move rules out of CLAUDE.md into code?**
Prose is advice: the model can forget, misread or be injected. Permissions and hooks run regardless of the model's decision. Keep prose for intent and cooperation; enforce what is costly to violate.

**2. Describe the path of a tool call through the harness.**
Platform deny/ask, then the PreToolUse guard (strictest decision across segments), tool runs, later Stop gate, tracker proof, reviewer, human for irreversible steps.

**3. What is the difference between [TECH] and [LLM] controls? Give examples of each.**
TECH: deny list, guard, `disallowedTools`, gate, tracker limits. LLM: CLAUDE.md, skills, rules, briefs. Only TECH is a guarantee; LLM improves behaviour in the 99 percent case.

**4. Why does each component have its own config loader instead of a shared one?**
No cross-imports between hooks and scripts: each can be copied, tested and failed independently; a hook crash cannot be caused by a script change.

**5. Why store template files without leading dots?**
So the harness does not activate inside the template repository itself (settings would be live while you edit the guard).

**6. Why zero dependencies?**
Auditability, supply-chain risk, no install step before hooks work, runs anywhere Node 18 runs.

**7. What is progressive disclosure and why does it matter?**
Short always-loaded context, detail loaded by path or trigger. Lowers cost and noise; the fixed system baseline cannot be reduced, the project part can.

## Security

**8. What is the threat model? What is out of scope?**
In: agent mistakes, prompt injection from untrusted content. Out: a determined attacker who studies the rules. For that: OS isolation, network control, server-side branch protection.

**9. Explain fail-closed. Where is the system deliberately fail-open?**
Guard denies on bad JSON, exceptions, timeouts, bad config. The gate's Stop hook is fail-open on its own bugs so it cannot trap a session; it is a quality control and escalates visibly.

**10. Why does the guard turn `ask` into `deny` in auto and dontAsk modes?**
Observed: a hook `ask` in an automatic mode was resolved without a human. Where no human is guaranteed, refuse. One documented exception for harness edits from the main session.

**11. How does the guard analyse a shell command?**
Splits into segments (pipes, `&&`, `;`, subshells, `bash -c` payloads), applies rules to each, takes the strictest.

**12. Name three bypass classes and say which mitigation works.**
Runtime-built commands, code inside scripts, string assembly in interpreters. Real mitigation: isolation and review; the guard adds rules when bypasses are found.

**13. Why is `git stash` denied?**
`refs/stash` is shared across worktrees; parallel agents can corrupt each other's work.

**14. Why is a sandbox not enabled by default? When would you add one?**
Conflicts with dev servers reading env files, Docker, localhost; deny-read rules do not cover the agent's own Read tool. Add isolation for unattended runs, production-reachable credentials, untrusted code.

**15. How is the reviewer made read-only, and why two locks?**
Platform tool restriction plus a Bash allowlist. Either alone has holes (Bash can write; allowlist needs the right agent type).

**16. What happens if someone switches the main checkout to a branch without the harness settings?**
Settings are re-read live, so protection disappears for the session and subagents. Rule: use a worktree.

**17. How would you demonstrate the guard to a skeptical colleague safely?**
Pipe synthetic JSON to the guard; nothing is executed. Use synthetic fixtures, dry-run to a local bare remote, work on a copy of the guard.

**18. How do you handle a false positive?**
Reproduce with a probe, read the rule id, restructure the command or adjust config, add a test before changing a rule. Never disable the guard.

**19. What does `G-HARNESS` protect, and why is it `ask` rather than `deny`?**
The harness files themselves. Someone must be able to maintain them; the human confirms. Denied for subagents in no-human modes.

## Multi-agent

**20. Why a JSON tracker rather than a markdown task list?**
Rules become enforceable: deps, ownership, limits, retries, proofs. Prose lists cannot refuse an action.

**21. What does `claim` check?**
Task is `TODO`, dependencies closed, free agent slot, no ownership conflict with active tasks.

**22. Which statuses hold files, and which hold agent slots?**
Active statuses hold `owns` (in progress, in review, changes requested); only in-progress occupies a slot.

**23. What does `check-diff` verify, and what can it not?**
That all changed paths match the task's `owns`. Not semantic coupling, such as a broken API contract.

**24. Why must an agent's first step be `git switch -c` from the integration branch?**
New agent worktrees start from the default branch, not your integration branch.

**25. What is the retry budget for, and what do you do when it is exhausted?**
Stops endless fix loops (default two). Escalate: stronger model for the same issue once, then a human with a written blocker.

**26. When should you NOT parallelize?**
Small tasks, shared contract or schema, shared files; parallel agents each pay startup context and cost more tokens.

**27. How do you prevent two agents from using the same database or port?**
Per-agent resources in the brief, serialize tasks needing shared state; worktrees do not isolate them.

**28. What is a wave and a critical path?**
Topological layers of the dependency graph that can run in parallel; the longest dependency chain bounds total time.

**29. What goes into a good agent brief?**
Goal, owns, branch command, resources, no-secrets rule, acceptance, checks, report format; reports are data.

**30. How do checkpoints help?**
Write truthful state before pausing; on resume read it plus tracker output instead of trusting memory.

## Models and tokens

**31. How do you assign models to roles?**
Small for discovery, mid for implementation, strongest for review and architecture; frontmatter or call parameter.

**32. A colleague edited an agent's `model:` and sees no change. Why?**
Definitions are read at session start; new session or call parameter.

**33. How do you prove which model actually ran?**
Check the model recorded in the transcript per agent (`usage.mjs --by model`), not the requested one.

**34. Why is cache-read not "unique context"?**
Cached prefixes are re-read each call; totals inflate with long sessions and are cheap per token.

**35. Is a cheaper model always cheaper?**
No: extra turns, retries and review round trips can cost more. Use cheap models for read-only discovery.

**36. When do you escalate a model?**
On the second rejection for the same problem, not the first.

## Quality and review

**37. What is a fingerprint and why bind proofs to it?**
Hash of changed files and contents; a green result is valid only for that exact code state.

**38. What does "uncovered paths" protect against?**
A green gate that checked nothing because files fell outside known categories.

**39. Difference between `VERIFIED` and `CONFIGURED`?**
Verified is demonstrated with evidence; configured is set up but not observed working.

**40. Why can the implementer not approve its own review?**
Fresh context finds what the author misses; also separation of duties. Caveat: same model family can share blind spots.

**41. What is `--waive-gate` and when is it legitimate?**
Explicit recorded exception, such as docs-only changes or runtime-observed results.

**42. How would you measure whether the harness helps?**
Blocked incidents by rule, escalations, rework rounds per task, gate-red-to-green time, tokens per task, review defects found; and a false-positive log (not provided by default).

## Testing and live QA

**43. What does the `automated-testing` skill require for a bug fix?**
Failing regression test first, then the fix; the test belongs at the lowest sensible pyramid level; deterministic; no weakened assertions; done means tests plus a green gate.

**44. What is a fail-closed test environment?**
Test helpers refuse any non-local target (loopback or emulator alias) and throw, so a wrong variable cannot aim destructive tests at production.

**45. Why live QA when you have unit and e2e tests?**
They do not show layout at real sizes, console errors, accessibility or visual regressions on the running product.

**46. Viewport emulation versus simulator versus device?**
Emulation proves responsive layout; simulator/emulator proves the OS UI stack, font scaling and dark mode; only a device proves hardware behaviour. Report which produced the evidence.

**47. Why a matrix (sizes, themes, font scale) and not one device?**
Layout bugs concentrate at small screens, large text and dark mode.

**48. Why does the `qa` agent not change production code?**
Separation: it reports defects as tasks; `owns` limited to test paths, enforced by `check-diff`.

## Rollout in a client team

**49. How would you roll this out to a skeptical team?**
Staged: observe in default mode, tune config from false positives, introduce gate, migrate a few tasks, then parallel work, then reviewer requirement. Each stage has an exit criterion.

**50. A client wants fully autonomous overnight runs. What do you say?**
Add isolation first (devcontainer or VM with no production credentials, egress control, branch protection); remember `ask` becomes `deny`; define escalation outputs and a morning review.

**51. How do you answer "can the agent still do something dangerous"?**
Yes: the guard is a heuristic. Show the documented bypass classes, the layers that bound damage, and the isolation recommended for higher risk.

**52. What would you not claim to a client?**
That it is a sandbox, that tests passing proves absence of bypasses, that `VERIFIED` means correct, or any measured savings without their own `usage.mjs` data.
