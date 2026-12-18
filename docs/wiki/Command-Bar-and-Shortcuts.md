Stepthrough can be driven from the keyboard using the `/` command bar and single-key shortcuts.

## Using the command bar

Press **`/`** or **`:`** outside a text field (and outside an open menu or dialog) to open the command bar at the bottom of the window. You can also press **`⌘K`** on a Mac (**`Ctrl+K`** elsewhere) from anywhere to open or close it, or choose **command bar** from the Stepthrough menu.

Every command has the same shape: **`/verb object which one`**.

- `/open run 2`
- `/export steps accepted`
- `/set zoom 80`
- `/accept 3-7`

Parts that are clear from context can be left out:

- **The object** can be left out when a verb has one usual object (`/accept 3-7` acts on steps; `/next` goes to the next step), or when the argument identifies it on its own (`/open parameters`, `/export accepted`, `/export svg`, `/hide scroll`). Singular and plural object names are treated as the same word, except where a verb has both (`/open step` and `/open steps`).
- **The target or value** (shown in square brackets `[‹…›]` below) can be left out to act on the open, selected or active item, to toggle an `on`/`off` setting, or to use the default.
- **A step or screen reference** can be typed on its own to jump straight to it (`/30`, `/13a`, `/s5`, `/c14`).

Working in the bar:

- **Enter** runs the command and closes the bar. If you have only typed the start of a verb (such as `/exp`), Enter completes it first so a command cannot run by accident.
- **`⌘Enter`** on a Mac (**`Ctrl+Enter`** elsewhere) runs the command and keeps the bar open. The bar shows what it did and selects the line so you can type the next command straight away.
- **Tab** completes the highlighted suggestion or the grey inline completion. When a command is waiting for an argument and nothing is typed after it, Tab inserts the current value.
- **`↑`** and **`↓`** move through the suggestions.
- **History:** press **`↑`** in an empty bar (`/`) to step back through earlier commands (up to 50). Free-text commands such as annotations, titles and text searches are not stored in history.
- **Closing:** press **`Esc`**, click outside the bar, delete the leading `/`, or press **`⌘K`** / **`Ctrl+K`**.

## Finding things

- **Letters in order are enough.** Typing letters in order matches command names, objects and choices, favouring starts of words and runs of letters. You can also type words a command is known by (for example `/ocr` finds `/read text`, `/set read text` and `/find`, and `/dark` finds `/set theme`).
- **Projects, videos and runs after `/open`.** After `/open `, you do not need to type `project`, `video` or `run` first. Typing part of a project name, video filename, run name or section name lists the matching items straight away so you can pick one directly.
- **Commands from elsewhere.** Once you type three letters (or two letters after a verb), commands that belong to another part of Stepthrough still appear dimmed at the bottom of the list, with where they work (for example `in the pathway` or `while a video is open`).

![Animation: / opens the command bar at the bottom of the review, listing what open can open; typing on to /open eve leaves the video pebble-2-everyday-use.mp4 and its preview, with the matching letters marked](images/command-bar-open.webp)

*After `/open`, a few letters of a video's name are enough.*

![The command bar with /pla typed: play step and export template first, then, dimmed, play and set video size, which say they work while a video is open](images/command-bar-elsewhere.png)

*Commands from another part of Stepthrough come last, dimmed, with where they work.*

## Settings

Type `/set ` to list every parameter and view setting usable where you are, along with its current value.

- **Change in place:** with a setting highlighted (or after typing `/set ‹setting›`), press **`←`** and **`→`** with the cursor at the end of the line to step numbers up and down or cycle through choices. You can also click the `‹` and `›` buttons on the highlighted row.
- **Confirming an arrow change:** because **`←`** and **`→`** apply each change immediately, pressing **Enter** afterwards only confirms the new value and closes the bar (or **`⌘Enter`** / **`Ctrl+Enter`** confirms it and keeps the bar open) without running the command again.
- **Checking a value:** typing a setting that requires a value on its own (such as `/set zoom` or `/set minimum time`) shows its current value in grey, and pressing **Enter** reports that value. Settings whose value is optional (such as `/set times` or `/set theme`) toggle when you press **Enter** with nothing after them.
- **Live previews:** while you move through choices for a harmless view setting (or type a valid value for one), the page updates live to show it. Pressing **`Esc`** puts the page back as it was. Analysis parameters saved on the server are never previewed in advance.

