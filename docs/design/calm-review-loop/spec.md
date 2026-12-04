# A calm review loop

A redesign of how an author reviews a board: look at a mock, leave notes, read what Claude did about each one, approve, move on. It was designed with the plugin itself (this folder is its export) and reconciled against **0.5.0**.

Open [`index.html`](index.html) for the board: every state as a mock, read-only, with its intent beside it. Screenshots are in [`screens/`](screens/). Each mock is a 1440×900 picture of the board, with a fictional sample project under review inside it (Ledgerly, "Getting paid faster", 17 states). The mocks link only [`theme.css`](theme.css), which holds the board's own stylesheet plus what this design adds; they do not use the kit, because the kit's button and chip classes clash with the board's.

This is a spec of the experience, not a build plan.

## Overview

**Who it is for.** One author reviewing a board Claude wrote, usually a designer deciding whether each state is right.

**Why change it.** Nine real boards (30 marks) showed four things the current loop handles badly:

- About a third of marks were questions ("How would this wrap?", "What is the best design call here and why?") and some were praise ("I like the alignment"). Every mark becomes a job that edits the mock.
- Claude's only way to answer is one summary line per job, shared by every mark on the screen, or a sentence written into the state's intent. Disagreeing takes a fresh pin with no history ("No, that's not quite right…").
- Resolved marks fade but stay drawn on the mock, so a state that has been through two rounds is cluttered with feedback about a design that no longer exists.
- Four of the nine boards never got a mark and six were never exported. The board cannot say whether a state was approved or never looked at.

**The idea.** One thing at a time. The mock is the screen. Notes, Claude's replies, past versions and everything else appear when they are needed and leave when they are done.

**The key choices.**

1. **A note gets a reply.** Each note comes back with one reply from Claude, labelled by what it did: *Answered*, *Changed*, *Kept* or *Didn't change*. The author can reply on the same note.
2. **No kinds.** The author just writes. Claude tells a question from a change request from praise, and its reply says which it took it as.
3. **A version is a round.** Every job makes a new version of the state, and it arrives clean. Notes are drawn only on the version they were written on. Past versions open read-only, exactly as they were reviewed.
4. **One primary button**, which changes with the moment: Approve, Send 3 notes, Next state, Send 1 reply, Try again.
5. **Two statuses on the board:** approved, and new from Claude. Everything else is no status.
6. **Rare things are asked for, not shown.** Other options, other widths, design-system checks, whole-board requests and finding a screen have no permanent controls.
7. **Three colours carry meaning:** orange is the author's notes, blue is Claude, green is approved. Amber appears only when something went wrong or Claude said no.

## How this sits on 0.5.0

The calm workspace is **0.4's full screen, made the default way to look at a state**, with replies and versions added. It is not a second layout beside it.

| In 0.5.0 | In this design |
|---|---|
| Full screen (F) hides the top bar, sidebar, rail, strip and panel | The workspace always looks like this, plus a slim top bar and one line under the mock. |
| The floating toolbar: vertical, docked left, draggable by its grip | Kept as is. Its contents shrink to Note, Draw and Ask Claude. Send and Exit move to the top bar (the one primary button, and back). |
| The marks panel beside the toolbar, where notes are written off the canvas | **Changed.** Notes behave like comments in Figma: a note is a numbered pin on the mock, a click opens it at the pin, and the side panel is the list of notes and replies. 0.4.1 put the panel beside the toolbar so the toolbar never moves; no reason for keeping notes off the canvas is written down. See Open questions. |
| Resolved marks fade and fold into "Resolved (n)" | **Replaced** by versions: a new version is clean, and old notes live on the version they were made on. |
| Activity lists jobs and their summaries | **Replaced** in the workspace by per-note replies, and by saying problems where the author is looking. |
| Send to Claude, Ask Claude…, Activity and Export in the top bar | The top bar holds one button. Ask Claude is in the toolbar; Export appears at the end of the review. |
| Export is a request box the author can extend | Unchanged. The wrap-up's Export the spec sends that same request. |
| Flag for removal, the author's notes on a screen and state, the full intent (side panel) | Moved behind **More** on the line under the mock. The trash button on board frames stays. |
| The board scrolls down; a flow's screens stack | Unchanged. The board mocks use it. |
| Whole app panel and the "Find a screen" filter in the sidebar | Moved behind two keys on the board: `/` to ask, `⌘K` to find. |
| The component library | Unchanged. See Open questions for what a component fix means for versions. |

