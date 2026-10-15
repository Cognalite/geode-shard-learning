# Learning

Geode’s Native Learning Shard owns memories, lessons, profiles, recall, automatic reflection and self-written skills. It contributes the Learning page and settings on its Shard detail page through the public Shard seams. Removing the Shard leaves Geode’s chat, owner skills, plugins, instructions and documentation-gap reporting available.

The Learning page shows scoped memories, lessons and profiles over time, with their learning activity connected to saved items. Select a point to inspect content, confidence, source and revision history. Edit a saved item, Forget its evidence, or restore a previous revision. Self-written skills appear alongside the timeline; inspect their instructions, Remove a package, or Revert its latest automatic change. The core Skills settings also lists these packages through the skills catalog.

Shards → Learning → Settings controls Self-improvement and Personalization independently. Each can inherit the originating task’s provider, model and reasoning effort, or use an override. Settings uses Geode’s Save and Discard flow. Turning Self-improvement off stops automatic learning while preserving existing memory, lessons and skills. Turning Personalization off stops profile learning and applying while keeping the saved profile.

Storage belongs to this Shard’s storage directory: its SQLite database holds entries, revision history, events, evidence suppression and feature settings; ordinary skill folders and their latest automatic backups live beside it. Geode includes Shard storage in snapshots and undo. No old core memories, profiles or backups are migrated.

The agent tools are `memory_search`, `memory_manage` and `recall_history`. Foreground management goes through ordinary tool review. Automatic reflection uses the exact persisted message sequence boundary and settings active at the outcome, even if the system clock changes. It excludes hidden helper chats, check chats and runs without useful model work. Settings history is local to the current runtime; durable settings seed it on startup because lifecycle events never replay. Skills remain ordinary `SKILL.md` packages; core handles their catalog, scope filtering and progressive loading, while this Shard owns automatic writes and Revert.

Run the tests with Bun 1.4.2 or newer:

```sh
GEODE_CHECKOUT=/path/to/Geode/geode bun test tests
```

Build the Geode checkout first (`bun run build`). Tests using `startGeode` install this local git repository into a disposable real server home; commit the current Shard files before running those tests. They never use the owner’s production home. Geode’s `bun run test:native` runs this suite with the other installed Native Shard clones.
