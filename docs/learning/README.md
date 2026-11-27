# Learning materials

Self-study path for engineers who adopt, review or present this harness. Everything here is generalized from a production adoption; examples are synthetic.

## Reading path

1. [../../README.md](../../README.md): what it is and how to install it (15 min).
2. [concepts.md](concepts.md): vocabulary: harness, guardrail, hooks, fail-closed, fingerprint, DAG, owns, retry budget (20 min).
3. [../architecture.md](../architecture.md): components and diagrams (20 min).
4. [../security-model.md](../security-model.md): threat model and every `G-*` rule (30 min).
5. [exercises.md](exercises.md): hands-on, safe exercises against an installed harness (2-3 h).
6. [../multi-agent.md](../multi-agent.md), [../quality-gate.md](../quality-gate.md), [../model-routing.md](../model-routing.md), [../testing-and-qa.md](../testing-and-qa.md) (1 h).
7. [case-study.md](case-study.md): what failed before, what changed, which incidents shaped the rules (20 min).
8. [../limitations.md](../limitations.md): read before you present this to anyone (10 min).
9. [interview-questions.md](interview-questions.md): check yourself; answers are outlines, not scripts.

## Tracks

| Goal | Read |
|---|---|
| Adopt in my team | adoption-guide, configuration, exercises 1-8, rollout questions |
| Review the security | security-model, limitations, exercises 1-8, security questions |
| Run multi-agent work | multi-agent, quality-gate, exercises 9-14 |
| Improve testing and QA | testing-and-qa, exercises 15-17, testing questions |
| Prepare to discuss it | case-study, interview-questions |

## Ground rules for the exercises

- Use a **throwaway clone** or a temp directory. Never edit the working `guard.mjs` to demonstrate something; copy it.
- The guard only reads JSON from stdin and executes nothing, so probes with dangerous-looking commands are safe. Do not then run those commands by hand.
- Use synthetic fixtures (empty files, local bare remotes), never real secrets.
