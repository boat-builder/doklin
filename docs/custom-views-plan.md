# Custom views — the build plan (not built)

Every pull request of the build is made; what is left is the release around
them. The format is in `views.md`, the editor's sections, drawing and switch
in `architecture.md` (*Custom views in the editor*). The approved design
(with Sherin's decisions, the safety table and the migration list) is the
plan document Sherin reviews; this file holds what building takes.

The build is one stack of pull requests, each on the one before, none
merged until all are ready. Then the HTML files are moved out (see *Before
the release*), the stack is merged from the bottom in one go, and one
mandatory release ships every app and the worker together.

## Before the release

The HTML files in Sherin's workspace move to the Drive just before the
merge, with today's CLI, one at a time (size and SHA-256 checked before any
removal), per the plan document's list; the other people's files are moved
by their own agents. The release waits until no space holds an HTML
document.

## After the release

The views for the moved notes, from the instructions note. Then this file,
the plan document and the mock-up are deleted.
