Stepthrough exports both run-level walkthrough bundles (for analysis, spreadsheets, scripts and publications) and
complete project files (for backup and moving projects between computers or servers).

## Run exports

**export**, at the right above the steps, opens the export menu. You can type a name for the zip file at the top
(left empty, the server names it), choose **accepted steps** or **all steps**, tick what to include (**everything**
and **tables only** switch the list quickly), and press **export zip**.

Your ticks are kept in this browser and used wherever you export a run: the export menu, a task's **export**
submenu, the menu bar, `/export`, and bulk exports under **tasks** (**select**). While they leave something of the
open run out, the **export** button has a small dot, and pointing at it tells what. The message after an export says so
too (for example, `exported accepted steps, without screenshots and text.`). An
export is made from the task as it stands, so Stepthrough keeps only the latest of each task.

![The export menu open under export, whose small orange dot is outlined: the file name, accepted steps, and what to include, with screenshots unticked; export zip at the bottom](images/exports-left-out.png)

*With screenshots left out, **export** has a small dot.*

You can also download two single files on request without replacing a run's latest export:

- **codebook** (`‹project›-‹coding scheme›.csv`): from **download codebook** in the coding scheme window (the scheme
  shown there), a run's **export** submenu or `/export codebook` (the run's scheme). Its `steps` column counts tagged
  steps across the whole project. A downloaded codebook can also be imported into another project, or into another
  scheme (see [Importing a codebook](Reviewing-Steps.md#importing-a-codebook)).
- **pathway tables** (`‹recording›-pathway-tables.zip`, with `screens.csv`, `moves.csv`, `phases.csv`,
  `columns.csv` and `README.txt`): from **tables** beside **svg** and **png** in the pathway, a run's **export**
  submenu, or `/export pathway csv` (`/export csv`).

![The ⋯ menu of a run under tasks with export open: accepted steps, all steps, codebook (none yet), pathway tables and choose...](images/exports-task-menu.png)

*The **export** submenu of a run, with the two single files.*

### What is in the zip

| include | files |
| --- | --- |
| always | `steps.csv` (one row per step), `columns.csv` (meaning of every column in the CSVs), `README.txt` (summary of the run, its coding scheme, the files and anything left out), and `step_tags.csv` (one row per step and tag; omitted when the run's coding scheme has no dimensions) |
| codebook | `coding_scheme.csv` (one row per tag in scheme order, with `exported_steps`; omitted when the run's coding scheme has no dimensions) |
| pathway tables | `screens.csv` (one row per visit to a screen), `moves.csv` (one row per move between screens, in time order), `phases.csv` (one row per named phase stretch, or header only without phases) |
| screenshots | `images/` with one PNG screenshot per step |
| text on the screens | OCR text in the text columns (`ocr_text`, `text_state`, and in `steps.json` `text_lines` and `text_page_xml`), and `images/page/*.xml` PAGE XML files |
| data for scripts | `steps.json` (the same data, with settings, coding scheme and field notes) and `pathway.json` (screens, visits, moves and phases) |

The shape of `steps.csv` and `steps.json` never depends on what you tick. Leaving out the screenshots leaves
`image_path` empty (`null` in JSON) while keeping `export_filename`. Leaving out text on the screens keeps the text
columns empty (`null` in JSON) and leaves every OCR file and string out of the zip. Leaving out screenshots and text
still leaves step titles, notes, phase names and tags in the tables, so check those before sharing an export.

A spreadsheet program can take a cell that starts with `=`, `+`, `-` or `@` for a formula (for example, a note starting
with `-` or screen text starting with `@`). Import the CSV with those columns set to text rather than opening it
directly, and do that too for an export you got from someone else.

### Columns and joining the tables

The steps are numbered as in the pathway (`step_index`): 0 for the opening screen, which is where they start, then 1,
2 and so on; without the opening screen, from 1. Screenshots and `step_id` have the same number. Before version
1.4.4, the opening screen was number 1, so every number was one higher: use exports made with the same version
when you compare steps by number. Exporting **all steps** numbers the candidates in the same way.

For each step, `steps.csv` has its time, the screenshot's file name, its status, title and notes, whether
Stepthrough found it or you added it by hand (`origin`: `detected` or `manual`), the phase you put it in
(`phase`), and its label (`transition_type`, which Stepthrough gives by itself and nobody has to fill in). It also
has when the change started (`change_started_ms`), when the screen came to rest (`settled_ms`), how long it stayed
on screen (`time_on_screen_ms`), how many typing states were grouped together (`grouped_states`), links to earlier
visits of the same screen, the areas that changed and, if it was read and included, the text on the screenshot
(`ocr_text`). `text_state` says whether it was read; in `steps.json`, `text_lines` has each line with its place on
the screenshot, and `text_page_xml` the file in `images/page` that has the same as PAGE XML. After
`export_filename`, `steps.csv` adds `screen_id`, `visit`, `recording`, `recording_id`, `run_id`, `run_number` and
`run_name`. Those five run columns also appear at the end of `screens.csv`, `moves.csv` and `phases.csv`.

If the project has a [coding scheme](Reviewing-Steps.md#coding-steps), `steps.csv` has one column for each dimension
of the scheme the run uses, right after the notes: `tags_type_of_post` for a dimension called *type of post*. Several tags of one
dimension are separated by a semicolon and a space (`reel; advert`). An empty cell means the step has no tag of that
dimension: not coded yet, or nothing fitted, so make a tag such as *none* if your study needs to tell those apart.
The columns are named after the full dimension names, so renaming a dimension renames its column in the next export
(a shorthand does not change the CSV column). In `steps.json`, each step has its `tags` by dimension,
`coding_scheme_name` is the name of the run's scheme, and `coding_scheme` has the whole scheme with each dimension's
`short_name` and descriptions. Tags the steps keep in another scheme, from before the run switched, are left out of
the export.

`step_tags.csv` has the same tags as a long table: one row for each tag on a step, with the step (`step_id`,
`step_index`), the name of the scheme, the dimension, its column in `steps.csv` and the tag, and the five run columns
at the end. Runs coded with different schemes have different `tags_` columns in `steps.csv`, so their `steps.csv`
files do not stack, but their `step_tags.csv` files do: put them one under the other to count tags across runs.

How the tables join together:

- **`source_candidate_id`** is an ID Stepthrough gives each step. It stays the same in every export of the same run,
  while `step_index` and `step_id` change when you accept or reject other steps, so use it to join an export with
  tables of your own. A new analysis, a duplicated run and an imported project have IDs of their own.
- **`screen_id` with `visit`** joins each row of `steps.csv` to its visit row in `screens.csv`. `moves.csv` joins to
  `screens.csv` on `from_screen` / `to_screen` and to `steps.csv` on `from_step_id` / `step_id`. `phases.csv` joins
  to `steps.csv` on `first_step_id` / `last_step_id`.
- **`run_id`** distinguishes rows when you combine CSV files from several runs into one table. Join on `run_id`
  together with `screen_id` and `visit`, or `run_id` with `step_id`.

`columns.csv` documents every column of every CSV in the zip, in order, using the engine-specific notes for that run
(and noting any columns left empty because a part was unticked). `steps.json` starts with `format`
(`stepthrough.steps/1`), `made_with` and `left_out`, and records the size and frame rate of the recording, the
settings as you chose them and as they were actually used, what was measured (such as the flicker level), and
`field_notes` explaining every field. That way, the export can be read and cited without the app.

`pathway.json` uses the step numbers and image names of `steps.json`. For every step it gives the screen it
is on and why it shares that screen with an earlier step (`grouped_by`: `researcher` when you chose it, a
revisit, or what was found, such as `scroll` or `same_page`), and what you chose for the step (`screen_choice`,
`kind_choice`), so your decisions and the automatic ones can be told apart. It has its own `field_notes`.
The chart itself is not in the zip; save it with **download: svg** or **png** from
[Pathways](Pathways.md#saving-figures-svg-and-png).

## The project file

An export holds the results of one run, to work with elsewhere. To keep a whole project, take it to another
Stepthrough server, or bring it back after it was deleted, choose **download project** in the project's menu (**⋯**)
in the list of projects, or **export project** under **projects** in the top bar. It saves the project as one file
(`name.stepthrough.zip`) with its videos as they were uploaded, and every run with its settings, its name and
number, its steps with your decisions, titles and notes, your screen, pop-up and row choices, its tags, and its
phases, together with the project's coding schemes and which one each run uses. Exports of runs and the log of each analysis are not in it, and
runs that are still analysing are left out. With long videos the file is large; it downloads as it is made. If
someone deletes a run, a video or the project meanwhile, the browser says that the download failed: start it again.

To bring the work back, choose **or import a project...** on the list of projects and drop the file there (or
click to choose it). It becomes a project again, under its own name, with every video and run in it, and opens
when it is in: you can carry on reviewing, or analyse again with other settings. The same file can be brought in
more than once. Who the project was shared with is not in the file. To add the videos of a project file to a
project you are working in instead, drop the file on that project's import page, as you would a video.

![The list of projects with the menu of Example walkthrough: Pebble open (open analysis, import videos, rename, download project and delete), and beside it, under start, or import a project... opened on a drop area for a .stepthrough.zip file](images/exports-project-file.png)

***download project** in a project's menu, and **or import a project…** to bring one back.*

Coding schemes are matched by name. When the project you add them to has a coding scheme of the same name, its
dimensions and tags with the same names become one, and the others are added to it; a scheme it has no name for is
added to its list. Each run keeps the scheme it had, and the tags its steps keep in other schemes stay out of sight,
as they were. A file from before 1.5.12 holds one scheme without a name, which counts as *Coding scheme*.

A server takes project files up to a size its administrators chose (4 GB unless they chose otherwise). When a
project's file would be larger, Stepthrough says so first: you can still keep the file, but not bring it back on
that server.

A file made with an earlier version of Stepthrough always opens in a later one. A file made with a newer version
than the server is refused with a message, rather than read halfway: update the server first. That also goes for a
project with a coding scheme on a server older than 1.5.7, and for a project with several coding schemes on a server
older than 1.5.12. A project without a scheme still opens on older servers, and one with a single scheme from 1.5.7 on. A damaged or
incomplete file is noticed and refused, and nothing of it is kept.

Like the export, the project file holds screenshots of what was on screen, and the videos themselves: keep it as
you keep the recordings.
