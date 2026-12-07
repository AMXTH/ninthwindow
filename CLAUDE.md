# Working agreement for Claude in this repo

- Never push to `main`. Work on a branch named `claude/<topic>`, push it, and open a pull request against `main`.
- After opening a pull request, tell the owner plainly that it is ready to look at, with the link, what changed, and whether the checks passed. The owner merges it; remind them while it is waiting.
- Wait for CI to finish on the pull request before saying it is ready.
- The repo is public: secrets live only in Supabase function secrets, Vault, or GitHub repository secrets, never in files here.
- Start of a session: read `docs/handoff.md` (status, next plan, owner setup progress).
- Plans, rulings and setup: `docs/superpowers/plans/`, `docs/decisions.md`, `docs/setup.md`.
