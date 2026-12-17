# Zenodo deposits

Each archived release of Stepthrough is a new version of one Zenodo record, so that the DOI for all versions,
[10.5281/zenodo.24159849](https://doi.org/10.5281/zenodo.24159849), always leads to the newest. The workflow
[Zenodo deposit](../../.github/workflows/zenodo.yml) prepares that new version from a release tag:

1. It checks that the tag's release build passed and reads the test results from its log, or from `main`'s build of the
   same commit when the release build relied on that one.
2. It starts a new version of the newest record on Zenodo, which reserves the version's own DOI.
3. It builds the source archive with [make_archive.py](make_archive.py): exactly the files of the tag, plus
   `ARCHIVE_INFO.json` (the version, both DOIs, the commit and the test results) and `SHA256SUMS`. Built again
   from the same tag on the same day, it gives the same bytes.
4. It gives the new version its version number, today's date and a version note: the first sentence of the release
   notes, and what the deposit holds.
5. It replaces the previous version's file with the archive and checks that Zenodo received exactly its bytes.

It stops there, at a draft, unless you ask it to publish. A published version cannot be withdrawn and its files
cannot be changed, while a draft can be edited or deleted, and its DOI is not registered until it is published.

Nothing happens on its own: not every release needs a deposit, so you start it for the ones that do.

## Setting it up once

1. **A token.** On zenodo.org, under your account's **Applications**, create a personal access token with only the
   scopes `deposit:write` and `deposit:actions`. It can change every deposit of your account, not only this one.
2. **An environment for it.** In the repository's **Settings > Environments**, create the environment `zenodo`:
   - under **Deployment protection rules**, tick **Required reviewers** and add yourself, so that every run waits
     for your approval;
   - under **Deployment branches and tags**, choose **Selected branches and tags** and add `main`;
   - add the token as the environment secret `ZENODO_TOKEN`.

   Keep it out of the repository's own secrets: those reach every workflow on every branch, including one that
   anyone with write access could push.
3. **A sandbox, if you want to try it first.** Make an account on [sandbox.zenodo.org](https://sandbox.zenodo.org),
   which is separate from zenodo.org, publish a first record there by hand, and add to the `zenodo` environment a
   sandbox token as the secret `ZENODO_SANDBOX_TOKEN` and that record's number as the variable
   `ZENODO_SANDBOX_RECORD`. Sandbox DOIs start with `10.5072` and resolve nowhere.

## Archiving a release

1. Wait for the release build of the tag to pass.
2. Under **Actions > Zenodo deposit**, choose **Run workflow**, give the tag (such as `v1.5.5`), keep the target
   `zenodo` and leave **publish** off. A version note typed there replaces the one from the release notes.
3. Approve the run. Its summary links the draft and gives its DOI and the archive's checksums, and the archive is
   kept with the run.
4. On Zenodo, check the draft: the version, the publication date, the note (edit it as you like), the creators and
   the file. Then press **Publish**, or delete the draft.

Running it again for the same version carries on with its draft. It stops without changing anything when that
version is already published, or when a draft of another version is open.

## On your own computer

    python3 tools/zenodo/deposit.py --tag v1.5.5 --dry-run    # builds the archive and the note, changes nothing
    python3 -m unittest discover -s tools/zenodo -p 'test_*.py' -v

The dry run reads the release build from GitHub, so set `GITHUB_TOKEN` (for example to the output of
`gh auth token`) for it to read the build's log. Only Python's standard library is needed. The tests use a stand-in
for Zenodo, so they need no network.
