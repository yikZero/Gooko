# Design system of the iPhone app

What the iPhone app decides for itself: sizes of text, spacing, corners and what a finger can hit. Colors, states, icons
and the tone are the same in both apps: [`design-system.md`](design-system.md) §1, §3 and §4. How to write the code is
`.agents/skills/gooko-ios-ui/SKILL.md`. HIG below is Apple's
[Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines/).

Some screens don't follow every rule yet: §9 lists what is known. Bring a screen in line when you work on it, take its
line out of the list, and don't copy what doesn't.

> *Rules are good servants, but poor masters — question them boldly, change them with care.*

## 1. Less than the desktop

A phone shows what a person needs now and keeps the rest one tap away. What the desktop shows on hover, on a second
line or in a nested row goes into a sheet, or is left out. A row that cannot be 44 pt high to the finger is merged with
its neighbors or moved into a sheet, never squeezed.

**Two places.** The bar at the bottom has the assistants and the tasks. The assistants' list is all of them. The tasks are
one list, by where they stand (what to do now) or by project (how each one is), and a task is in one place in either. By
where they stand, what waits on the person is first, and what needs nothing now is a row each at the end, there only when it
has something (what is done always is). By project, those with something that waits come first, and what is set aside is in
its project's page. A task opened from a notification or a link
is among the tasks, an assistant among the assistants, and Back leads to that list.
A long press on the assistants' icon has them in a menu, to go from one to another; it is a shortcut, never the only way.

**A turn.** What it shows is the same as on the desktop, layer by layer: [`design-system.md`](design-system.md) §10. It is
a row of its own, laid out in `ChatRowLayout+Turn.swift` from what `Store/TurnWork.swift` says stands where, and its
distances grow with the text: between two rows as much as between two paragraphs (14 at 17 pt), everything behind the line
set in 16, the answer 4 further from it than the rows are from each other. A line of steps is as high as a line of what was
said, though its letters are smaller: between two of them it stands in the middle, to the eye, at every size.
What is said is 17, all the turn says of itself 15 in one weight, and what a machine said 13 in monospace. All of
it begins on one edge. So does the ink of a mark, the dots of work and the dot of an end, in the middle of the capitals,
and its words come 6 after it: of a turn at work the words of the head are set in by that, and move to the edge as it is
over and the dots go. A time that counts has digits of one width, so what follows moves only when it gains one.

**The steps of a turn.** The calls between two things said are one line: one call its words, several how many of each
kind (`ChatStepWords`): "Edited 2 files, ran 3 commands". What was changed comes first, then what was run, then what was
looked at, two kinds at most; what else there was, it opens on. It says only what is certain: files are counted by their
path, a file changed three times once, and one whose change failed not at all. After them stands what deletes, pushes or
publishes, in the words it has on a line of its own; that a call was broken off is only in its details. Those words are a
statement about the command ("含推送代码", "Pushes code"), never a verb alone in a heavier weight, which reads as a button:
in the list they are gray under the name, which keeps its two lines, and in the details they stand beside the heading over
the command. That a command ends a process is said only there: nearly always it is one the same work started. In a narrow
room the second kind goes first, and what is risky stays longest; no number is cut. Calls without a kind (tasks, reminders)
are the first by its words, and how many they are. A tap opens a sheet: one call its details (the thought before it, what it
was given, what came back), several their list, and each call its details from there. How long a call took is said from a
full second on; under one nothing stands in its place. In the sheet a step's name is 17, a thought 15 and gray, its emphasis
medium and its code in that gray too, what a machine was given or said 13 in monospace, and a time 15 and gray wherever it
stands, at the end of a row too. In the details a long thought is cut to its first lines, so that the command after it is in
sight. Nothing opens in the chat itself, so a command never pushes what is being read. While it
thinks, a tap on that line opens the whole thought in a sheet: it grows there as it is written and stays once it is over,
whatever the turn does next. What a call returned to look at (a picture it read, a screenshot) is in the details of that
call and nowhere else, so a picture that comes in moves nothing. Two kinds show without a tap: those in the answer, and,
small under the head, those of a report a task handed back.

