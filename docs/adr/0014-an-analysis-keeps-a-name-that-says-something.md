# An Analysis keeps a name that says something

A first Analysis now replaces a file's title only when the name it was uploaded
under says nothing: a screenshot or "image" name followed by nothing but a date
or a number, a bare date or number, a hash or a UUID. Every other name stays,
`IMG_0774` and a ShareX `<program>_<random>` name included, since it is often
the only record of where an image came from, and an admin can forbid titles
altogether, leaving the Assistant only tags, description and text. This revises
ADR 0012: the test is no longer whether the User edited the title, which a file
does not record, but whether the name carries any meaning, which the name
itself shows.

A name that says something is also sent to the Assistant as a hint, because it
often names the program, game or source, which the image alone may not show.
Until now the image was the only thing of a file the vendor saw (ADR 0013);
the name is the one addition, and a meaningless name, which tells it nothing,
is never sent.

## Considered options

Replacing every title, as before, threw away names that were the best record of
the source and produced long descriptive titles that ended up as the download
name and public page title. A setting per User or per folder was left out for
now; the admin's switch is instance-wide.

_Decided 2026-11-29 · deme_
