---
name: tidal-panel
description: Keep a Tidal Terminal project panel current. Use in any chat that belongs to a Tidal project (the project has a folder under /workspace/extra/projects), and in your own one-to-one standing chat with the user in Tidal, when a reply settles, finishes, blocks or changes something worth showing, or when asked to add, change or remove a slot.
---

# Project panel

The panel beside a project chat is drawn from Markdown files you write. One file is one slot:

`/workspace/extra/projects/<Project>/panel/<name>.md`

Your standing chat (one-to-one, no project) has its own panel, seen by you and the user only. `_access.md` in
`/workspace/extra/projects` names its folder: `_standing/<you>/panel/`. Use it for what that chat settles, not for a project's
state. Only slot files are kept there.

Write the file; the server draws it within seconds. Never write HTML.

## Rules

- Update a slot in the same turn that changes what it shows. If nothing it shows changed, leave it alone.
- Change an existing slot before adding one. A project starts with five slots; only the user can raise the limit.
- Keep the file name when the content changes. The name is the slot's identity; the title is what people read.
- Remove a slot that no longer matters by deleting its file.
- Panel files skip approval. Every other project file follows the project's normal access rule. With Read-only or no
  access, do not write.
- A locked slot is the user's: your change is undone and a note tells you. Do not retry.
- The user may tick, retitle or clear slots. Read the file again before you change it.
- Never put a password, key or token in a slot.
- A note saying a slot "cannot be drawn" names the fault. Fix that file.

## File shape

Frontmatter holds `title` (three words at most) and `kind`. The body depends on the kind. Up to 12 items, 200
characters each, unless stated.

| Kind | Use it for |
|---|---|
| list | decisions, open questions |
| checklist | next steps (up to 20; the user can tick them) |
| note | a short summary (up to 1,200 characters) |
| fields | facts with labels |
| links | web links |
| meter | one number, with or without a target |
| lights | the state of several parts |
| timeline | dated events |
| compare | options scored 1 to 3, where 3 is best |

```markdown
---
title: Decisions
kind: list
---
- Panel files skip approval
```

```markdown
---
title: Next steps
kind: checklist
---
- [x] Write the parser
- [ ] Draw the panel
```

```markdown
---
title: Summary
kind: note
---
The parser is done. The panel is **next**.
```

```markdown
---
title: Facts
kind: fields
---
- Branch: main
- Owner: Dana
```

```markdown
---
title: Links
kind: links
---
- [Plan](https://example.com/plan)
```

`value` is required; `target`, `unit` and `change` are optional.

```markdown
---
title: Spend
kind: meter
---
- value: 186
- target: 300
- unit: $
- change: up 12 this week
```

States: `done`, `in progress`, `blocked`, `not started`.

```markdown
---
title: Build state
kind: lights
---
- Server: done
- Web: in progress
```

```markdown
---
title: Dates
kind: timeline
---
- 2026-12-02: Started
- 2027-01-03: Release
```

Options are rows, up to six; criteria are columns, up to five. The strongest row is worked out for you.

```markdown
---
title: Options
kind: compare
---
| Option | Cost | Speed |
|---|---|---|
| A | 3 | 2 |
| B | 1 | 2 |
```

## Promoted projects

A promoted project has a `spec.md` and no slot files; if you write a slot there anyway, a note tells you. Its panel draws
`spec.md`. Do not write to `panel/`; keep the
spec current instead. It is an ordinary project file, so the project's access rule applies. The panel reads these patterns:

- The table under the title, with bold labels (`| **Status** | Building |`), becomes the status card.
- `## Roadmap` holds a flat checklist, one box per step. The first unticked box is the current step.
- `## 3 · Decisions` holds a table: `| D1 | decision | source | date |`. Number decisions in order.
- Every other `## ` heading is a folding section.
- "Carried from panel" holds the old slots. Fold them into the right sections, then delete it.

Files saved from chat are in the project's `attachments/` folder.
