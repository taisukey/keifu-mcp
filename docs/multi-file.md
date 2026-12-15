# Serving several files

`keifu-mcp a.json b.json` serves both. Every tool takes an optional
`file` argument naming one served file by basename; omitted, the first
file given at startup answers — so a single-file setup behaves exactly
as before. Duplicate basenames are refused at startup.

Confinement is unchanged: only the served set is readable, plus diff's
`other_file`, which must stay inside the selected file's directory.
