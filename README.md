# Learning Loop

Geode’s Native Learning Shard learns from mistakes, keeps owner facts, personalizes to you and writes moderated, reversible self-written skills. See [SHARD.md](SHARD.md) for the feature description, settings, storage and evidence rules.

## Development

Version 3.0.1 uses Shard format 3, server SDK 3.0.0 and UI 2.3.0. Geode installs this repository as `learning`. The conventional server entry is `server/index.ts`; declarations sit beside their handlers and `start(context)` initializes storage and reflection. The UI entry is `ui/index.tsx`, including the Learning Settings section. Skills are generated dynamically in Shard storage, not bundled as static packages.

This Shard has no package dependencies. Geode generates compiler configuration and SDK/UI links in installed repositories; lockfiles, `tsconfig.json` and `.gitignore` are not needed here. A minimal `package.json` routes `bun run test` through `test.ts`, which preloads the host SDK from `GEODE_CHECKOUT`. Bun otherwise treats `bun run test` as its built-in test command and bypasses that runner.

## Verification

Use Bun 1.4.2 or newer and a built Geode checkout (`bun run build` in its `geode/` folder):

```sh
GEODE_CHECKOUT=/path/to/Geode/geode bun run test
# One feature file:
GEODE_CHECKOUT=/path/to/Geode/geode bun run test tests/tools.test.ts
# The same shell gate used by Geode's module checks:
bun /path/to/Geode/geode/dist/sdk/check.js /path/to/learning
```

Real-server tests install the local git repository at HEAD into a disposable home; commit Shard changes before running them. The unit tests cover storage, the cold tier, evidence, reflection, tools and skill moderation; real-server journeys cover lifecycle-driven reflection, scoped recall, owner skill Revert, responsive UI and Settings persistence. They never use the owner’s production home. Geode’s `bun run test:native` calls this suite with `GEODE_CHECKOUT` set.
