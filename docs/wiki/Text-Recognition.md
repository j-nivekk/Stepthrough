Stepthrough can read the text on every screenshot. Turn on **read text (ocr)** before an analysis, or press **read text**
beside **export** for a run that is done. Finding steps does not wait for it: the steps are there first and the text
follows, as **reading text, 12 of 66, ready in about 2 min** says. Runs take turns, so the time can grow when others ask
for text too. You can go on working or close the page meanwhile, and **stop** leaves the rest unread. The text of a step
you add by hand is read too.

## Inspecting, searching, and exporting text

- **text** on a card shows what was read, line by line. In the gallery view it also marks where each line is: point at a
  line to see its place, or at the screenshot to see its line. The text stays open as you go through the steps.
- **find text** shows only the steps with the words you type, in any order; put words that belong together between
  quotation marks. Case and accents do not matter. The words found are marked on the screenshots, and each step says
  how many hits it has. The field stays in sight while you scroll. Text read by a version before 1.5.0 is found but
  not marked, until it is read again.
- The export has the text in `ocr_text`, and each line with its place in `text_lines` (in `steps.json`). It also has the
  text of each screenshot as **PAGE XML**, in `images/page`, for tools made to correct and work with recognised text, such
  as Transkribus and eScriptorium: they open the `images` folder with its text as it is.

![Animation: in the gallery view, step 5, Privacy & data, with its text open beside the screenshot; the pointer moves down the lines of text, and each line it points at is marked both in the list and in its place on the screenshot; then it points at the Accept and continue button on the screenshot, and that line is marked in the list](images/text-lines.webp)

*In the gallery view, a line of text and its place on the screenshot mark each other.*

![The steps after typing your in find text (outlined): 12 of 15 steps with "your" on the screen, show all, the word marked on each screenshot, and each step saying how many hits it has](images/text-find.png)

*Finding the steps with a word on the screen: the word is marked where it was read.*

## Languages and limits

It reads the Latin alphabet with the accents of European languages, Chinese and Japanese; not Cyrillic, Greek, Arabic,
Hebrew, Korean or the scripts of India and South-East Asia. It is made for the text of interfaces, which stands upright
in lines: text that is turned, handwritten or drawn can be missed, and an icon can be read as a letter. So check the
words you quote against the screenshot. Reading happens where Stepthrough runs, and nothing is sent anywhere.

See [Evaluation and benchmarks](Evaluation-and-Benchmarks.md#text-recognition) for measured accuracy across screen
sizes and languages.

## Text read by earlier versions

**Text read by an earlier version** (up to 1.4.5) can be wrong: to save time, those versions gave a screen the text of an
earlier one that looked much like it. **read again** replaces it, also in runs from long ago. In an export, `text_state`
is `earlier` for such text.

For configuring text readers and offline OCR models on a server, see
[Server deployment (Docker)](Server-Deployment-Docker.md#text-recognition-ocr) or
[Server deployment (without Docker)](Server-Deployment-Without-Docker.md#text-recognition-models).