## What this asks of the plugin

Stated as capabilities, so the build session can decide how.

- **A reply per note.** Today a mark stores the author's note and a status, and a job stores one summary of at most 500 characters. Each note needs Claude's reply and its outcome, and the worker has to write one for every note.
- **Answering without editing.** A job must be able to finish having changed no files, when every note was a question or praise.
- **Open and closed notes.** A note's drawing is shown only while the note is open; at rest only its number is drawn. This is view state, not stored.
- **Replying back.** A reply from the author reopens the same note with its thread, and the next job's pack carries the whole exchange.
- **Versions.** `history/` already holds each state's files as they were before a job. They need to be served, listed per state, and each note needs to record the version it was written on.
- **Approval.** A per-state approved flag, set by the author.
- **Looked-at.** Whether a version has been opened since it arrived, for the "new from Claude" dot.

Round trips stay turn-based: a reply goes out when the author sends and Claude is connected, and comes back in a minute or two. Nothing here needs live chat.

---

## Flow: One review, start to finish

The whole experience in order, for one author and one board.

### 1 · Open the board

#### A fresh board

![A fresh board](screens/j1-open--fresh.png) · [mock](mocks/j1-open--fresh.html)

**What's on screen.** The board as 0.5.0 lays it out: a flow title and intent, then one screen card under another, each with its states side by side. Above the first flow, one line: "17 states to look at." and an empty progress track. The top bar holds the sidebar toggle, the project name, Claude's status and one button, **Start review** (R). The sidebar lists flows and screens with plain state counts. No frame carries a status.

**Decisions.** A new board has one obvious way in. Nothing is marked "not looked at"; absence of a status means exactly that. The only permanent trace of the two board keys is a faint "/ ask · ⌘K find" at the end of the review bar.

### 2 · Look at one state

#### Just the mock

![Just the mock](screens/j2-look--clean.png) · [mock](mocks/j2-look--clean.html)

**What's on screen.** The mock, fitted to the window at 83%. A top bar with back, "Invoices · A busy month", a pager "1 of 3" and **Approve** (A). The toolbar at the left edge: grip, Note, Draw, and Ask Claude with a green dot meaning Claude is connected. Under the mock, one line: the state's intent in a sentence, then "Why · More".

**Decisions.** Looking comes before marking, so nothing competes with the design. The screen's other states are a pager, not a strip of thumbnails. The project name is not in the top bar; it is the board you came from and is on the back button's tooltip. The mock is always fitted, so there is no zoom control. Approve is offered at once, for the state that is simply right.

#### More about this state

![More about this state](screens/j2-look--more.png) · [mock](mocks/j2-look--more.html)

**What's on screen.** "Why · More" pressed, with a popover opening upward from it: *Why it looks like this* (the state's full intent, then the screen's); *Your note* (one line on this screen, one on this state, and "Claude reads these with every note you send"); *Remove* ("Remove this state", "Remove the whole screen", and "Flags it; nothing is deleted until you send").

**Decisions.** This is the home for what 0.5.0 keeps in the side panel. Removal lives here and on the board's frames, never in the toolbar, because it is rare and destructive. It has no red fill.

### 3 · Leave notes

#### Writing a note

![Writing a note](screens/j3-note--writing.png) · [mock](mocks/j3-note--writing.html)

**What's on screen.** An ellipse drawn around the overdue banner, numbered 1. Just under it, a small popover: the number, a text field with the note, Delete and **Done** (Enter). Draw is pressed in the toolbar, with a strip of four shapes beside it (box, ellipse, arrow, pen). The top-bar button reads "Send 1 note" as a secondary button.

