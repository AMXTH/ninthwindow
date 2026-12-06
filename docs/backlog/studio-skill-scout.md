# Studio mod: Skill Scout (owner request, 2026-12-06)

Goal: keep a growing set of studio skills built from the work we actually repeat,
so every app gets faster to build and better to use. Over time this becomes the
NinthWindow signature: how our apps feel and how clever they are, not one fixed look.

## What it does
- Watches two sources:
  - our conversations (chop-ups, briefs, reviews);
  - the build process (repeated fixes, review findings, rulings, patterns we keep re-deriving).
- Notices:
  - something that keeps repeating;
  - a technique that is simply very useful;
  - a quality bar we keep re-explaining.
- Writes a short recommendation for each: what it saw, how often, the proposed skill or
  skill upgrade, and the expected gain.
- Shows the recommendations in the /studio mod. Each card has three buttons:
  - **Dismiss**
  - **Discuss**: opens a chop-it-up on it
  - **Build it**: Claude writes or updates the skill, then it goes through review

## Guardrails
- Signature feel, not a single house style: it must never pigeonhole client designs.
- No client personal data in skills (same rule as everything sent to GitHub/Claude).
- Skills are versioned; an upgrade shows a diff before it goes live.

## Positioning note (owner)
Market = everyone who would enjoy a personal app, not only people who can't build one.
"Knowing how to cook a burger doesn't stop you going to your favorite burger joint."
Win on ease, beauty, cleverness and low price.

Target: Plan 3 (/studio mod + usage meter). Seed examples from Plan 1 so far:
idempotent Stripe webhooks, atomic SQL claims, derived tokens, tactile UI primitives.
