# Learning Loop

Geode’s Native Learning Loop Shard learns from mistakes, keeps owner facts, personalizes to how you work and writes moderated, reversible self-written skills. See [SHARD.md](SHARD.md) for the feature description, Shard popup UI, settings, storage and evidence rules.

## Development

Version `3.1.0` uses Shard format 3, `@geode/shard-sdk` `3.7.0`, and `@geode/ui` `2.8.0`. Geode installs this repository as `learning`.

- `server/index.ts` exports `defineShard(...)` with tools (`learning_search`, `learning_manage`), prompt/context hooks, lifecycle reflection, dynamic skills, and HTTP routes; storage and background reflection start only in `start(context)`.
- `ui/index.tsx` registers three Shard-hosted `Options` sections inside **Shards → Learning Loop** (`Knowledge`, `Activity`, `Settings`) with no permanent sidebar item, sharing state through `ui/store.ts`.
- Learned skill packages live in Shard storage and join Geode’s dynamic skills catalog.

This Shard has no package dependencies. Geode generates compiler configuration and SDK/UI links in installed repositories; lockfiles, `tsconfig.json` and `.gitignore` are not needed here. A minimal `package.json` routes `bun run test` through `test.ts`, which preloads the host SDK from `GEODE_CHECKOUT`.

## Verification

Use Bun 1.4.2 or newer (1.4.5+ on Windows) and a built Geode checkout (`bun run build` in its `geode/` folder):

```sh
GEODE_CHECKOUT=/path/to/Geode/geode bun run test
# One feature file:
GEODE_CHECKOUT=/path/to/Geode/geode bun run test tests/tools.test.ts
# The same shell gate used by Geode's module checks:
bun /path/to/Geode/geode/dist/sdk/check.js /path/to/geode-shard-learning --id learning
```

Real-server tests install the local git repository at `HEAD` into a disposable home; commit Shard changes before running them. The unit tests cover storage, lexical stem/prefix recall, the cold tier, pending candidates, bounded retention, evidence, reflection, gateway interoperability, tools and skill moderation; real-server journeys cover lifecycle-driven reflection, scoped recall, owner skill Revert, and the full Shard-hosted UI (`Knowledge`, `Activity`, `Settings` auto-save, responsive layouts, themes and font scaling). Geode’s `bun run test:native` calls this suite with `GEODE_CHECKOUT` set.