**The bar of a chat.** Back, what the chat is called, and one button. In a task's chat that is a check: one tap finishes the
task, without a question since nothing is deleted, and once the server has it finished the chat is left for the page it was
opened from. Refused, or without the computer, it stays and says why. Only who finished it here is led away, never who
reads a task that was finished elsewhere. The whole title opens the task's details, where everything else about it is. While
the task works, and once it is done, the check stays where it is, faded: the title does not move, and nothing else is there
to be tapped by who reached for it. In an assistant's chat the button is the search.

A task's title is words on the left of a glass that reaches from Back to the check, however short it is: when the title
changes, a pull request appears or the task is done, the three keep their edges. The navigation bar lays it out, 12 from the
button on either side, as the title takes all the room there is (`BarWidth`); nothing measures a button. It is the title
alone, 17 on one line or 14 on two where one is too short, and with a second line under it 14 on one: that the task is done,
or its pull request. Every line begins 16 inside the glass, and in the largest text sizes two lines stop growing before they
touch it. Back is the system's own, without a count: that other tasks have news is seen in the list, and that one waits for
its person by the dot in the app's bar. An assistant's picture and name stay in the middle, from before it is known whose
they are, and its Back says how many others have something unread.

A task's branch is in the details. Background work is a pill over the composer: one is called by its name, more are counted.

## 2. Type

Every size is one of Apple's text styles and grows with Dynamic Type. Pages use `GookoFont`, the chat's Core Text
`ChatTypography`; no view sets a size of its own.

| Size | Style | For |
|---|---|---|
| 17 | `body` | messages, bubbles, prose, what is said between the steps of a turn, a row and the value at its end, a field, a button across a sheet or in its bar, what a task or a project is called |
| 15 | `subheadline` | the line under a name, a small button and the words beside it, the head of a turn, its steps and how it ended, what a head opens, a thought, how long a step took, tables; code, in monospace |
| 13 | `footnote` | a time, a hint under a group, the heading of a section; a command and what it printed, what a provider answered, in monospace |
| 12 | `caption` | a count, a tag; never prose |
| 22, 20, 17 | `title2`, `title3`, `headline` | the first three levels of heading in a message, semibold |

**One line has one size.** A row's name and its value differ by color, not size; so do a line and the button at its end.
What is tapped is 15 or more: iOS itself has 17 in a medium or large button and 15 in a small one, 17 for both ends of a row
and 15 for the line under a name (`UIButton.Configuration`, `UIListContentConfiguration`). A page of rows has two sizes, 17
and 13 for headings and hints, and 15 where a row has a second line.

**The end of a row.** A value or a state at the end of a row is in the middle of its height, in line with the arrow after it,
however many lines the name takes, and in a list of steps also where a line stands under the name. Elsewhere a time or a
state stays on the name's own line when a line about it stands under that.

17 is the default of iOS, and the sizes are HIG's (Typography). `largeTitle` and `title2` elsewhere are for pairing
only. Nothing is smaller than 12.

