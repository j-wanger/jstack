# jstack trace reader

## Output

Five Markdown headings, named `Re-derive`, `Audit binding`, `Recompute`, `Bounded profile`, and `Spot-check L`. Each may be unnumbered (`## Re-derive`) or prefixed by digits, a period and whitespace (`## 1. Re-derive`); heading levels 1-6 are accepted. Under each, one line per item: the row id (yours as `RD1`, `RD2` ...), the element, the cost, the query you ran and its literal output in backticks. End with a line starting `Gaps: <n>` or `Gaps: <n> open` (also accepted in bold, with the closing `**` anywhere on that line, including after the RD list), replacing `<n>` with the number of open gaps and listing every item the trace must still close by its RD id. The last Gaps line is the final summary; earlier Gaps lines do not override it.
