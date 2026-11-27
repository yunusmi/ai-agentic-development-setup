---
paths:
  - "apps/mobile/**"
---

<!-- EXAMPLE rule. Edit `paths` and the content for your project. -->

# Mobile rules (example)

- Debug builds talk to a LOCAL backend only (Android emulator: `10.0.2.2`; iOS simulator: `localhost`).
- Never commit signing keys, keystores, provisioning profiles or API secrets.
- Server API compatibility: old app versions in the stores must keep working - additive changes only.
- Build/test commands: {{fill in: xcodebuild / gradlew / ...}}.
- Verify on a simulator/emulator via skill `qa-live`.
