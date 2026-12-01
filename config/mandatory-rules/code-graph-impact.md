---
name: code-graph-impact
kind: mandatory-rule
---
Before editing an existing symbol, establish blast radius. Cheapest correct tool first.
CodeGraph is the code-graph tool. GitNexus is being retired — do not cite it, and do not
assume its tools exist or are absent: on Pi the `pi-gitnexus` extension may still provide
`gitnexus_*`, on Claude Code it does not. Name neither; use CodeGraph and ast-grep, which
behave the same in both.

Default: ast-grep. `ast-grep run -p '<sym>($$$A)' --lang <l>` for callers, `def <sym>($$$A)`
for a definition. 18–25 ms, no index, never stale. Native `read` first for a file you suspect.

CodeGraph only for topology: `codegraph impact <sym>` (blast radius; STOP on HIGH/CRITICAL),
`codegraph callers|callees <sym>`, `codegraph node <sym>`, `codegraph query|explore "<text>"`,
`codegraph affected <files>` (tests), `codegraph cycles`.

Gate every graph claim: `codegraph status --strict` (exit 1 = behind, 0 = fresh). There is no
indexed-commit field, so record `lastIndexed` plus the zero-pending-changes result. If behind,
`codegraph sync` or fall back to ast-grep. Name the source: CodeGraph + `lastIndexed`,
`ast-grep`, or `read-by-hand`.

- Never rename via find-replace; no graph rename exists. Enumerate refs with ast-grep + grep,
  change by hand, list the sites. A rename you cannot enumerate is a rename you must not start.
- An empty caller set is not proof of no callers (property access, dynamic dispatch,
  cross-language). Confirm with ast-grep before treating a symbol as unused.

New-file scope: when the diff adds only new files and modifies no existing symbol, blast radius
is moot. Say "new-file scope; no existing-symbol modifications" and skip the impact call. The
same applies to purely additive dispatch entries (a new routing case in an existing
dispatcher). Reviewer: that statement satisfies the requirement for such a diff.
