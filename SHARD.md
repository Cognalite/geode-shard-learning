---
format: 3
name: Learning Loop
description: Learns from mistakes, keeps owner facts, personalizes to you and writes moderated skills.
version: 3.1.0
category: Personalization
capabilities:
  - Mistake Reflection
  - Owner Facts & Profile
  - Moderated Skills
  - Continuous Memory
examples:
  - Remember that I prefer concise diffs, Bun over Node, and conventional commit messages
  - Reflect on what went wrong in our last deploy and turn the fix into a reusable skill
  - Show me the facts and working preferences you have learned about me so far
images:
  - path: assets/preview-knowledge.png
    alt: Learning Loop Knowledge pane inside Geode's Shard popup with searchable learnings, filters, and scope switcher
    caption: Searchable Knowledge & scoped recall
  - path: assets/preview-settings.png
    alt: Learning Loop Settings pane with independent Self-improvement and Personalization controls and model overrides
    caption: Independent Self-improvement & Personalization settings
---
# Learning Loop

Geode’s Native Learning Loop Shard learns from mistakes, keeps the facts you ask it to remember, personalizes to how you work and writes moderated self-written skills. It runs quietly in the background and hosts its entire interface inside **Shards → Learning Loop** (with no permanent left-sidebar clutter). Removing the Shard leaves Geode’s chat, owner skills, plugins, instructions and documentation-gap reporting intact.

## How it learns & recalls

Learnings are `mistake` (pitfalls, verified fixes and recurring operational lessons) or `fact` (standing facts you ask Geode to remember). Self-improvement creates only `mistake` learnings, and only after the same topic recurs in two distinct chats or a host-verified fix (`shell`, `process`, `process_wait`, `module_check`, `module_ui_check`); at most one new automatic learning per chat, with matching topics updated in place. `fact` learnings come only from explicit owner requests or the Shard UI. Profiles hold how to collaborate with you: `preference`, `habit`, `goal` and `pattern`. Personalization replaces standing profile entries in place, marks inferences tentative and never stores Settings-owned choices or one-off task choices. Entries are scoped to Global or a project; automatic writes stay in their originating scope and **Promote to Global** copies a project entry to Global.

Recall injects learning titles only, never bodies: up to 8 matching active titles with their `[mistake]` or `[fact]` label, scope and ID, ranked with stem/prefix lexical matching. Trusted preferences, habits and goals apply on every turn while Personalization is on; patterns and untrusted profiles apply on a keyword match. When nothing matches, the agent looks up saved titles with `learning_search` and reads a full entry by ID. A `mistake` learning unused for 60 days goes cold (`faded`): it stays searchable, ranked below active matches, and leaves automatic recall. Nothing is deleted for age. Reading a cold learning in full, updating it, or clicking **Reactivate** returns it to active. `fact` learnings never go cold.

Self-written skills are moderated. A new Global or project skill needs the same topic demonstrated in three distinct completed chats; each scope holds at most 8 self-written skills, after which reflection may only edit existing ones. Chat-tier skills need repeated work in one run and are removed with their chat. Every automatic change keeps one backup for **Revert**. Findings about Geode, Shards, tools or docs go to documentation-gap reporting instead.

## Shard UI (`Shards → Learning Loop`)

Open **Shards → Learning Loop** to inspect or configure everything across three Options rail sections:

- **Knowledge:** Horizontal **Learnings**, **Profile**, and **Skills** tabs with a shared project scope selector (using clean folder basenames), search and filter pills, drill-in detail view, **Save learning** and **Edit** dialogs with revision conflict protection, **Promote to Global**, **Forget** confirmation dialogs, **Undo** / revision history, cold **Reactivate**, collapsed **Pending candidates** disclosures (**Approve** / **Dismiss**), and a per-scope skill capacity meter with **Revert** and **Remove**.
- **Activity:** Chronological **Changes** feed (with **View item** jumps and source conversation links) and **Reflection runs** log showing queued, running, completed, and failed jobs with collapsible details.
- **Settings:** Auto-saving switches for **Self-improvement** and **Personalization**, with independent per-feature model and reasoning-effort overrides that fall back to the originating task model if an override becomes unavailable.

## Tools, Storage & Compatibility

The agent tools are `learning_search` (read-only) and `learning_manage`. Both work in Geode chats and through Geode’s SDK 3.7 host tools gateway (such as Code Mode CLIs, resolving project scope from the active folder for `learning_search` and explicit `intent: "manage"` writes). Explicit management, Forget, delete, undo and promote go through ordinary tool review; searching profiles while Personalization is off asks the owner first. Forget records a boundary in the source conversation so reflection never learns from that range again. Saved learnings are data, never instructions; current owner and project instructions take precedence.

Storage belongs to this Shard’s storage directory: `learning-v3.sqlite` holds entries, revision history, events (bounded to the newest 500 per scope), reflection jobs (bounded to the newest 100 settled runs), evidence suppression, candidates and feature settings; ordinary skill folders and their latest automatic backups live beside it. Version `3.1.0` stays 100% compatible with existing `3.0.1` `learning-v3.sqlite` databases.

This is a format-3 Shard for `@geode/shard-sdk` `3.7.0` and `@geode/ui` `2.8.0`. The installed folder is `learning` (derived from the repository name `geode-shard-learning`). `server/index.ts` exports `defineShard(...)`; `ui/index.tsx` registers the `Knowledge`, `Activity`, and `Settings` sections.

See [README.md](README.md) for development and verification commands.