**Decisions.** The popover is the only place the note's text lives. There is no kind to pick. Draw holds the four shapes, so the toolbar has two marking tools where it had six. As soon as a note exists Approve leaves the top bar; the send button stays secondary until the note is Done, so there is one primary on screen.

#### Three notes, ready

![Three notes, ready](screens/j3-note--ready.png) · [mock](mocks/j3-note--ready.html)

**What's on screen.** Three numbered pins on the mock, all orange, and nothing else: the ellipse, arrow and pen stroke they belong to are hidden. Pin 2 is pointed at, so it glows; no text appears. Under the mock, a quiet **3 notes** button. The one button reads **Send 3 notes** (⌘Enter).

**Decisions.** At rest a note is only its pin, so notes never pile up over the design. Pointing at a pin highlights it and shows no text; reading a note takes a click. The button says what it will do. Approve is not offered while notes are unsent; deleting them brings it back. The three notes are a question, a change request and praise, and nothing on screen distinguishes them.

#### Opening a note again

![Opening a note again](screens/j3-note--reopen.png) · [mock](mocks/j3-note--reopen.html)

**What's on screen.** Pin 2 was clicked. Its arrow is drawn again, the pin has a ring, and a popover is open beside it: the number, "2 of 3" with previous and next, a close button, the note's text in an editable field, Delete and Done. Notes 1 and 3 are still only pins.

**Decisions.** Click opens a note; click elsewhere or Esc closes it. Left and right arrows step through the state's notes while one is open, which replaces glancing by hover. The popover opens on the side of the pin away from what the note points at, and can be dragged. Done is an outline button, because Send 3 notes stays the one primary.

#### The list of notes

![The list of notes](screens/j3-note--list.png) · [mock](mocks/j3-note--list.html)

**What's on screen.** The 3 notes button is pressed and the side panel is open: "Your 3 notes · Not sent yet", one card per note with its number, time and text. Card 2 is pointed at, and pin 2 glows on the mock. The mock is smaller to make room, as it is when replies are open.

**Decisions.** The list is the same panel that later holds Claude's replies, so a round is read in one place from the first note on. It is closed by default. Clicking a card opens that note at its pin.

### 4 · Claude works

#### Sent, moving on

![Sent, moving on](screens/j4-wait--working.png) · [mock](mocks/j4-wait--working.html)

**What's on screen.** The mock slightly dimmed, the notes locked, a blue label on it: "Claude is working on your 3 notes". The top bar shows a "Claude is working" pill and the one button **Next state →**. The toolbar's tools rest. Under the mock: "You'll get V2 here when it's ready. Nothing to do on this state until then."

**Decisions.** The author should not wait, so the way forward is the next state. There is no progress detail beyond the one label. Claude's status returns to the top bar as a pill only when it is working or offline.

### 5 · Read what came back

Needs a reply per note and versions; see "What this asks of the plugin".

#### V2, with Claude's replies