![Animation: /set lists the settings with their values; on theme, the arrow keys step through light, dark and system, and the whole page turns dark and then light again as they go](images/command-bar-theme.webp)

*`/set theme` and the arrow keys: the page shows each choice as you reach it.*

## Questions

When a command needs confirmation, the question appears inside the command bar rather than in a separate dialog over the page.

- Press **Enter** or **`y`** to confirm ordinary questions (such as overwriting decided steps in bulk).
- Deleting a project, video or run, and reading text, need **`y`**. Pressing **Enter** does not confirm them; it nudges the `y` key instead (or you can Tab to the confirm button and press Enter or Space).
- Press **`Esc`** or **`n`** to cancel and return to the bar.

![The command bar under /reset all, asking reset 15 decided steps (8 accepted, 7 rejected) to undecided?, with thumbnails of the steps, confirm (Enter) and cancel (Esc)](images/command-bar-question.png)

*A question in the bar, with the steps it is about.*

## Steps and screens

Step commands work in both the steps view and the pathway view, using whatever identifier you see on screen.

- **References:**
  - Plain step numbers: a single number (`12`), a range (`3-7`), or a comma- or space-separated list (`3, 5, 9`).
  - Opening screen: `start` or `0` (for example `start-2`).
  - Detour steps (in the pathway when optional detours are left out of the main numbering): lettered labels such as `13a`, `13a-d`, or `13-13c`.
  - Pathway screens: `s5`, `s5-7`, `screen 5`, or `screens 5-7` (targets every step on those screens).
  - Original candidate numbers (which never shift as you accept or reject): `c14`, `c3-5`, `candidate 5`, or `candidates 3-7`.
  - Mixed lists combine any of the above, for example `/accept s3, 12, c19`.
  - Typing a single reference on its own (`/30`, `/13a`, `/s5`, `/c14`) jumps straight to that step or screen.
- **Bulk scopes** (on `/accept`, `/reject` and `/reset`):
  - `all`: every step in the run.
  - `shown` (or `visible`): in the steps view, only the steps matching the current filter and text search; in the pathway view, all accepted steps.
  - `pending`, `accepted`, `rejected`: steps with that status. Non-overwriting actions (such as `/accept pending`) run without asking; actions that overwrite decided steps ask in the bar first.
  - `selected`: the currently selected steps (or the selected boxes or steps in the pathway).
  - Leaving the target out acts on the selected items, or on the active step if nothing is selected.
- **Live target previews:** as you type a step, screen or scope target, the bar displays what will be touched and thumbnails of the matching screens.

![Animation: typing /accept 3 shows step 3, Goal picker, with its screenshot; typing on to /accept 3-7 shows the five steps as thumbnails, numbered 3 to 7, and says they are candidates 9 and 11 to 14 and already accepted](images/command-bar-targets.webp)

*The bar shows which steps a command is about before you run it.*

## All commands

Type `/help` at any time to list every command usable where you are, or `/help keys` for the keyboard shortcuts.

Several verbs also accept shorter or alternative verb words: `/go`, `/goto` or `/o` for `/open`; `/prev` or `/back` for `/previous`; `/search` for `/find`; `/annotate` for `/note`; `/analyze` for `/analyse`; `/cancel` or `/abort` for `/stop`; `/add` or `/create` for `/new`; `/write` for `/export`; `/copyrun` for `/duplicate`; and `/rm`, `/del` or `/remove` for `/delete`.

### Review

