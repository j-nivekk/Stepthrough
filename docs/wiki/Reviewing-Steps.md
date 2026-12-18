Once an analysis finishes, click the run under **tasks** to review its steps.

## Workspace, review mode, and navigating long runs

- **Workspace and review modes:** Clicking a video or a run opens it below the **videos**, **parameters** and
  **tasks** columns, which stay where they are. Scroll down past them to a finished run's steps and the page goes into
  **review** mode: the columns tuck away so the steps have the full page. Switch between **workspace** and **review**
  in the top navigation bar whenever you want them back.
- **Sticky review toolbar:** The filters, selection and layout controls stay at the top of the window as you scroll,
  and decisions, titles and notes show on screen immediately.
- **Resuming where you left off:** A finished run remembers the last step you worked on: **back to step N** in the bar
  over the steps takes you there.
- **Back to the top:** Once you scroll down, an orange **↑ top** tab slides out beside the watermark at the bottom
  right to jump straight back to the top without scrolling or opening the [command bar](Command-Bar-and-Shortcuts.md).

![The top of a run in review: the video's name and when it finished, steps and pathway, find text and export, the legend of labels over the coloured timeline, then all, pending, accepted and rejected, select all, back to step 5 (outlined), coding scheme, grid, list and gallery, and the size slider with fit](images/reviewing-toolbar.png)

*The bar over the steps stays in sight as you scroll; **back to step N** goes to the step you were on.*

## The video preview

Click **preview** next to a recording to open its video. The bar under the video shows every step as a pin,
and the labels as coloured stretches. With the buttons you can jump to the previous or next step, go one
frame back or forward (`,` and `.`), play and pause (space bar), change the speed, background and size, and
**mark** a step by hand (`k`). The × at the top right closes the preview.

While the video plays, the card of the step on screen is outlined, so you can see where you are.

![The video preview of pebble-1-registration.mp4 on a dark background: the video, the bar under it with a pin for each step over the coloured stretches of the labels, and the buttons to jump, play, change the speed, background and size, with mark outlined](images/reviewing-preview.png)

*The video preview: a pin for each step on its bar, and **mark** (`k`) to add a step where the video is.*

## Steps

| to | do this |
| --- | --- |
| accept, reject, or set back to pending | ✓ ✕ ↺ on the card, or `a` `r` `u` for the selected step |
| go to the previous or next step | `←` `→`, or click the step |
| see the clip that led to a step | rest the pointer on its screenshot for a moment |
| play the video from a step | **play from here** on the screenshot, or `p` for the selected step |
| add a title and notes | **annotate** on a card, or type directly in the list or gallery view |
| tag a step, or several | **tags** on a step, or `t` for the selected steps or the one in focus, once the project has a [coding scheme](#coding-steps) |
| show only some steps | **all**, **pending**, **accepted** or **rejected** above the steps |
| hide steps with a certain label | click the label in the legend above the timeline; click again to show them |
| change the layout | **grid**, **list** or **gallery**; the slider sets the size of the images, and **fit** goes back to fitting the view to the window |
| select several steps | tick or drag across their boxes; shift-click a box (or shift/⌘/ctrl-click thumbnails in gallery view) to select a range or toggle items. **select all**, **clear** and **invert** above the steps act on the steps shown, as does the box above the list; `x` (and `shift+x`) does the same for the step in focus |
| accept, reject or reset many steps at once | select them, then **accept**, **reject** or **reset** next to how many are selected. Steps that are so already are left as they are, and the selection stays, so a mistaken choice can be put right at once |
| do any of this from a menu | right-click a step, in any of the three views (or `shift+F10` for the step in focus). On one of several selected steps, the menu is for all of them |
| see the details and detection scores of a step | right-click the step and choose **details...**, or run `/open step details` (or `/open scores`) in the command bar |
| read the text on a screen | **text** on a card or beside the screenshot in the gallery view, once it has been read (see [Text recognition (OCR)](Text-Recognition.md)) |
| show only the steps with certain words on the screen | **find text**, in the middle above the steps. The words found are marked on the screenshots, and each step says how many hits it has. The field stays in sight while you scroll, so you can change the words from anywhere in the steps and go on from there |
| go to an earlier visit of the same screen | **similar to step N** (the same picture) or **same screen as step N** (scrolled, or with something changed) |
| go to the screen someone went back to | **then back to step N**, on a step you said so of |
| say that someone went back to an earlier screen where no step shows it | right-click the step they went back after, **return to** (see [Pathways](Pathways.md)) |
| say which screen a step shows in the pathway | **stacking** under **annotate** on a card, on the active step in the list, or in the gallery inspector |

![The gallery view: one step large in the middle with its decision buttons, its title, notes, stacking and phase on the right, and all steps as thumbnails in a strip below](images/reviewing-gallery.png)

*The **gallery** view: one step at a time, with its details beside it and the other steps below.*

![Animation: the pointer rests on the screenshot of candidate 3, and the screenshot plays the moment before it, a name being typed into the Create account form; the pointer moves on and the still screenshot comes back](images/reviewing-hover-clip.webp)

*Resting the pointer on a screenshot plays the clip that led to it.*

![Animation: the pointer ticks the boxes of candidates 4, 5 and 6; the bar above the steps counts how many are selected and offers accept, reject, reset and tags...; a click on accept turns the three cards green, as steps 2, 3 and 4](images/reviewing-select-accept.webp)

*Ticking a few steps and accepting them at once.*

The menu of one step decides on it, plays it, opens its screenshot, its details and detection scores (**details...**) or its notes, and says where it goes in the pathway:
**stacking**, **a pop-up**, **phase**, **return to**. **tags...** opens its tags. The menu of several selected steps (it says how many) has the same for all of them
at once. **accept 3 of 5** changes the three that are not accepted yet. **stacking** makes them **all the same** screen as
the first of them, **each a new screen**, or **automatic** again. **phase** takes in every step from the first accepted one
to the last, also those in between that are not selected, and **return to** is about the last accepted one. A right click
on a step outside the selection is about that step only, and the selection stays. In a text field, and on text you selected, the browser's own menu opens, to copy and paste.

![The menu of step 5 (screen 4, candidate 12), opened with a right click on its card: accept, ticked, reject, reset, play from here, edit notes, tags..., open screenshot, details..., stacking, a pop-up, phase, return to, show in pathway and select, with their keys](images/reviewing-step-menu.png)

*The menu of a step, from a right click on it in any of the three views.*

An accepted step has the number it has in the pathway and the export, **step 5**; a screenshot you have not accepted
is a **candidate**, numbered in the order it was found. So rejecting a candidate leaves no gap: the steps after it
count on. The opening screen is **start**.

At rest, a card shows the screenshot, the step's name, its type, any notes and its tags; the decision buttons and card
colour mark whether it is accepted, rejected or pending. Pointing at or selecting a step reveals its **screen N** link
to the pathway (and, in the list, its **stacking** and **phase** controls on the active step; a stacking set by hand
always stays visible). The step's status, candidate number, pathway screen and detection scores are together in
**details...**, and written out in full in the gallery inspector.

![The details of step 5 over its card: status accepted, candidate 12 and screen 4, then its detection scores, such as change, visual, text and motion, its type, its scrolling, the time before it and on screen, the regions that changed and its similarity](images/reviewing-step-details.png)

*The **details...** of a step: where it stands in the run and the pathway, and the scores that made it a step.*

## Coding steps

Notes are free text. To describe every step on the same points, such as the type of post, the relation to whoever posted
it, or a gesture that keeps coming back, give the project a **coding scheme**. It has **dimensions** (the points), and
each dimension has **tags** (what a step can be on that point). In the export, every dimension is a column of its own.

![Accepted step cards with tags such as form, choice, consent and default on below their notes; the coding scheme link above the steps and one card's tags are outlined](images/reviewing-tags.png)

*Steps tagged with a coding scheme of two dimensions, screen type and design pattern; **coding scheme** above the steps opens it.*

Click **coding scheme** above the steps to make or change it:

- **Dimensions** have a name, an optional **shorthand** (up to 24 characters), a description if you like, and the choice between **several tags per step** and **one tag
  per step**. With one tag per step, choosing another tag replaces the first. A dimension with a shorthand shows it before its tags in one chip on steps (for example `finished yes`, or `gesture tap, swipe`), which helps when the full name is a question or when two dimensions share tag names such as `yes` and `no`. A dimension without a shorthand shows only its tags, one chip each.
  Click **shorthand** or **describe** beside the name to write one; a dimension you have just added opens on its description, which you can leave empty.
- **Tags** belong to one dimension. Type a name and press `Enter`, and the field is ready for the next. With **describe**
  you write down what a tag means and when to use it; it shows when the pointer rests on the tag, and `coding_scheme.csv` and `steps.json` have it.
- **Order:** drag a dimension or a tag by the dots at its left. It is also the order of the columns, and of the tags within a
  cell. A tag stays in its own dimension. Without a mouse, press `Tab` until the dots have the focus, then `↑` or `↓`.
- **Renaming:** double-click a dimension or a tag, or click **rename** beside it. It stays on the steps that have it. Deleting one takes it off them, in every run of the
  project, and asks first when any step has it.

![The coding scheme window: on the left the project's schemes, Coding scheme (used by this run) and Dark patterns, each with its stripe and how many dimensions and runs it has; on the right the dimensions screen type and design pattern, each with rename, shorthand, describe and the choice of several or one tag per step, and their tags with how many steps have them, the dots to drag them by and a field to add one](images/reviewing-scheme-window.png)

*The coding scheme window, with the project's schemes and their stripes on the left.*

The scheme belongs to the project, and every run in it uses it. Without one, the steps look as they did before. A
project can also have [several coding schemes](#several-coding-schemes), each run using one of them.

A project file with a coding scheme only opens in Stepthrough 1.5.7 and later. So the first time you open the coding scheme
of a project that has none yet, Stepthrough says so and offers to export the project first, as it is without one. It asks
once for each project, until you close the browser tab.

To tag a step, click **tags** on it, or press `t` for the step in focus. Type a few letters to find a tag, and press `Enter`
to give it or take it away; the list stays open for the next. A tag that does not exist yet can be added from there
too, to the dimension you choose. To tag many steps at once, select them and press `t` or click **tags...** beside
**reset**. A tag that only some of them have is marked as such: one click gives it to all of them, another takes it off all.

![Animation: on the card of step 5, which has the tag consent, the pointer clicks the + after it; in the list that opens it types def, so that only default on is left under design pattern, and presses Enter; default on joins consent on the card](images/reviewing-tag-a-step.webp)

*Tagging a step: **tags** on its card (**+** once it has one), a few letters to find the tag, then `Enter`.*

Tagging leaves the decision on a step as it is, and you can tag steps that are not accepted. The export has the accepted
steps unless you choose **all steps**. Once the project has at least one dimension, you can download the codebook as a CSV
at any time with **download codebook** in the coding scheme window, from a run's **export** submenu (the codebook of that
run's scheme), or with `/export codebook`.

### Several coding schemes

A project can have more than one coding scheme: to code the same videos for a second question, say, or to try a new
version of a scheme beside the one in use. Each run uses one of the project's schemes, so two runs of the same video can
be coded in different ways. A run's export has the tags of its own scheme only.

- **A new scheme:** in the coding scheme window, click **new scheme…** and start it **empty**, as **a copy of** the
  scheme shown (its dimensions and tags, not the tags on steps), or **from a codebook…**, which names it after the CSV
  file. From then on the window lists the project's schemes on the left, each with its number of dimensions and runs.
- **Which scheme a run uses:** a new run takes the first scheme in the list, and **parameters** says which one that is.
  Drag a scheme by the dots at its left to put another one first. A copy of a run keeps its scheme, and a new run that
  takes over the review of an earlier one before it has tags takes that run's scheme too.
- **Switching a run:** with more than one scheme, the name of the run's scheme stands above the steps, in place of
  **coding scheme**. Click it, choose another scheme and click **switch**. The tags the run has in the old scheme stay
  with it, out of sight: they are not in its export, and they come back when you switch back. **bring over tags with
  the same names** also gives the steps the tags of the new scheme whose dimension and tag have the same names as theirs,
  ignoring letter case; it starts ticked when every tag the run has finds one.
- **Tags out of sight:** a small dot beside the scheme's name says that steps of the run keep tags in another scheme.
  The menu says which, and **delete the tags kept in '…'…** deletes them.
- **Renaming and deleting:** double-click a scheme's name at the top of the window to rename it. **delete** beside it
  deletes the scheme with its dimensions and tags, once no run uses it: switch those runs to another scheme first.
- **Stripes:** each scheme has a stripe of colour, with a band for each dimension and a bar for each tag. A dimension's
  colour comes from its name, so a dimension has the same colour in every scheme of the project that has it.

![Animation: the pointer clicks Coding scheme above the steps, and the menu lists Coding scheme, in use, and Dark patterns; pointing at Dark patterns turns the stripe in the slot to it; a click on it asks the question, the pointer ticks bring over tags with the same names and clicks switch; the slot now shows Dark patterns with a small dot, and of the tags on the steps only those of design pattern, such as button waits, come back](images/reviewing-switch-scheme.webp)

*Switching a run to another scheme, with the tags whose names match brought over; the others stay with the old scheme.*

Carrying the review over from one run to another brings tags only within the scheme of the new run. To put runs coded
with different schemes in one table, stack their `step_tags.csv` files (see [Exports and project
files](Exports-and-Project-Files.md)).

A project file with several coding schemes only opens in Stepthrough 1.5.12 and later. So before a project gets its
second scheme, Stepthrough says so and offers to export the project first, as it is with one. It asks once for each
project, until you close the browser tab.

### Importing a codebook

To reuse a coding scheme from another project or edit one in a spreadsheet, click **import codebook** in the coding scheme
window (or run `/import codebook`) and choose or drop a CSV file. It goes into the scheme the window shows; to make a new
scheme from it, use **new scheme…** and **from a codebook…** instead. Stepthrough checks the file first and shows what would
happen; nothing changes until you confirm **import**.

- **Matched by name:** dimensions and tags are matched by name ignoring letter case. New dimensions and tags are added after
  the existing ones, and any empty shorthand or description is filled in from the file.
- **Differences are your choice:** when both the project and the file have a name with different letter case, a shorthand, a
  description or a `tags_per_step` setting and they differ, each one is shown for you to choose, with the project's version
  selected by default. Switching a dimension from `several` to `one` is blocked while any step already carries several of its tags.
- **Nothing is removed:** dimensions and tags not in the file stay in the project, and no tag is ever taken off a step.
- **Rename in the editor, not in the file:** because matching is by name, renaming a dimension or tag in the CSV looks like a
  new item alongside the old one. Rename it in the coding scheme window instead so the steps that carry it keep it.

![The check before importing codebook-example.csv: what will be added (a new dimension, pressure, with two tags, and a new tag, settings, in screen type), what will be filled in (descriptions and a shorthand), and one difference to choose, keep design pattern or use the file's Design pattern; cancel and import at the bottom](images/reviewing-codebook-check.png)

*The check before **import**: nothing changes until you press it.*

To start a codebook from scratch, click **download a template** in the import view (or run `/export template`) for a ready-to-edit
CSV with example dimensions and tags:

| column | needed | what goes in |
| --- | --- | --- |
| `dimension` | yes | name of the dimension; an empty cell belongs to the dimension of the row above |
| `short_name` | no | optional shorthand shown before the dimension's tags on steps (up to 24 characters) |
| `dimension_description` | no | optional description of the dimension (only needed on one row of the dimension) |
| `tags_per_step` | no | `several` or `one` (left empty, a new dimension allows `several`) |
| `tag` | yes | name of a tag in that dimension; leave empty for a dimension with no tags yet |
| `tag_description` | no | optional description of the tag |

The columns `column`, `steps` and `exported_steps` of a downloaded codebook are not used, so it can be imported as it is. The file
may have commas, semicolons or tabs between its cells.

Spreadsheets change some names by themselves: a tag such as `1-2` can become a date, and one that starts with `-` or `=` an error
such as `#NAME?`. Look the names over before you save, and in the check before you import. In Excel, save as **CSV UTF-8**, which
keeps accents as they are. If Excel shows a whole row in one cell, open the file with **Data** and then **From Text/CSV** instead.

A coding scheme often changes while you work. Try it on part of the material first, write down in the descriptions what
you decide, and go over the earlier steps again when a tag comes to mean something else.

## Comparing runs

Changed a setting and ran the analysis again? When a recording has two or more finished runs, **compare** next
to it in the tasks list shows two of them side by side: the settings that differ, a timeline with each run's
steps, and the screenshots of the steps only one of the runs found (or found at another moment). It starts with
the newest run and the earlier one with the most accepted steps; pick other runs with the two lists at the top.

![Comparing two runs of pebble-1-registration.mp4: run #1 and run #2 chosen at the top, the one setting that differs (minimum time on screen, 450 ms to 900 ms), a timeline with the steps of each run, and the screenshots of the steps only run #1 found; at the bottom, review run #2 with the review of run #1](images/reviewing-compare.png)

*Two runs side by side: the setting that differs, and the screens only one of them found.*

To go on with the newer run without reviewing it from scratch, press **review run #2 with the review of
run #1** (with your run numbers) at the bottom of the window. Your decisions, titles, notes, tags and screen and row
choices go to the steps both runs found, and steps you added by hand are added again at the same moment. The phases
come along too, when the newer run has none yet. Only what is still
empty in the newer run is filled in, so nothing you already did there is lost; the review of steps only the
earlier run found stays with that run. **review run #2 as it is** and **back to run #1** leave both runs as they
are.

## Tasks

Every run is listed under **tasks** with its number of steps; one that is analysed or waits its turn says how far it
is and, once the server has analysed a few recordings, when it should be ready (**34%, ready in about 20 s**). That
is an estimate from how long the server's earlier analyses took for recordings of that length and size: it can be off
by half or more, more often too soon than too late. Four small lights beside the run show which kind of work it is
doing (see [the tutorial](First-Walkthrough-Tutorial.md#step-3-choose-settings-and-run)). Runs of the same recording
are grouped; click the arrow next to a recording's name to fold its runs away or show them again. While a video is
selected, the runs of the other videos are folded away until you open them or select another video. Resting the
pointer on a finished run preloads it; click a run's name to open it below. **compare** sets two runs of a recording
side by side (see [Comparing runs](#comparing-runs)), and **select** lets you delete or export several runs at once.

**⋯** next to a run, or a right click on it, has **details**, **rename**, **duplicate**, **export** and **delete**. **details**
shows under the run the settings it used and who changed it last and when. **duplicate** copies a
finished run, with its steps, your decisions, titles and notes, tags, screen choices and phases, as a new run of the
same recording named after it ("first try copy"). Try another way of correcting it there, and keep the original
as it was; the copy keeps when the analysis ran, but not the export.

![The tasks column: the runs of pebble-1-registration.mp4 with compare beside them, run #2 with 0/12 reviewed and its ⋯ menu open (details, rename, duplicate, export and delete), run #1, and the folded runs of the other video](images/reviewing-task-menu.png)

*The **⋯** menu of a run under **tasks**.*

Each run of a recording gets a number, run #1, run #2 and so on, which it keeps: deleting a run does not
renumber the others, and a new run never takes the number of a deleted one. **rename** gives a run a name, such
as "second try, phone settings". The number stays under the name, and it is the
number that the comparison and the export use (`number` and `name` under `run` in `steps.json`). To take the
name away, rename the run back to its number, such as `run #2`. The project list says, for each project, who
changed something in it last and when; viewing, exporting and saving settings for yourself do not count as
changes.

A run you opened shows its video and when it finished at the top. **logs**, in a run's **details** under **tasks**,
lists what the analysis did, step by step, which helps when a run failed or took longer than expected.

See also: [Command bar and shortcuts](Command-Bar-and-Shortcuts.md), [Text recognition (OCR)](Text-Recognition.md),
and [Pathways](Pathways.md).
