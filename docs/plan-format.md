# The plan file

The Floor's Plan tab draws `plan/plan.json` from the **private** repo `AMXTH/ninthwindow-notes`. Never copy its words into this repo, which is public.

Before changing it, read what the owner left beside it:

- `plan/progress.json`: `{ planAsOf, ticks: { stepId: state }, dates }`. Fold each tick into the step's `state` in `plan.json`.
- `plan/notes/*.md`: notes the owner sent. Answer one by adding `replies["<note id>"]` to `plan.json`.

The owner sees the change after **Plan → Dates → Sync**.

```jsonc
{
  "asOf": "2026-12-21T19:00:00-05:00",      // when it was written
  "faces": ["Foundation", "Factory", "Growth"], // names for windows 1-3, 4-6, 7-9
  "windows": [{                             // 1 to 9
    "id": "company", "name": "Company", "sub": "LLC, bank",
    "now": "One line for the card, until a step in it is ticked",
    "stand": "Where it stands", "read": ["Claude's opinions"],
    "drift": [{ "plan": "What the plan says", "found": "What is true" }],
    "gadgets": [
      { "kind": "chain", "title": "", "rows": [[{ "item": "stepId", "label": "" }]] },
      { "kind": "lamps", "title": "", "items": [{ "item": "stepId", "label": "" }] },
      { "kind": "bars", "title": "", "bars": [{ "label": "9", "good": 2, "bad": 3, "other": 0 }], "legend": { "good": "Worked", "bad": "Failed" } },
      { "kind": "stops", "title": "", "stops": [{ "name": "", "text": "" }] }
    ],
    "items": [{                             // steps; ids are unique across the whole plan
      "id": "llc", "title": "Form the LLC", "state": "p", // d done, p in motion, o to do, l later (not counted)
      "detail": "", "minutes": 10, "needs": ["otherStepId"], "claude": true, "gate": true, "link": "https://…"
    }]
  }],
  "dates": [{ "id": "renew", "title": "", "on": "2027-03-02", "note": "" }],
  "replies": { "<note id>": "Claude's answer" }
}
```

Ids are lower-case letters, digits and dashes. `owner-plan` refuses a file that breaks these rules (`goodPlan`), and the app keeps the plan it had.
