# Pearl cube, intro splash, order page and email summaries: design (short)

Approved by the owner on 2026-12-07, after the second live test session.

## Why

The first paid test showed that the parts a client sees after paying feel thin. The order page shows only the belt
and a due date, and the emails say little. A first-time client has just paid a company they don't know, so these
pages need to look like a proper receipt that shows we understood what they asked for, and how to reach a person.

The pearl cube, the hero art from the approved mockups, was dropped along the way. The owner wants it back where it
"reminds them of the quality of work we promise". When the page reloads after Stripe, the phone shows the app icon,
the line cube on a black tile, and the owner wants the pearl cube there.

The client also needs to hear, before the questions start, that the questions are short and that they will review
and edit everything before they submit.

## Goals

- A client who starts the questions knows they're brief and can be edited before submitting.
- The pearl cube appears where there's room for it, and nowhere else.
- The order page and the order email read as a receipt: what happens next, what they asked for, what they paid, and
  who to ask.
- The save-for-later email lets a client review their answers without opening the app.

Anti-goals:
- Changing the 15 questions.
- The pearl cube on the Home screen, for now (the owner's call).
- Animation that slows a client down or ignores the phone's "reduce motion" setting.

## Approaches

- **Emails: pearl cube as an image file served by the site (picked).** The site already serves its icons, and a PNG
  works in every mail app. Inline SVG doesn't work in Gmail. Attaching the image to each email (CID) makes the emails
  heavier and some apps show it as an attachment.
- **Question-page cube: one cube in the app frame, shared by every question screen (picked).** Each question is its
  own screen that remounts, so a cube inside the screen would reset on every Next and couldn't animate the step.
- **Intro splash: an overlay shown once over the first question (picked).** A new route would change the link
  contract that the emails rely on (`router.ts`). The overlay needs no new address.

## Design

1. **Header:** the line logo stays on every screen.
2. **Home:** unchanged (factory, slogan, Begin).
3. **Intro splash, after Begin.**
   - It shows only for a fresh start: Begin with no answers yet, or a widget link (`#start-…`). A client picking up
     where they left off doesn't see it.
   - The pearl cube spins in, then: **"A few quick questions."** and "Answer as best you can — you'll review and edit
     everything with us before you submit."
   - It moves on by itself after about 3.5 seconds. A tap anywhere, or **Let's go**, moves on at once.
   - With "reduce motion" on, it appears without the spin.
4. **Question pages and the links page:** the pearl cube, centred, above the progress bar, about 96 px, with no
   slogan. Each Next gives it a quick hop and a full spin with a mint glow, under half a second. Back spins the other
   way. No movement with "reduce motion".
5. **Thank you, <name> (Paid):** the pearl cube, centred, replaces the white circle and spins in once when the page
   opens.
6. **App icons:** the pearl cube on a light tile (`#eef0f2`), for `icon.svg`, the 192 and 512 PNGs, the maskable
   icon and the Apple touch icon. The browser-tab favicon stays the line cube, because the pearl cube is too faint at
   16 px. The same images go in the marketing notes.
7. **The order page**, top to bottom:
   - unchanged: the order number and name, the headline, the belt and the stage card;
   - **What happens next**, in 3 steps (shown until the client approves or declines):
     1. We write your brief: a plan of your app, at the latest by <date>.
     2. You read it here. Approve, and we charge the <hold> we're holding; decline, and the hold is released and you
        keep the brief.
     3. We build it, you test it with your plan's rounds of changes, and you get your app and its code.
   - **What you asked for:** the summary cards, then "N photos" and the links they added;
   - **Your plan and payment:** the plan name, "<fee> paid (credited to the total)", and "<hold> held, not charged
     until you approve";
   - **Questions?** "Email team@ninthwindow.app, or reply to any email from us."

   order-view also returns `refLinks` (from the order's answers) and `photos` (a count), never the photo files.
8. **Emails:**
   - Every client email has the pearl cube centred at the top (`https://ninthwindow.app/icons/email-cube.png`, alt
     "NinthWindow") and a `reply_to` of `team@ninthwindow.app`.
   - **The order email:** "Thank you, <name>.", then the 3 steps, then "What you asked for" with the summary cards
     (title and text), then "Questions? Just reply to this email."
   - **The save-for-later email:** "Here's what you've told us so far", with a card per answered question (or the
     summary cards, if the client reached the summary), then the Continue button.
   - Each card's text is cut at 600 characters, and the summary is cut at 20 cards. All of it is escaped.
   - The other client emails (reminder, order moved, hold confirm) only get the cube and the reply-to. The owner alert
     is internal and stays as it is (Claude's call).

## Left to the builder

- Exact animation curves and timings within the limits above.
- Test layout.
