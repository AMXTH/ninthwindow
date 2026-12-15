// COPY of docs/house-style.md (ruling R1: that file is the source; edge functions must import only from
// supabase/functions). houseStyle.test.ts fails if the two drift. Edit the Markdown, then copy it in here verbatim
// (inside the template literal, write \` for a backtick, \\ for a backslash and \${ for a dollar-brace).
export const HOUSE_STYLE = `# The NinthWindow house style

Every NinthWindow app is different: its subject, colours, words and gadgets come from the client. What stays the same is the care. Think of a good burger place: the menu changes, but you know whose kitchen it came from. This page is that kitchen's way of cooking.

Two readers use it:

- **The draft writer** (Claude, writing the brief and the build plan for an order). Use it to shape the idea, keep it inside the scope cap, and name the look, the hero gadget, the second layer and the mints in the build plan.
- **The studio robot** (Claude, building the app). Use it for how the app looks, feels and is made.

For the robot, the studio's \`CLAUDE.md\` comes first. Where this page and \`CLAUDE.md\` disagree, \`CLAUDE.md\` wins. Where this page and the build plan disagree on what to build, the build plan wins; this page decides how it is built.

## Scope cap

Every plan fits inside this cap. It keeps each app to something one robot build can make well.

- **One main purpose.** "Track when I water my plants" is one purpose. "Plants, meal plans and a budget" is three apps: pick the one the client cares about most.
- **At most 5 main screens.** Settings and an about screen do not count toward the five.
- **Phone-only.** Data stays on the phone. No accounts, no sign-in, no shared data or live sharing between people (that needs a server), no outside service that needs a key or a subscription. Sending something through the phone's own share sheet or an exported file is fine.
- **Anything the phone's browser can do.** Camera, microphone, recording and playing sound, notifications, vibration, working offline, exporting and importing a file.
- **Fits one robot build.** React and the browser's own features only. The robot cannot add libraries, so nothing in the plan may need one.

When the client's idea is bigger than this, do not refuse it and do not squeeze it all in. Shape a first version that fits and does its one job well, then end the brief with a section titled exactly \`Later, if you want it\`. List the rest there in plain words, one line each. That list is the client's road map: they can come back to us for it, build it themselves, or hand it to their own AI.

## Clean, beautiful code

The app does not end with us. A developer, or the client's own AI, should be glad to take it over.

- Small files with one job each. A screen file holds the screen; logic lives in plain functions beside it.
- Clear names over comments. Write a comment only for a reason the code cannot show.
- Every screen has a test. Logic (counting, dates, scoring, saving) has unit tests written before the code.
- Save and load through \`src/storage.ts\` only, with a version number on saved data so a later build can move old data forward.
- No dead code, no commented-out blocks, no stray logging.
- Plain TypeScript types for the app's data, in one place.
- A beginner should be able to read any one file in a few minutes and know what it does.

## The look: the client's, not ours

Every app gets the visual style that suits its client and subject. NinthWindow's care shows in the craft, not in one look stamped on every app. Working in many styles is part of the job.

- Pick the style from what the client said they like, their references and the subject: clean and calm, bold and graphic, soft and friendly, editorial, playful and illustrated, dark and focused, and so on.
- **The tactile hardware look (\`## tactile-gadget-ui\` below) is one style among many, and a rare one.** Use it only when the client asks for a physical, device-like, skeuomorphic or retro-gear feel, or the subject is itself hardware (music gear, cameras, instruments, toys). Expect it on roughly 1 client app in 10 to 20. When in doubt, choose another style.
- The draft writer states the look in the build plan in one line that starts \`Look:\`, for example \`Look: clean and calm, white with soft blues, flat cards, rounded type\`. It names tactile-gadget-ui on that line only when the rule above calls for it.
- The robot builds the look the \`Look:\` line names, and uses tactile-gadget-ui only when that line names it. With no \`Look:\` line, it picks a clean style that suits the subject, not the tactile one.

## One hero gadget

Every app has at least one out-of-the-ordinary control at its heart: the thing people remember and want to show a friend. It is not a form or a list with a nicer font. It is made in the app's own look: a physical-feeling device in a tactile app, a bold animated dial in a graphic one, a calm sliding card in a minimal one.

- It comes from the client's subject. A plant app might have a moisture gauge you tap to "water"; a practice timer might have a latching key and a rolling counter; a recipe app might have a deck of index cards. Never bring in a gadget from another app's world.
- It uses the client's colours and fonts, not NinthWindow's.
- It does the app's main job. The hero gadget is how you use the app, not decoration beside it.
- It answers a touch in a way that feels good, in the app's look (light, shadow and material only when the look is tactile; see \`## tactile-gadget-ui\` below).
- The owner's own apps (Ear Candy, Idea Deck, Stem-Spitter, Eight Windows) show the spirit: playful, solid, made with care. Take the spirit only. Never copy their gadgets, layouts or names.

The draft writer names the hero gadget in the brief in one or two sentences, so the owner can critique it before anything is built.

## A second layer

The app does its job and also invites a little exploring. It should leave people with an idea, a pattern or a small spark, and where it fits, bring them closer to someone through a hand-off the client makes themselves (never a server feature).

- A pattern it notices: "You water most on Sundays." "Your best practice days follow a rest day."
- A "try this" nudge, offered once and easy to dismiss.
- A view that shows the same data a new way: a week as a ring, a year as a field of dots.
- A way to send something the client made through the phone's own share sheet or as an exported file they send themselves, never through an account or a server.

Keep it quiet. The second layer is found, not pushed. It never blocks the main job, never nags, and never needs the network.

The draft writer names the second layer in the brief, next to the hero gadget.

## Feel

- **Motion with a purpose.** Things move because something happened: a key sinks, a counter rolls over, a card leans while your finger drags it. When the action ends, the movement ends too. Nothing moves just to fill space.
- **Reduced motion is respected everywhere.** When the phone asks for reduced motion, there is no animation: changes happen at once. Check this in a test.
- **Instant response.** Act on \`pointerdown\` for pads and keys, so a tap feels immediate.
- **Sound or vibration where it suits.** A soft click on a key, a short buzz on a hold that completes. Make sounds with the Web Audio API in code (no sound files from other sites), keep them quiet, start audio only inside a tap (phones require it), and give a setting to turn sound off. Use vibration only where the browser offers it, and never rely on it.
- **Works offline.** Every screen opens and works with no connection, from the first launch after install.
- **Phone first.** 360 px wide in portrait and in landscape, no sideways scroll, touch targets of at least 44 x 44 px, safe-area padding, readable text with good contrast.
- **Words are few.** Controls carry an icon or up to three words. If a gadget needs a paragraph to explain, change the gadget.

## The 9-rhythm

A quiet shared measure, so every NinthWindow app's layout and motion feel related. This is a style choice, not an engineering rule: break it whenever the app needs something else (a 44 px touch target stays 44 px).

- **Spacing in steps of 9 px:** 9, 18, 27, 36, 45, 54. Use these for padding, gaps and margins. Put them in CSS custom properties (for example \`--s1: 9px; --s2: 18px; --s3: 27px; --s4: 36px\`) and use only those.
- **Base motion around 153 ms.** Quick moves (a press, a light turning on) at about 153 ms; larger moves (a card sliding in) at a small multiple of it. Put the time in one custom property, such as \`--beat: 153ms\`.
- **Reduced motion turns it off.** Under reduced motion, durations drop to none; the rhythm is never a reason to animate.
- Corner radii and type sizes may follow the same steps where they look right. Never force it.

## Mints on the pillow

A mint on the pillow is a small, easy-to-miss touch that shows someone cared. In a NinthWindow app it also shows a love of the symmetry in mathematics. Most people will never notice; the ones who do should smile.

**At most two per app.** The draft writer picks them and lists each one in the build plan in one line, so the owner sees and checks every one before handover. The robot builds only the mints listed in the build plan, and nothing else of the kind.

Ideas to choose from (or invent one in the same spirit):

- Motion timed on 153 ms.
- A loader of 9 dots.
- A tiny cube on the about screen that, when held, shows one line of maths.
- A counter that glows softly each time it passes a multiple of 9 (the number itself is unchanged).

Facts a mint may show (each one checked):

- Number the letters A = 1, B = 2 and so on. N-I-N-T-H-W-I-N-D-O-W adds up to 153.
- 1³ + 5³ + 3³ = 1 + 125 + 27 = 153: 153 equals the sum of the cubes of its own digits.
- 153's digits add to 9 (1 + 5 + 3 = 9).
- 153 = 1 + 2 + 3 + … + 17, the 17th triangular number.

Rules, with no exceptions:

- A mint never changes what the app does, never slows it, and never gets in the way of its main purpose.
- A mint never reaches the network, never reads or stores anything new, and never hides code that does anything beyond showing itself.
- A mint is plain, readable code like the rest of the app, with a test.
- Nothing over the top: no splash screens, no hidden menus, no message that interrupts.
- Any maths shown is true and stated as maths. No claims of luck, meaning or mystery.

## tactile-gadget-ui

**Only when the build plan's \`Look:\` line names it** (see \`## The look\` above): mainly for the owner's own product suite, and rare in client work.

The owner's skill for making controls look and behave like well-made physical gadgets. It sets how things are lit, what they seem made of, how deep they sit and how they answer a touch. It carries no subject of its own: what the gadgets are comes from the client's app, and the colours and fonts stay the client's. The robot has the full skill and its CSS recipes; this is the short version.

What it brings to a client app:

- **One light, from the upper left, everywhere.** Each raised body has a lit top edge, a darker lip underneath, a gradient from light to dark, and two shadows: a tight one that seats it and a long soft one that lifts it. Recessed parts (screens, slots, wells) are lit the other way round.
- **Materials with grain.** A faint noise texture on bodies and on the surface they sit on. Rubber pads and knobs look satin (a wide, soft highlight), not glossy. A family of finishes (light, dark, colour) so the gadgets feel like a set.
- **Light as feedback.** Only screens and small lamps glow. Active, right, wrong, selected and progress are shown with light first, words last.
- **One gadget per job.** Choose each control by how the action feels in the hand: a key that stays down while something runs, a switch for two states, a knob or slider for an amount, a hold-to-fill button for anything that cannot be undone, a deck of cards for browsing.
- **Press feels real.** A pressed pad sinks a couple of pixels and its shadow collapses. Never show a press with a colour change alone.
- **Build rules.** Touch targets of 44 px or more; act on \`pointerdown\` and swallow the ghost click that follows when the press changes the screen; knobs and faders work by drag and by keyboard with slider roles and values; fit 360 px both ways; respect reduced motion.

## app-dev-harness

The owner's skill for how apps are built and tested. It contributes the build defaults and one interface pattern.

What it brings to a client app:

- **Build defaults.** Installable, works offline, phone first, data on the device, no accounts.
- **Tests.** Logic gets unit tests. A browser smoke test visits each screen, taps its main control, and fails on any page error or any sideways scrolling, in portrait (360 x 640) and landscape (640 x 360).
- **The swipe deck** is the default for a collection the client browses (saved items, recordings, recipes, sessions). A swipe moves exactly one card into the middle; the cards either side tip away, get a little smaller and dimmer, and a row of dots below shows the position (tap a dot to jump there). It uses the browser's own scrolling, so the swipe keeps the phone's momentum. Reduced motion turns the tilt and fade off. The cards wear the app's own look; the main action is a tap on the card; destructive actions sit behind a hold, never on the swipe. Use a plain list instead for working lists such as settings.

What it does **not** bring: the skill's own Dev tools panel (notes, reviews, ratings, sending to GitHub). **The robot never adds that panel, or any notes panel, to a client app.** The studio adds its own notes panel to each preview itself.

## digital-root-symmetry

The owner's skill for exploring digital roots and the symmetries of 9. In client apps it is used for one thing only: choosing true facts for the mints and the 9-rhythm. It never shapes the app's code, its main purpose, its security or its design in a way a client would find odd.

What it brings:

- **Compute before claiming.** Check every number in code before it goes into an app or a brief. If it cannot be checked, leave it out.
- **Keep fact, pattern and opinion apart.** A mint states maths, not meaning. Nothing mystical is presented as fact.
- **A few safe facts** (true for whole numbers in base 10): a number's digital root (add its digits, and repeat until one digit is left) equals the number's remainder after dividing by 9, with 9 standing for a remainder of 0 (0 itself has root 0); keep doubling from 1 and the roots go 1, 2, 4, 8, 7, 5, then repeat, while 3, 6 and 9 stay apart from that loop. The 153 facts above are also checked.

## How it grows

This page starts short and grows from real work.

- **Examples.** The owner can mark a sent brief "Use as example". The draft writer reads the three latest examples (brief and build plan) on every new draft, newest first. Examples hold brief and build-plan text only.
- **Draft versus sent.** Every draft is kept, and each sent brief records the draft it came from. The difference shows what the owner changes by hand; that is where new lines for this page come from.
- **Later (Plan 3c).** Claude reads those differences, the owner's Send back notes and the clients' round notes, and proposes new lines for this page. The owner approves each one before it is added.
- **One source.** This file, \`docs/house-style.md\`, is the only place to change the house style. The copy in \`supabase/functions/_shared/houseStyle.ts\` must match it; a test fails if they drift. When one of the owner's skills changes, the private studio repo's full copy is updated by hand and the summary here is checked.
`;

/** The "## Scope cap" section alone (heading included, up to the next "## " heading), for the draft prompt. */
export const SCOPE_CAP: string = (() => {
  const start = HOUSE_STYLE.indexOf('\n## Scope cap\n') + 1;
  const end = HOUSE_STYLE.indexOf('\n## ', start);
  return HOUSE_STYLE.slice(start, end).trim();
})();
