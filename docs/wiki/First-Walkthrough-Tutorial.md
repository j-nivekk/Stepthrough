This tutorial takes 15 to 20 minutes. You need one short screen recording (one to three minutes) of a simple
task, such as signing in, searching for something or changing a setting. [Making good recordings](Making-Good-Recordings.md)
explains how to record.

## Step 1: create a project

On the start screen, type a name under **create a project** and press **enter**. Use one project per study or
app: a project keeps its recordings, runs and preferred settings together.

![The start screen: the list of projects on the left, and on the right the field to create a project, outlined](images/tutorial-start.png)

*The start screen: name a new project under **create a project**, or pick one from the list.*

To come back to a project later, pick it from the list: a project with videos opens on the analysis page, and an
empty one on the import page. Beside each project, **import** adds videos, and **⋯** opens a menu to rename, download
(the whole project as one file, see [The project file](Exports-and-Project-Files.md#the-project-file)) or delete it. On a
server with accounts, it also has **share project…**, to work in the project with others (see
[Sharing a project](Sharing-a-Project.md)).

## Step 2: import the recording

Drag the video onto the drop area, or click the area to choose a file. Stepthrough accepts `.mp4`, `.mov`,
`.m4v`, `.webm` and `.mkv` files. Videos upload straight away, one after the other: each shows how far it is,
then **uploaded**. **cancel** stops a video that is still on its way, and **retry** sends one again if its upload
failed. Press **done** to go to the analysis; videos still uploading carry on and appear in the videos column when
they are in. Keep the page open until then.

![The import page of the project Example walkthrough: Pebble: the grey drop area for videos or a project file, and below it the two videos, each marked uploaded, with rename and delete](images/tutorial-import.png)

*The import page: drop the videos on the grey area; each says **uploaded** once it is in.*

To delete a video, press **delete** beside it here, or point at it in the videos column of the analysis. Every run,
screenshot and export made from it goes with it, so Stepthrough asks first.

In the background, Stepthrough now makes a *working copy* of each recording (see
[How detection works and settings](How-Detection-Works-and-Settings.md)). If the first run starts before the copy
is ready, it waits for it.

## Step 3: choose settings and run

The analysis screen has three columns: **videos**, **parameters** and **tasks**.

1. In **videos**, click your recording to select it.
2. In **parameters**, set **recording type** to **phone or tablet** or to **computer**, to match the device
   you recorded. Leave everything else as it is for your first run. **show hints** explains each setting.
3. Press **run analysis**.

![The analysis page with its videos, parameters and tasks columns; recording type and the run analysis button are outlined](images/tutorial-analysis.png)

*The analysis page: set **recording type** to match the device you recorded, then press **run analysis**.*

The run appears under **tasks** and shows its progress. A recording of a few minutes usually takes seconds. The
first run on a new recording can take longer, because it also waits for the working copy.

Four small lights beside the run show what it is doing, from top to bottom: preparing the video, looking for still
screens, taking the screenshots and comparing them. The one that flashes is the work at hand. A flashing amber light
means that the run waits for its turn, and a red one shows where it failed.

![Animation: under tasks, a new run #2 of the everyday use video goes from queued, ready in about 30 s, through 17% and 61% to 95%, ready in a few seconds, its four small lights flashing in turn and a thin green bar growing under it, until it shows how many of its steps are reviewed](images/tutorial-run-lights.webp)

*A run at work: the lights show which part is running, the bar and **ready in about …** how far it has got.*

## Step 4: review the steps

When the run is done, click its name under **tasks** and scroll down to its steps. The page switches to **review**
mode so the steps have the full page (switch back to **workspace** in the top bar whenever you need the videos,
parameters or tasks). Below the timeline, each step is shown as a card with its screenshot, time and label, and with
buttons to decide on it.

![Step cards of a run halfway through its review, some accepted, some rejected and some pending; one card's accept, reject and reset buttons and its annotate link are outlined](images/tutorial-review.png)

*Reviewing a run: ✓ accepts a step, ✕ rejects it, and **annotate** gives it a title and notes.*

For each step, ask yourself:

- Does it show something meaningful in the task?
- Would someone else need it to follow the walkthrough?
- Is it a duplicate, or a moment the person only passed through?

Then:

- **accept** (✓, or press `a`) the steps that belong in the walkthrough;
- **reject** (✕, or press `r`) duplicates and noise;
- press **annotate** to give a step a title and notes, such as the action that led to it.

Rest the pointer on a screenshot for a moment to see the clip that led to that step, or choose **play from
here** to watch it in the video preview. [Reviewing steps](Reviewing-Steps.md) lists everything you can do while
reviewing.

## Step 5: add a step by hand

If an important moment is missing, switch to **workspace** (or press `/` and type `/open preview`), open the video with
**preview** next to the recording's name, pause at that moment and press **mark** (or `k`). The moment is added
to the run as a manual step.

The automatic steps are a starting point. Your own judgement decides what the walkthrough contains.

## Step 6: export

Press **export** above the steps, check that **accepted steps** is selected (and adjust what to include if you want a smaller zip, such as **tables only**), and press **export zip**. You get a zip file with `steps.csv`, `columns.csv` explaining every column, `README.txt`, the screenshots, pathway tables (`screens.csv`, `moves.csv`, `phases.csv`), and `steps.json` with everything about the run (see
[Exports and project files](Exports-and-Project-Files.md)).

![The export panel open under the export button: a file name, accepted steps chosen, the parts to include, and the export zip button, outlined](images/tutorial-export.png)

*The export panel: **accepted steps**, what to include, and **export zip**.*

## Questions to reflect on

1. Which steps were clearly useful, and which were noise?
2. Did Stepthrough miss a screen that matters for your question?
3. When did you need to add a step by hand, and why was it missed?
4. What would have been harder or easier with screenshots taken during the session?