![V2, with Claude's replies](screens/j5-read--replies.png) · [mock](mocks/j5-read--replies.html)

**What's on screen.** V2 of the mock, with no notes drawn on it. Beside it, a panel: "Claude replied to your 3 notes · 10:52 · made V2 · took 1 min 48 s", then one card per note with the author's note in a line, an outcome label and Claude's reply. Reply 2 (*Changed*) is pointed at, so a dashed blue outline on the mock shows where it applies, and the card offers Reply and See V1. Under the mock, on the right: the version chips V1 and V2 (V2 pressed, with a blue dot because it is new) and a pressed "3 replies" button. The panel's foot says the notes and replies stay with V1.

**Decisions.** One reply per note, labelled *Answered*, *Changed*, *Kept* or *Didn't change*. The question got an answer and a reason; the praise got "Noted… I'll keep them that way". The new version is clean. The replies button opens and closes the panel and sits with the version chips, because the replies belong to that version (settled by the author's mark: "There needs to be a way to open this side panel when it's closed"). Its icon is a reply arrow, so it is not mistaken for Ask Claude.

#### Replies closed

![Replies closed](screens/j5-read--closed.png) · [mock](mocks/j5-read--closed.html)

**What's on screen.** The clean V2 at full size, with the chips and an unpressed "3 replies" under it. Approve is the one button.

**Decisions.** Closing the list leaves nothing of the round on screen except the way back to it. R toggles it.

#### Replying to Claude

![Replying to Claude](screens/j5-read--reply-back.png) · [mock](mocks/j5-read--reply-back.html)

**What's on screen.** The replies panel with card 2 open for a reply: a text field ("Not quite. Keep the grouping, but one Remind for the whole group, not a button per row."), Reply and Cancel, and "Goes to Claude as round 2, with this exchange." Cards 1 and 3 fold to one line each. The one button reads **Send 1 reply**.

**Decisions.** Disagreeing is a reply on the same note, not a new pin. It becomes the first note of the next round, with its history attached.

#### Looking back at V1

![Looking back at V1](screens/j5-read--past-version.png) · [mock](mocks/j5-read--past-version.html)

**What's on screen.** V1 with its three notes as pins. Pin 2 was clicked: its arrow is drawn and its thread is open beside it, with "2 of 3", the outcome **Changed**, the author's note, Claude's reply and a Reply field. A bar above the mock: "You're looking at V1 · reviewed 10:44–10:48 · the mock is read-only", with Compare with V2 and **Back to V2**. The panel is titled "Round 1 · V1" and lists the three notes and replies, note 2 selected. Under the mock, V1's own intent, and the chips with V1 pressed.

**Decisions.** This is where old feedback lives. The mock is read-only here but a thread is not: a reply written on V1 goes to Claude as the next round, the same as a reply from the list on V2. Approve and the toolbar are absent, not greyed out, so Back to V2 is the only primary button.

#### Before and after

![Before and after](screens/j5-read--compare.png) · [mock](mocks/j5-read--compare.html)

**What's on screen.** One frame with V1 on the left of a vertical handle and V2 on the right, labelled either side of the handle. A bar above: "Comparing V1 and V2 · drag the handle", with Restore V1 and **Done** (Esc). Under the mock, Claude's one line on what changed.

**Decisions.** One control, because the question is only "what moved". No side-by-side mode and no change list. Restore V1 is the single exit other than Done.

#### Round 2: V3 and a no

![Round 2: V3 and a no](screens/j5-read--round-two.png) · [mock](mocks/j5-read--round-two.html)

**What's on screen.** A clean V3 and a panel with two replies. Reply 1 is *Changed*. Reply 2 is *Didn't change*, in amber, with Claude's reason and two plain buttons, "OK, leave it" and "Do it anyway". Approve is in place but disabled; under the mock, where the intent was, "1 reply needs you".

**Decisions.** The second round looks like the first. *Didn't change* is the only reply that asks for an answer, and until it has one the state cannot be approved. Neither exit is primary, because Claude should not steer the answer.

#### Three versions

![Three versions](screens/j5-read--versions-menu.png) · [mock](mocks/j5-read--versions-menu.html)

**What's on screen.** V3 clean, with chips V1 V2 V3 under the mock. V2 is pointed at, and one line beside the chips reads "10:52 · from your 3 notes".

**Decisions.** Versions are chips, not a menu: an open menu covered the mock being reviewed, and opening a version should be one click. A state with one version shows no chips. Rounds never pile up on screen.

### 6 · Approve and move on

#### Approve

![Approve](screens/j6-approve--approve.png) · [mock](mocks/j6-approve--approve.html)

**What's on screen.** The clean V2, Approve just pressed. Under the mock, in place of the intent: "✓ Approved · going to Sorting, a row selected · Undo".

**Decisions.** Approve moves straight to the next state, so a review is a run of looks and approvals with notes only where needed. The top bar holds only back, the screen and state, the pager and the one button (settled by the author's mark: "The header is starting to get a little crowded. Think about what actually needs to be here and what can either go away or be moved elsewhere"). Things about this version sit under the mock; messages of the moment take the intent's place there; Claude being connected is a dot on Ask Claude.

#### The board, midway

![The board, midway](screens/j6-approve--board-midway.png) · [mock](mocks/j6-approve--board-midway.html)

**What's on screen.** "9 of 17 approved · 2 have something new from Claude" and a track, green over grey. The one button is **Continue** (R), with "Next: Invoices · A busy month" beside it. Frames carry a green tick, a blue dot with "New from Claude", or nothing. The sidebar shows approved over total for each flow and screen, a tick when a screen is done, a blue dot when it has something new.

**Decisions.** Two statuses only. A state the author opened and left without approving has no status; it stays plain and Continue returns to it, because "seen" is not a decision.

### 7 · Wrap up

#### Everything approved

![Everything approved](screens/j7-finish--all-approved.png) · [mock](mocks/j7-finish--all-approved.html)

**What's on screen.** "✓ 17 of 17 approved." and a full green track. Every frame and sidebar row has a tick. The one button is **See what was decided →**.

**Decisions.** Decisions and Export are not offered before this, because there is nothing to decide or export yet. The board stays browsable.

#### What was decided

![What was decided](screens/j7-finish--decisions.png) · [mock](mocks/j7-finish--decisions.html)

**What's on screen.** A calm page in place of the board: "What was decided · This is what the spec will say. Edit anything." *Decided · 3*, each a sentence in the author's words with the state and round it came from; one is being edited. *Still open · 2*, questions from Claude that a builder would hit, each with Decide now and Leave for the build. The one button is **Export the spec**, with the folder it writes to.

**Decisions.** The review produces its own summary as it goes, so export stops being a reconstruction from resolved marks. Things Claude decided that the author never confirmed are listed as open, not settled.

---

## Flow: When it doesn't go to plan

The workspace has no Activity panel, so trouble is said where the author is looking, in words, with what happened to their notes. Problems appear on the one button and the line under the mock, never in a dialog.

#### Sent while Claude is away

![Sent while Claude is away](screens/trouble--offline.png) · [mock](mocks/trouble--offline.html)

**What's on screen.** A "Claude offline" pill. The three notes as locked pins, the mock not dimmed, a neutral label on it: "3 notes queued · they go when Claude is back". The one button is Next state. Under the mock: "Claude isn't connected. Your notes are saved; nothing to do here." and Take them back.

**Decisions.** Sending works offline, as it does today. The label is not blue and the mock is not dimmed, because Claude is not working yet. The author can unsend.

#### Claude couldn't finish

![Claude couldn't finish](screens/trouble--failed.png) · [mock](mocks/trouble--failed.html)

**What's on screen.** The notes back on the mock, unsent and editable. The one button is **Try again**, with "3 notes". Under the mock, after a small amber dot: Claude's reason in a sentence, then "Your 3 notes are back, unsent. The mock is unchanged." Note 2, which the reason names, has a thin amber ring.

**Decisions.** A failed job hands the notes back and leaves no half-made version.

---

## Flow: Only when you ask

Other options, other widths and design-system checks are wanted a few times a review, so they get no permanent controls.

#### The Ask menu

![The Ask menu](screens/ask--menu.png) · [mock](mocks/ask--menu.html)

**What's on screen.** Ask Claude pressed in the toolbar, and beside it a field ("Ask anything about this state…") over four suggestions, each with a faint hint of what comes back: "Show me other options for this", "How does it look at 768 wide?", "Can we build this with Ledgerly's design system?", "Why did you design it this way?". Last line: "Or just leave a note on the mock."

**Decisions.** One door for every request about a state. The suggestions teach what is possible in the author's words. The design-system question is about the *product's* components, not 0.5.0's component library, and is worded so.

#### Options come back

![Options come back](screens/ask--options.png) · [mock](mocks/ask--options.html)

**What's on screen.** In place of the single mock, three in a row: A · Banner (tagged "now", Keep this), B · On the rows, C · A number up top (Use this), each with one line of trade-off. A bar: "Claude drew 2 other ways to surface overdue invoices". Ask for more and Close (Esc) are in the top bar.

**Decisions.** The current design is always option A, so the comparison is honest. Using one makes it the next version, and the view goes away. Approve and the toolbar are hidden here: Approve would be ambiguous about which option it approves, and options cannot take notes.

#### Asking about the whole board

![Asking about the whole board](screens/board-wide--ask.png) · [mock](mocks/board-wide--ask.html)

**What's on screen.** The board, with a field opened by `/`: the request, *Applies to* (The whole board · 17 states, or One flow…), one line on what Claude will do, the design direction as one editable line, and Send to Claude.

**Decisions.** Whole-board requests and the design direction keep their 0.5.0 behaviour (theme first, exclusive job) and lose their permanent place in the sidebar.

#### Finding a screen

![Finding a screen](screens/board-wide--find.png) · [mock](mocks/board-wide--find.html)

**What's on screen.** A finder opened by `⌘K`, with "over" typed: results grouped by flow, matching letters heavier, a screen's states indented under it, status as tick or blue dot. It matches on intent text too.

**Decisions.** One real board reached 61 states. A finder on a key replaces the always-visible filter box.

---

## Decisions settled

With the author, in the order they were made.

1. **Old feedback does not stay on the current mock.** A new version arrives clean; past versions can be opened with their notes. The author's words: resolved marks staying visible "in a more muted color" made the mock cluttered.
2. **Simplify by progressive disclosure.** An earlier draft with a filmstrip, a tabbed inspector, three kinds of mark and status pills was rejected as "cluttered and confusing". Everything in this spec is the result.
3. **A two-way conversation with Claude** is wanted; the author noted the current build is one-way.
4. **The replies panel can always be reopened**, by a button that sits with the version it belongs to.
5. **The top bar holds only what must be there:** back, the screen and state, the pager, one button.
6. **Versions are chips under the mock**, not a menu that covers it.
7. **The toolbar is 0.4's: vertical, at the left edge.**
8. **Reconcile with 0.5.0 before proposing anything**, which produced the table above.
9. **Notes work like comments in Figma.** A pin on the mock, opened at the pin, with a list in the side panel.
10. **Click to read a note, not hover.** Figma previews a comment on hover and its users complain that previews appear while the cursor is passing; here hover only highlights the pin.

## Open questions

For Chris, as the plugin's author:

- **Notes at the pin, or beside the toolbar?** Notes have been written in a side panel since the first release, and 0.4.1 kept that in full screen. This design opens a note at its pin and keeps a list in the side panel. Was there a reason to keep note text off the canvas, and do pins-only at rest plus click-to-open answer it?
- **Drawings hidden at rest.** A box or arrow shows only while its note is open. Is the pin alone enough to find a note that marks a large area?
- **Is Activity still needed?** It has no place in the workspace. Whole-board jobs and exports may still want it on the board.
- **A component fix touches many states.** In 0.5.0 one job can change every screen that uses a component. Does each of those states get a new version, and what does its chip say it came from?
- **The export writes local paths.** `index.html` embeds the project's `repo` path and each job's `history` path. They were removed by hand from this export.

For the author:

- **Approve is disabled while a "Didn't change" reply is unanswered.** It is the one moment with no primary button.
- **A failed job uses amber twice**, a dot on the reason and a ring on the note it names. Possibly one too many.
- **The Ask field covers the left of the mock** while open. It is temporary and the mock is dimmed.
- **Before and after is smaller** than every other state (77.5% against 83%), because its bar takes height.
- **The board's own top bar still says "Claude connected".** The workspace hides it when connected; should the board?
- **A flow-scoped request** is offered in the whole-board Ask but not drawn as its own state.

Decided by Claude and never confirmed:

- Dropping the "Whole app" item and the "Find a screen" filter from the sidebar.
- The four outcome labels and their wording.
- Enter finishes a note; sending is always a deliberate press of the one button.
- "Seen" has no status.
- The mock is always fitted; there is no zoom in the workspace.

## Not in this design

- Devices and custom sizes beyond "how does it look at 768 wide?" as an Ask. 0.3.0's per-state devices are unchanged.
- The phone and tablet focus views. Every mock here is a desktop state; the toolbar and the line under the mock have not been tried at 390 wide.
- Dark mode. The board's stylesheet supports it and the new styles use its variables, but no dark render was checked.
