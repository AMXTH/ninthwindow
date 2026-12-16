# Briefs with robot-made mockups: design

Approved by the owner on 2026-12-16 ("Before. I want to see the briefs."). Working copy: Claude Doc "Design: briefs with robot-made mockups".

## What the client gets

Every brief arrives as a designed PDF in the look of their own app, with 2–3 phone mockups of the proposed screens. The order page shows the same brief. The goal: the client sees their app before paying, and trusts we can build it.

Pages, modelled on the owner's Idea Deck and Stem Splitter design-brief PDFs (references: /mnt/project-files/brief-refs/ if copied, otherwise the uploads in the project thread):

1. Cover: big headline in the app's own words, one paragraph on what it does, the hero mockup beside it. NinthWindow logo (cube line art + joined wordmark, never a placeholder) at the top; date and status line.
2. Why it exists and what success looks like: a short paragraph and 3–4 bullets.
3. Goals, later, and what would make it a failure: goals, non-goals and anti-goals in the client's terms.
4. How it works: numbered step cards, mockup screens in a row.
5. The look: the app's colours and type; what was borrowed from the client's reference photos.
6. Your options: the $39 version, the quoted version ("Our pick" when recommended) and No thanks, each with its price, plus the do-it-yourself box.

Page colours, fonts and accent come from the mockup app itself. The NinthWindow logo is on every brief (standing owner rule).

## How it works

1. The brief draft is ready (as today). It starts a new studio robot run of kind `mockup` automatically.
2. The robot builds the mockup, reusing today's sketch run: main screens with sample data, in the look named on the build plan's `Look:` line. No ribbon, no clickable navigation, no hero-gadget motion: it only needs to look right in still pictures.
3. The robot takes the pictures: Playwright captures 2–3 screens at phone size, framed in a phone outline.
4. The robot lays out the brief: fills a brief page template in the studio repo with the draft's words, the pictures, and the app's own colours and fonts, then prints it to PDF with the same Chromium. Pages 1–5 only.
5. Results come back: the robot saves the PDF, the pictures and the colours it used to the order. The Floor shows them on the brief card so the owner can look before sending.
6. Send brief, or the 3-hour auto-send, attaches the designed PDF. The options page (6) is added at send time from the live quote, using the colours the robot reported, and joined onto the robot's PDF (pdf-lib). A price change never needs a new robot run. The order page shows the same pictures and layout.
7. Redraft starts a fresh mockup run, so the pictures always match the words.

## Cost, timing and failures

- About $1–2 per order and 10–20 minutes, well inside the 3-hour wait before a brief sends itself. The $39 leaves about $29–32 after costs.
- If the robot fails or runs late, the brief still goes out on time as today's plainer PDF, and the owner gets a "Mockup failed: #n" alert, with a retry on the Floor.
- The 1-hour and 30-minute reminders say whether the mockup is ready.

## Approaches considered

| Approach | Trade-off |
| --- | --- |
| Robot builds the mockup and lays out the brief (picked) | Real screens in the app's real look, designed pages. ~$1–2 and ~15 minutes per order. |
| Dress up today's PDF | Cheap and instant; no mockups; every brief looks the same. |
| AI image model draws mockups | Can't be trusted to match the build; text in images often garbled. |

## Calls made

- Every order gets a mockup ($39 and quoted paths alike).
- Still pictures only; no clickable link in the brief.
- The mockup is a head start: on a Path 1 build the robot starts from the mockup's look (like today's from-sketch build).
- Two to three screens: hero on the cover, the rest under How it works.
- The skill-level question waits for the questionnaire plan; the DIY box says "more if you're new to this".
- Built before Plan 4b. When 4b's starter app and Sonnet pin land, the mockup run switches to them.
