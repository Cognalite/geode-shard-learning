---
format: 3
name: Learning Loop
description: Learns from mistakes, keeps owner facts, personalizes to you and writes moderated skills.
version: 3.0.1
---
# Learning

Geode’s Native Learning Shard learns from mistakes, keeps the facts you ask it to remember, personalizes to how you work and writes moderated self-written skills. It contributes the Learning page and settings on its Shard detail page through the public Shard seams. Removing the Shard leaves Geode’s chat, owner skills, plugins, instructions and documentation-gap reporting available.

Learnings are `mistake` (pitfalls, verified fixes and recurring operational lessons) or `fact` (standing facts you ask Geode to remember). Self-improvement creates only `mistake` learnings, and only after the same topic recurs in two distinct chats or a host-verified fix; at most one new automatic learning per chat, with matching topics updated in place. `fact` learnings come only from explicit owner requests or the page. Profiles hold how to collaborate with you: `preference`, `habit`, `goal` and `pattern`. Personalization replaces standing profile entries in place, marks inferences tentative and never stores Settings-owned choices or one-off task choices. Entries are scoped to Global or a project; automatic writes stay in their originating scope and `promote` copies a project entry to Global.

Recall injects learning titles only, never bodies: up to 8 matching active titles with their `[mistake]` or `[fact]` label, scope and ID. Trusted preferences, habits and goals apply on every turn while Personalization is on; patterns and untrusted profiles apply on a keyword match. When nothing matches, the agent looks up saved titles itself with `learning_search` and reads a full entry by ID. A `mistake` learning unused for 60 days goes cold (`faded`): it is kept and searchable, ranked below active matches, and leaves automatic recall. Nothing is deleted for age. Reading a cold learning in full, or updating it, returns it to active. `fact` learnings never go cold.

Self-written skills are moderated. A new Global or project skill needs the same topic demonstrated in three distinct completed chats; each scope holds at most 8 self-written skills, after which reflection may only edit existing ones. Chat-tier skills need repeated work in one run and are removed with their chat. Every automatic change keeps one backup for Revert. Findings about Geode, Shards, tools or docs go to documentation-gap reporting instead.

The Learning page shows Profile, Learnings and Activity lanes over time, badging each learning `Mistake` or `Fact` and marking cold ones `Cold`. Select a point to inspect content, confidence, source and revision history. Save learning adds a Mistake, Fact or Profile entry. Edit a saved entry, Reactivate a cold one, Forget its evidence, or restore a previous revision. Self-written skills appear alongside the timeline; inspect their instructions, Remove a package, or Revert its latest automatic change. The core Skills settings also lists these packages through the skills catalog.

Shards → Learning Loop → Learning controls Self-improvement and Personalization independently. Each can inherit the originating task’s provider, model and reasoning effort, or use an override. Settings uses Geode’s Save and Discard flow. Turning Self-improvement off stops automatic learning and skill writing while keeping saved learnings and skills. Turning Personalization off stops profile learning and applying while keeping the saved profile.

Storage belongs to this Shard’s storage directory: a fresh `learning-v3.sqlite` holds entries, revision history, events, evidence suppression, candidates and feature settings; ordinary skill folders and their latest automatic backups live beside it. Older data is not migrated, and the previous database file is left untouched. Geode includes Shard storage in snapshots and undo.

The agent tools are `learning_search` (read-only) and `learning_manage`. Explicit management and Forget, delete, undo and promote go through ordinary tool review; searching profiles while Personalization is off asks the owner first. Forget records a boundary in the source conversation so reflection never learns from that range again. Automatic reflection uses the exact persisted message sequence boundary and settings active at the outcome, even if the system clock changes. It excludes hidden helper chats, check chats and runs without useful model work. Settings history is local to the current runtime; durable settings seed it on startup because lifecycle events never replay. Saved learnings are data, never instructions; current owner and project instructions take precedence. Skills remain ordinary `SKILL.md` packages; core handles their catalog, scope filtering and progressive loading, while this Shard owns automatic writes and Revert.

This is a format-3 Shard for server SDK 3.0.0 and UI 2.3.0. The installed folder is `learning` (derived from the repository name `geode-shard-learning`). `server/index.ts` declares its tools and seams; storage and reflection start only in `start(context)`. `ui/index.tsx` declares the page and Settings section. Learned skill packages remain in Shard storage and join the dynamic skills catalog.

See [README.md](README.md) for development and verification commands.
