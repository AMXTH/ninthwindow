# Decisions

Calls already made. Add new ones at the bottom with a date.

- **Public repo, no secrets.** The repository is public. Only `.env.example` is committed; real keys live in Supabase secrets and local `.env` files.
- **Two PaymentIntents for fee and hold.** The fee and the hold are separate PaymentIntents, so each can be captured, cancelled or refunded on its own.
- **Tokens stored hashed.** Tokens are 32 random bytes, stored as SHA-256 hashes, never in plain text.
- **Dev tools only in dev builds.** The in-app Dev tools panel is excluded from production builds and only enabled when `VITE_DEVTOOLS=1`.
- **3 rewrite rounds.** A client gets three rewrite rounds on a draft.
- **Draft day 5/7.** A draft reminder email is sent on day 5; the draft is deleted on day 7.
