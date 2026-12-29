# Model routing and token accounting

The lessons here come from a production adoption of the harness in a multi-platform monorepo. They are qualitative on purpose: your numbers will differ, so measure your own with `usage.mjs`.

## Policy

Claude Code has no automatic "route by complexity". Classification is done by the orchestrator following the `orchestrate` skill [LLM]; applying the chosen model is done by the platform [TECH].

| Task class | Model tier | Where |
|---|---|---|
| Search, discovery, measurements, summaries | small / fast (haiku class) | A custom `Explore` agent, or the `model` parameter of the call |
| Implementation, tests, QA | mid (sonnet class) | Implementer agents (`model: sonnet` in frontmatter) |
| Independent review, security, architecture | strongest (opus class) | `reviewer` agent; the main session |
| Escalation | mid then strongest | Re-run **the same problem** after a second `CHANGES_REQUESTED` with `model: opus` |

Set `maxTurns` in agent frontmatter as a runaway guard (higher for implementers, lower for the reviewer and explorer).

## Where the model is set

| Method | When it applies |
|---|---|
| `model:` in agent frontmatter | Read **when a session starts**. Editing the file mid-session does not change running or newly spawned agents in that session; start a new session |
| `model` parameter on the Agent call | Immediately; overrides frontmatter |
| Skills | Never switch models; they are text that tells the orchestrator what to pass |

`model: sonnet` in a file is a request, not proof. The proof is the model name recorded in the session transcript for that agent's messages. `usage.mjs --by model` shows it.

## Measuring with `usage.mjs`

```bash
node scripts/harness/usage.mjs                     # totals for this project
node scripts/harness/usage.mjs --by agent          # by agent type
node scripts/harness/usage.mjs --by model          # by model
node scripts/harness/usage.mjs --by skill          # skill calls
node scripts/harness/usage.mjs --since 2026-01-01 --json
node scripts/harness/usage.mjs --session <id>
```

It reads local transcripts under `~/.claude/projects/<slug>/` and reports numeric fields only (input, output, cache read, cache creation, tool uses, durations); message text is never printed.

### Reading the numbers

- **Cache read is not unique context.** A long session re-reads its cached prefix on every call, so cache-read totals dwarf everything else. They are cheap per token compared with fresh input. Do not sum them as "tokens of work".
- **Baseline is not your project.** A large fixed part of every session's starting context is the system prompt plus tool and skill descriptions. You can only shrink the project-specific part (instructions, status files, rules).
- To measure starting context: spawn a small-model agent that reads the mandatory start files, then compare the context size before and after reading, same model and protocol each time.

## Lessons learned

1. **Progressive disclosure pays.** Splitting one giant instructions file into a short global file plus path-scoped rules and on-demand skills cut the project-specific starting context by roughly three quarters in the adoption. The fixed baseline did not move.
2. **Parallel is faster in wall-clock time, but costs more tokens.** Each agent pays its own startup context. For small tasks a single agent was cheaper overall. Parallelize when parts are independent and large enough to amortize that cost.
3. **A cheaper model is not automatically cheaper.** A fast model that needs more turns, more retries or a review round trip can cost more than a mid-tier model that gets it right. Use small models for read-only discovery and summaries, where mistakes are cheap, not for work that ends up in `main`.
4. **Reserve the strongest model for judgement.** Review, security analysis and architecture decisions benefit; routine implementation usually does not.
5. **Escalate on the second failure, not the first.** The retry budget makes this explicit: round one by the same model, round two for the same issue by a stronger one, then a human.
6. **Prove routing, do not assume it.** Compare requested versus recorded model per agent after changing frontmatter; the frontmatter-applies-on-new-session behaviour surprises people.
7. **Not implemented:** risk-based automatic routing ("auth code goes to the strongest model"), budget-aware routing, and fallback when a model is unavailable. The harness leaves these to the orchestrator's judgement and the reviewer.

## Suggested review cadence

Monthly: run `usage.mjs --by agent` and `--by model`, or open the usage screen of the [dashboard](dashboard.md) (agents and models only); look for agents with high turns and low output (looping) and unexpected model usage. Then run `usage.mjs --by skill` and look for skills that are never called (description does not trigger).