| command | short forms | takes | what it does | where it works |
| --- | --- | --- | --- | --- |
| `/accept` | `/a` | `[‹steps, all, shown, pending…›]` | accept step references, `all`, `shown` (`visible`), `pending`, `rejected`, `selected`, or omit for selected or active | steps or pathway |
| `/reject` | `/r` | `[‹steps, all, shown, pending…›]` | reject step references, `all`, `shown` (`visible`), `pending`, `accepted`, `selected`, or omit for selected or active | steps or pathway |
| `/reset` | `/u` | `[‹steps, all, shown, accepted…›]` | reset steps back to undecided: step references, `all`, `shown` (`visible`), `accepted`, `rejected`, `selected`, or omit for selected or active | steps or pathway |
| `/reset parameters` | - | `[‹project, universal or factory›]` | reset analysis parameters to `project` (default), `universal`, or `factory` defaults | analysis page |
| `/select` | `/x` | `[‹steps, all, none, invert, pending…›]` | select steps: step references, `all` (`shown`/`visible`), `none`, `invert`, `pending`, `accepted`, `rejected`, or omit to toggle the active step | steps |
| `/select runs` | - | `‹run numbers, all or none›` | select runs in the tasks list: run numbers (such as `2`, `1-3`, `1 4`), `all`, `completed`, or `none` (also `/select tasks`) | analysis page (once there is a run) |
| `/find` | - | `[‹text›]` | show only steps with this text on the screen, or omit to clear the search | steps (once text is read) |
| `/filter steps` | - | `‹filter›` | filter which steps show: `all`, `pending`, `accepted`, or `rejected` (also `/filter all`, etc.) | steps |
| `/filter runs` | - | `‹filter›` | filter which runs show in the tasks list: `all`, `active`, `completed`, or `failed` (also `/filter tasks`, `/filter active`, etc.) | analysis page |
| `/note` | - | `‹text›` | set the annotation note on the active step (or selected box or step in the pathway) | steps or pathway |
| `/tag` | - | `[‹tag›]` | give a tag to the selected steps, or to the active one (prefix with the dimension's shorthand or full name, as `finished: yes`); omit the tag to open the tag list | steps |
| `/untag` | - | `‹tag›` | take a tag off the selected steps, or off the active one (accepts the dimension's shorthand or full name as a prefix) | steps |
| `/popup` | - | `[‹on or off›]` | mark or unmark the active or selected steps as a pop-up (omit to toggle) | steps or pathway |
| `/stack` | - | `‹step, screen or auto›` | stack the active step with an earlier step or screen, `auto` for automatic stacking, or `together` for two or more selected boxes in the pathway | steps or pathway |
| `/unstack` | - | `[‹all or visits›]` | give the active step a screen of its own; in the pathway also `all` (every step in the box) or `visits` (split by visit) | steps or pathway |
| `/show in steps` | - | - | switch to the steps view at the selected box or step | pathway (with accepted steps) |
| `/show in pathway` | - | - | switch to the pathway view at the active accepted step | steps (with an accepted step active) |
| `/show label` | - | `‹label›` | show steps with a hidden label: `opening`, `scroll`, `dwell`, `navigation`, `modal`, `modal closed`, `feed swap`, `update`, or `all` (also `/show scroll`, etc.) | steps (when the run has labels) |
| `/hide label` | - | `‹label›` | hide steps with a label: `opening`, `scroll`, `dwell`, `navigation`, `modal`, `modal closed`, `feed swap`, or `update` (also `/hide scroll`, etc.) | steps (when the run has labels) |
| `/edit steps` | - | - | open the stacked steps of the selected box for editing | pathway (with accepted steps) |
| `/edit phase` | - | `[‹phase›]` | edit a phase in the pathway (omit for the phase of the selected box) | pathway (with accepted steps) |
| `/return` | - | `‹screen, or none›` | set which earlier screen the walkthrough returns to after the selected box, or `none` to clear it | pathway (with accepted steps) |
| `/carry over` | - | - | bring the review of the left run over to the right run | while comparing two runs with review to carry over |

### Go to

| command | short forms | takes | what it does | where it works |
| --- | --- | --- | --- | --- |
| `/open step` | `/‹number›`, `/s‹n›`, `/c‹n›` | `‹number, s#, c#, first, last…›` | jump to a step, detour, screen or candidate, or `next`, `previous`, `first`, `last`, `start`, or `pending` (steps only); also `/open 12`, `/open next`, etc. | steps or pathway |
| `/open steps` | - | - | switch from the pathway to the steps view | pathway |
| `/open pathway` | - | - | switch from the steps view to the pathway | steps |
| `/open phases` | - | - | open the list of phases | pathway (with accepted steps) |
| `/open step details` | - | - | show the details and detection scores of the active step (also `/open scores`) | steps |
| `/open run` | - | `‹number or name›` | open a run of the selected video by number or name, or `next` / `previous` | analysis page (with runs) |
| `/open task details` | - | `[‹run›]` | show or hide the details of a run in the tasks list (also `/open details`; omit for the open run) | analysis page (with runs) |
| `/open video` | - | `‹name›` | select a video in the project | analysis page |
| `/open preview` | - | `[‹video name›]` | open the video preview (omit for the selected video) | analysis page |
| `/open section` | - | `‹section›` | jump to `videos`, `parameters`, or `tasks` (and when shown: `preview`, `comparison`, `run`, `timeline`, `steps`, `pathway`); also `/open videos`, etc. | analysis page |
| `/open review` | - | - | switch to review mode (fold videos, parameters and tasks away) | with a finished run open |
| `/open workspace` | - | - | switch to workspace mode (show videos, parameters and tasks) | with a finished run open |
| `/open ignore areas` | - | - | open the ignore-area drawing tool on the parameters panel (also `/open areas`) | analysis page |
| `/open coding scheme` | - | - | make or change the dimensions and tags of the coding scheme in use, the open run's (also `/open scheme`) | in an open project |
| `/open project` | - | `‹name›` | open a project by name | everywhere (with projects) |
| `/open projects` | - | - | open the list of projects | everywhere |
| `/open import` | - | - | open the import page for this project | in an open project |
| `/open analysis` | - | - | open the analysis page for this project | in an open project (with videos) |
| `/open settings` | - | - | open the app settings panel | everywhere |
| `/open about` | - | - | open the about panel | everywhere |
| `/open account` | - | - | open your account panel | everywhere (when signed in) |
| `/open admin panel` | - | - | open accounts and server settings (also `/open users`, `/open admin`) | everywhere (admins) |
| `/open guide` | - | `‹guide›` | open a guide: `how it works`, `pathways`, or `what's new` | everywhere |
| `/open top` | `/gg` | - | scroll to the top of the page | everywhere |
| `/open bottom` | `/G` | - | scroll to the bottom of the page (also `/open end`) | everywhere |
| `/next` | `/n` | - | go to the next shown step, or the next screen in the pathway | steps or pathway |
| `/next pending` | - | - | go to the next undecided step shown (also `/next undecided`) | steps |
| `/next run` | - | - | open the next run in the tasks list | analysis page (with runs) |
| `/next video` | - | - | select the next video in the project | analysis page |
| `/previous` | `/N` | - | go to the previous shown step, or the previous screen in the pathway | steps or pathway |
| `/previous run` | - | - | open the previous run in the tasks list | analysis page (with runs) |
| `/previous video` | - | - | select the previous video in the project | analysis page |
| `/close preview` | `/q` | - | close the video preview | while a video preview is open |
| `/close comparison` | - | - | close the run comparison | while comparing runs |

### The video

| command | short forms | takes | what it does | where it works |
| --- | --- | --- | --- | --- |
| `/play` | - | - | play the video preview | while a video preview is open |
| `/play step` | `/p` | `[‹step›]` | play the video from the active step (or selected box/step in the pathway), or from the given step | steps or pathway |
| `/pause` | - | - | pause the video preview | while a video preview is open |
| `/seek` | - | `‹time, as 1:23 or 83.5›` | jump to a moment in the video (`1:23`, `1:02:03`, or seconds such as `83.5`) | while a video preview is open |
| `/seek frame` | - | `[‹+n or -n›]` | step frames forward or back (omit for `+1`) | while a video preview is open |

### Make, change and take out

| command | short forms | takes | what it does | where it works |
| --- | --- | --- | --- | --- |
| `/analyse` | - | - | start a new analysis run on the selected video | analysis page (video selected) |
| `/stop run` | - | `[‹run›]` | stop a running analysis (omit when one run is active or open) | analysis page (while a run is going) |
| `/stop reading` | - | - | stop reading the screen text of this run (also `/stop text`, `/stop ocr`) | steps (while text is being read) |
| `/read text` | - | - | start reading the screen text of this run (asks first) | steps |
| `/compare runs` | - | - | compare two finished runs of the selected video side by side | analysis page (2+ finished runs) |
| `/new project` | - | `[‹name›]` | create a new project with the given name, or open the new-project dialog | everywhere |
| `/new dimension` | - | `‹name›` | add a dimension to the coding scheme in use | in an open project |
| `/new tag` | - | `‹dimension›: ‹name›` | add a tag to a dimension of the coding scheme in use (prefix with the dimension's full name or shorthand) | in an open project |
| `/new phase` | - | `[‹name›]` | create a phase from the selected boxes or steps, or open the phases panel | pathway (with accepted steps) |
| `/new step` | - | - | add a manual step at the current moment of the video | while a video preview is open |
| `/import videos` | - | - | choose video files to add to this project | in an open project |
| `/import codebook` | - | - | open the CSV codebook import view for the coding scheme in use (also `/import coding scheme`) | in an open project |
| `/import project` | - | - | choose a `.stepthrough.zip` project file to import | everywhere |
| `/export steps` | `/w` | `‹accepted, all or choose›` | download the steps of the open run as a ZIP (`accepted` or `all`), or open the export menu (`choose`); also `/export accepted`, `/export all`, `/export choose` | analysis page (finished run) |
| `/export codebook` | - | - | download the coding scheme in use as a CSV (also `/export coding scheme`) | in an open project with dimensions |
| `/export template` | - | - | download a starter CSV codebook template (also `/export codebook template`) | everywhere |
| `/export pathway` | - | `‹png, svg or csv›` | download the pathway figure (`png` or `svg`, in the pathway) or pathway tables (`csv`, in steps or pathway); also `/export figure`, `/export png`, `/export svg`, `/export csv` | finished run (`png` and `svg` in the pathway) |
| `/export runs` | - | `‹selected, video or completed›` | download ZIP exports for `selected` runs, this `video`, or all `completed` runs (also `/export tasks`) | analysis page (with finished runs) |
| `/export project` | - | `[‹project name›]` | download a `.stepthrough.zip` file with the project's videos and runs (omit for the open project) | everywhere (with projects) |
| `/rename step` | - | `‹title›` | set the title of the active step (or selected box/step in the pathway; also `/rename screen`) | steps or pathway |
| `/rename phase` | - | `‹phase› to ‹name›` | rename a phase in the pathway (or just `‹name›` when a box inside that phase is selected) | pathway (with accepted steps) |
| `/rename run` | - | `‹name›` or `‹run› to ‹name›` | rename the open run, or another run of this video | analysis page (with runs) |
| `/rename video` | - | `‹name›` or `‹video› to ‹name›` | rename the selected video, or another video in the project | analysis page |
| `/rename project` | - | `‹name›` or `‹project› to ‹name›` | rename the open project, or another project | everywhere (with projects) |
| `/share project` | - | `[‹project name›]` | share a project, or see who is in it (omit for the open project); see [Sharing a project](Sharing-a-Project.md) | everywhere (on a server with logins, with a project to share) |
| `/join` | - | `[‹pairing code›]` | join a shared project with its pairing code or link (omit to type it on a page of its own) | everywhere (on a server with logins) |
| `/duplicate run` | - | `[‹run›]` | duplicate a finished run along with its review (omit for the open run) | analysis page (finished run) |
| `/delete phase` | - | `[‹phase›]` | remove a phase from the pathway (omit for the phase of the selected box) | pathway (with accepted steps) |
| `/delete run` | - | `[‹run, selected or all›]` | delete the open run, a named run, the `selected` runs, or `all` runs of this video (also `/delete task`; asks first) | analysis page (with runs) |
| `/delete video` | - | `[‹video name›]` | delete a video and its runs (also `/delete recording`; omit for the selected video; asks first) | analysis page |
| `/delete project` | - | `[‹project name›]` | delete a project with its videos and runs (omit for the open project; asks first) | everywhere (with projects of your own) |
| `/undo` | - | - | undo the last change in the pathway | pathway |

### Settings and help

| command | short forms | takes | what it does | where it works |
| --- | --- | --- | --- | --- |
| `/set view` | - | `‹layout›` | set step layout: `grid`, `list`, or `gallery` | steps |
| `/set step size` | - | `‹pixels or fit›` | set step image size (`120` to `420 px`, or `fit`; also `/set size`) | steps |
| `/set zoom` | - | `‹percent or fit›` | set pathway figure zoom (`25` to `150 %`, or `fit`) | pathway (with accepted steps) |
| `/set boxes` | - | `‹screens or steps›` | set what a pathway box stands for: `screens` or `steps` | pathway (with accepted steps) |
| `/set notes` | - | `‹under, key or off›` | set where pathway notes appear: `under`, `key`, or `off` | pathway (with accepted steps) |
| `/set tags` | - | `‹shorthand, only or off›` | set how tags appear under the screens of the pathway: after the `shorthand` of their dimension, the tag `only`, or `off` | pathway (when its steps have tags) |
| `/set detours` | - | `‹counted or out›` | set optional detours in the pathway: `counted` or `out` | pathway (when detours exist) |
| `/set times` | - | `[‹on or off›]` | show or hide visit timestamps next to step numbers (omit to toggle) | pathway (with accepted steps) |
| `/set legend` | - | `[‹on or off›]` | show or hide the title above the chart and legend below it (omit to toggle) | pathway (with accepted steps) |
| `/set row` | - | `‹automatic, beside or below›` | place the selected box on its `automatic` row, `beside` its previous screen, or `below` it | pathway (one box selected) |
| `/set speed` | - | `‹speed›` | set video playback speed: `0.5`, `1`, `1.5`, or `2` | while a video preview is open |
| `/set video size` | - | `‹size›` | set video preview size: `small`, `medium`, or `large` (also `/set player`) | while a video preview is open |
| `/set recording type` | - | `‹type›` | set recording type: `phone` or `computer` (also `/set type`) | analysis page |
| `/set minimum time` | - | `‹milliseconds›` | set how long a screen must stay still (`100` to `10,000 ms`; also `/set min`) | analysis page |
| `/set smallest change` | - | `‹percent›` | set how much of the screen must change (`0.01` to `25 %`; also `/set change`) | analysis page |
| `/set status bar` | - | `‹include or ignore›` | include or ignore the phone status bar (also `/set statusbar`) | analysis page (phone recordings) |
| `/set scrolling` | - | `‹each or merge›` | set scroll handling: `each` (each stop) or `merge` (merge stops) | analysis page |
| `/set group typing` | - | `[‹on or off›]` | group a burst of typing as one step (also `/set typing`; omit to toggle) | analysis page |
| `/set opening screen` | - | `[‹on or off›]` | include the first screen as step 0 (also `/set opening`; omit to toggle) | analysis page |
| `/set read text` | - | `[‹on or off›]` | read text automatically after analysis (also `/set text`, `/set ocr`; asks before turning on; omit to toggle) | analysis page |
| `/set pixel threshold` | - | `‹× noise›` | set pixel threshold under advanced (`1` to `20 × noise`; also `/set threshold`) | analysis page |
| `/set analysis rate` | - | `‹fps›` | set analysis rate under advanced (`2` to `30 fps`; also `/set rate`) | analysis page |
| `/set hints` | - | `[‹on or off›]` | show or hide the hints beside the parameters (omit to toggle) | analysis page |
| `/set theme` | - | `[‹dark, light or system›]` | set colour theme: `dark`, `light`, or `system` (omit to toggle dark and light) | everywhere |
| `/set backdrop` | - | `[‹on, off, random or scene›]` | control the start screens' backdrop: `on`, `off`, `random`, or a scene (`fields`, `cards`, `trails`, `strips`, `scan`, `topo`; omit to toggle) | everywhere |
| `/save preset` | - | `‹project or universal›` | save the current parameters for this `project` or as `universal` defaults (also `/save project`, `/save universal`) | analysis page |
| `/copy preset` | - | - | copy the current preset text to the clipboard | analysis page |
| `/load preset` | - | `[‹preset text›]` | apply pasted preset text, or omit to open the load preset box | analysis page |
| `/logout` | - | - | log out of your account | everywhere (when signed in) |
| `/help` | `/?` | - | list every command usable where you are | everywhere |
| `/help keys` | - | - | list the keyboard shortcuts | everywhere |

## Names from before

Old command names from earlier versions still work: typing one expands it to its new name (navigation commands gained `/open`, and settings gained `/set`; the ones whose wording changed are below).

| old name | new name |
| --- | --- |
| `/fold`, `/unfold` | `/open review`, `/open workspace` |
| `/end` | `/open bottom` |
| `/firststep`, `/laststep` | `/open step first`, `/open step last` |
| `/nextstep`, `/prevstep` | `/next`, `/previous` |
| `/pending` | `/next pending` |
| `/tutorial` | `/open guide` (the lessons are `/open guide pathways`) |
| `/tasks` | `/filter runs` |
| `/same` | `/stack` |
| `/newscreen` | `/unstack` |
| `/playfrom` | `/play step` |
| `/frame` | `/seek frame` |
| `/mark` | `/new step` |
| `/title` | `/rename step` |
| `/exportrun` | `/export steps` |
| `/download`, `/exportfigure` | `/export pathway` |
| `/defaults` | `/reset parameters` |
| `/preset` | `/save preset` (and `/copy preset`) |
| `/size` | `/set step size` |
| `/player` | `/set video size` |
| `/type` | `/set recording type` |
| `/min` | `/set minimum time` |
| `/change` | `/set smallest change` |
| `/typing` | `/set group typing` |
| `/opening` | `/set opening screen` |
| `/text` | `/set read text` |
| `/threshold` | `/set pixel threshold` |
| `/rate` | `/set analysis rate` |
| `/darkmode` | `/set theme` |
| `/bg` | `/set backdrop` |
| `/keys`, `/map` | `/help keys` |

## Keyboard shortcuts

| key | what it does |
| --- | --- |
| `/` or `:` or `⌘K` / `Ctrl+K` | open the command bar |
| `Enter` | run the command and close the bar |
| `⌘Enter` / `Ctrl+Enter` | run the command and keep the bar open |
| `Tab` | complete the command or choice |
| `←` `→` in `/set` | change the highlighted setting |
| `Esc` in the bar | put a preview back and close |
| `a`, `r`, `u` | accept, reject, or reset the active step |
| `t` | tag the selected steps, or the active one |
| `x`, `Shift+x` | select the active step, or a range |
| `←` `→` | the step before or after |
| `p` | play the video from the active step |
| `Shift+F10` | a menu of every action on the active step |
| `Space` | play or pause the video |
| `,` `.` | a frame back or forward |
| `k` | add a step at this moment of the video |
| `⌘Z` / `Ctrl+Z` | undo the last change in the pathway |
| `Esc` | clear the selection, or close |

With the mouse or a finger, **projects** and **analysis** at the top open a menu. Press and hold one of them to go to that
page straight away: a line grows under the word, and the page opens when the line is as long as the word. Letting go
earlier opens the menu as usual.

![Animation: on the analysis page, the pointer presses projects at the top and holds it; a line grows under the word, and when it is as long as the word the projects page opens](images/command-bar-hold.webp)

*Press and hold **projects** to go to the projects page without the menu.*