**Line height.** One line keeps the system's: 22 for `body`, 20 for `subheadline`, 18 for `footnote`, 16 for `caption`.
Prose in a chat has 1.5 × its size (17 gives 25, 15 gives 23), from `ChatMetrics.lineSpacing`. Chinese is commonly set
with a gap of 50 to 100% of the size between lines, less where lines are short
([clreq](https://www.w3.org/TR/clreq/)); a phone's line holds about 21 characters, hence the lower end.

**Weights.** 400, 500 for a name or a button, 600 for a heading. A name differs from its description by color before size.

Look at a change at the default size and at xxxLarge, the largest before the accessibility sizes.

## 3. Color

The table of what each color is for is `design-system.md` §3. Text a person reads has a contrast of at least 4.5:1 up to
17 pt (HIG, Accessibility). `tertiaryLabel` (1.7:1 on white) is for chevrons, separators and placeholders.

**Gray.** What is read second is `.muted` (`Palette.muted`), the desktop's gray: black at 56%, white at 60% in the dark. It has
4.6:1 or more on a page, a sheet and a block of gray, where the system's `secondaryLabel` has 3.1 to 3.4 in the light. On
glass it stays the system's `.secondary`, which takes its light from what is behind: the composer and what stands in it, the
title of a chat, the capsules over it. The queue and the pill of background work have `.muted` all the same: the messages fade
before they get behind them, and `.secondary` was 2.9:1 there in the light and 3.2:1 in the dark. While Increase Contrast is on, the system's gray is the darker, and `muted` is that.

## 4. Spacing

4, 8, 12, 16, 20 and 24.

| Step | For |
|---|---|
| 4 | an icon and its label; the two lines of a row |
| 8 | controls in a row |
| 12 | inside a card; around a control with an edge (HIG, Accessibility) |
| 16 | between cards |
| 20 | from the sides of the screen (`PageMetrics.margin`): lists, messages, the composer |
| 24 | between groups; around a control without an edge (HIG, Accessibility) |

12 and 24 come from HIG; the others are our choice, shared with the desktop's steps.

**In a sheet.** Words begin 28 from its side, in line with the cross in the bar (`PageMetrics.sheetMargin`); what has a
ground of its own, such as a block of code, begins at 16, in line with the button's edge, and with 12 inside its words are
at 28 too. A list and the page a row of it opens share these lines.

**In a chat.** Between a turn and the message that opens the next 32, from a message to its reply 24: the two belong
together. A bubble has 10 above and below its words and 16 beside them, so one line of it is as high as two of its
corners; code and the cells of a table have 12 at their sides, quick replies 16 above them.
What stands inside prose follows its font size instead (`ChatMetrics`): 0.5 × between paragraphs, 0.4 × between the items
of a list, 1.4 × from a list's edge to its words, and more in a list whose numbers have two digits.

## 5. Corners

`Radius`: `small` 8 for a small picture or a mark, `card` 14 for a card, code and a picture in a chat, `large` 20 for a
bubble and what is as large. A capsule is `Capsule()`, or half of its height. An inner corner is no rounder than its
container's; next to the edge of a sheet or the screen use the system's concentric shape. The ends of
lines and dots, under 4, need no name.

**One inside another.** What stands in a corner turns around the same point as it: its corner is the outer one less the
room between the two, the same at the side and above. What is not in a corner takes a name from `Radius`.

**The composer** (`ComposerMetrics`) has no number of its own; its corners come from its bottom row, 44 for a finger with 2
around it.

| Corner | From |
|---|---|
| 24, the card | half of 48, its height with one line: a capsule then, and the same corner when it grows |
| 24, the queue docked over it | the card's: they are as wide as each other, one above the other |
| 17, the quote, a staged picture or file | 24 less the 7 around them. A round button is 34 and has the same 7, so all of them end on one line and the quote is a capsule |
| 8, a picture or a file in the queue | `Radius.small`: they stand among the words, not in a corner |

**What stands over the composer** keeps its lines. Bars are 8 apart and 8 from it (`ChatDockHeights.spacing`). Their words
begin 16 in (`ComposerMetrics.wordsInset`), where its plus is drawn, and the two buttons of a queued message stand over its
microphone and its round button. A queued message is one line, with what there is to know of it in one gray line above, so
the page does not jump with its length. Of several, the title gives the number and the order of the rows which is next; to
VoiceOver each row says its place.

## 6. What a finger can hit

- At least 44 pt high, however small it is drawn (HIG, Buttons). An icon button is 44 × 44.
- Two of them never overlap. Where words belong close together, the area moves, not the words: a head takes more above
  itself, the line under it more below.
- What is drawn lower keeps its height and reaches out by as much as it lacks (`CGRect.reach`), over its row's edge too: a
  quick reply, a file's chip. Where two of them stand under each other, the room between them makes up the 44.
- A link in prose is as high as its line. Where it meets the area of a row beside it, the link wins.

## 7. Icons

The icons and the formula for one beside text are the desktop's (`design-system.md` §4). A chevron is 10 in a box of 12.
A mark beside words grows with them: in the chat `ChatTypography.scale` says by how much.
A mark in a reply's text, an assistant's picture included, stands in the box of `ChatInlineMark`
(`design-system.md` §8 has the rule).
An icon alone in a button is 20. One that copies stands at the end of the heading over what it copies, 16 and with no word
beside it; it turns into a check.

## 8. Sheets and their buttons

Every sheet is the system's (`.sheet`) with a title in the middle of its bar. What its buttons are does not depend on the
page:

| Where | What | How |
| --- | --- | --- |
| start of the bar | puts the sheet away: the system's cross, no word for it | `sheetClose` |
| end of the bar | the one thing that sends or saves what was written or chosen; a sheet only to read has none | `ConfirmButton` |
| bottom | an answer to a question: the likely one across the sheet, another beside it as high, under it at the accessibility sizes | `WideButton`, `SheetButtonLabel` on glass |
| in a row or a card | something small to do there | `PillButton` |
| beside a heading or a field | an icon | `IconButton` |

- A word stands in place of the cross only where leaving means more than closing: "Later" on a question that goes on
  waiting. A page pushed inside a sheet has the back button there instead.
- One button filled with ink per sheet, in the bar or at the bottom, never both.
- A sheet to read or fill in opens at half height and can be pulled up; one that asks is as high as what it asks. One that
  is mostly a list to search, or the camera, is full from the start.
- The ground is `PageMetrics.sheetGround`, never the glass a half-high sheet has by itself: what is behind it shows through
  and grays its blocks. A `GookoForm` has it, another page takes `sheetGround()`.
- What is written in stands on gray (`sheetField`), alone or in a form: rows without cards or lines would not show where.
- A sheet of pictures to choose from (`AttachSheet`) is pictures from edge to edge, three in a row and 2 apart, without a
  title: they say what it is. Pulling them up makes it the whole library, not a second sheet. The other places something can
  come from are icons at the end of the bar, there before and after a choice; the button that adds it stands over the
  pictures, so nothing moves when it comes. What opens over the sheet and is left with nothing goes back to it, with the
  choice as it was.
- The bar of that sheet is as in Photos: plain ground as it opens, with the pictures starting below it in a soft edge of some
  4 points and no line; what is scrolled behind it goes out of focus and pales towards the top, with the blur a chat has under
  its own bar (`ChatEdgeBlurView`). With Reduce Transparency it stays plain ground.
- What is under way turns in the button that asked for it (`busy`).
- Whatever draws its own button dims while a finger is on it: `.pressable`, or `.pressableFading` if it also fades while it
  cannot be used. Glass that is `.interactive()` answers the finger itself, and a `Menu` does too. In a chat what shows
  dims, not all that a finger can hit: a file's chip, the words and the chevron of a line. A finger that begins to scroll
  lets go of it.
- Glass that is tapped has no outline drawn over it: it grows under a finger and the outline does not, leaving it as a
  second edge inside. Its own edge is enough, in the light and the dark. The glass goes around the button
  (`.buttonStyle(.plain).glassEffect(.regular.interactive(), in:)`), so that a press dims the words and not the glass, as in
  the system's buttons. It stays in the label only where a finger hits more than the glass, as around the pill of
  background work.

**A card that asks** (`DecisionSheetView`). One question with one answer is answered by the tap on it, with nothing to
submit after: a second tap would confirm nothing that the first did not say.

| Asked | Options | Bottom |
| --- | --- | --- |
| to approve or decline | none | Decline on glass, Approve across the sheet; no Skip, as Later is in the bar |
| to choose one | plain rows, without a circle to fill in | Skip, a gray word; Send in its place once own words are written |
| to choose several, or several questions | rows with a square or circle | Skip, and Next or Submit |

- Of several questions, the tap that answers one (an option, Approve, Decline, Skip) moves on to the next, and Previous goes
  back to change it. Several options wait for Next, and the last question for Submit. For 0.5 s after going
  to another question no tap counts: it stands where the finger was, and Submit where Next was.
- Own words go along with the option that is tapped after them; alone they need Send.
- The card comes up by itself, over what is being tapped, so it takes no tap for its first 0.7 s, nor does the next card
  that takes its place. Approve is said once more nowhere: the card is the confirmation, and has what cannot be taken
  back in its question or facts.
- The button that was tapped turns until the computer has the answer, and no other tap counts meanwhile. If it did not go,
  the card stays as it was, says why over its bottom, and the same tap sends it again. Later puts it away meanwhile; it
  comes back if the answer did not go.

Close on the leading side, the system's symbol for it, "Done" only for what completes a task, one prominent action on the
trailing side and a grabber on what can be resized are HIG's (Sheets, Toolbars).

## 9. Not there yet

- Corners with a number of their own, in the chat's list and its video player, in pairing and in a task's details: the
  guard counts them for each file.
- A task marked done by a swipe is gone at once: a pill takes it back for a moment.

