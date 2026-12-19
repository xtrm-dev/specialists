# Resolved config contract (`xtrm.specialists.config.v1`)

Machine-readable read surface for resolved specialist configuration
(SPECIALISTS-129). Built for non-TypeScript consumers (Console UI, external
tooling) that must not re-declare the zod schema or the layer merge.

## Commands

```bash
sp view <name> --json    # one specialist: resolved config + per-field provenance
sp view --all --json     # catalog: one summary row per known specialist
```

Diagnostics findings remain available from the existing doctor surface in the
same CLI family: `sp doctor --drift --json` (package-vs-global-pool drift).
This contract adds no diagnostics producer of its own.

## Envelope

```jsonc
{
  "schema": "xtrm.specialists.config.v1",
  "version": 1,
  "kind": "resolved" | "catalog",
  // kind=resolved:
  "name": "executor",
  "resolved": { /* Specialist['specialist'] after the full layer merge */ },
  "fields": [ /* ResolvedFieldRow[] — see below */ ],
  "blocked_warnings": [ { "field": "...", "source": "global|user|default", "severity": "..." } ],
  // kind=catalog:
  "specialists": [ { "name": "...", "scope": "...", "source": "...", "permission_required": "...", "model": "..." | null } ]
}
```

Versioning: `version` increments on any breaking change (field removed,
renamed, or semantics changed). Additive fields may appear within a version;
consumers must ignore unknown keys. `schema` + `version` together identify
the contract.

## Field rows (`kind=resolved` only)

One row per leaf path in the union of the effective spec's leaves and the
global-override-allowed leaf paths (`getGlobalSpecialistOverrideLeafPaths`).

| Key | Meaning |
|---|---|
| `path` | Dot path relative to the specialist object (e.g. `execution.model`). |
| `value` | Effective merged value; `null` when no layer sets the leaf. |
| `sourceLayer` | Deepest layer whose leaf value equals the effective value: `package` \| `global` \| `home` \| `user` \| `claude-bridge-block` \| `merged` (value synthesized by the merge itself). |
| `inherited` | True when the effective value equals the package-canonical leaf. |
| `allowedHint` | Operator-facing type/format hint (console `describeLeaf`). |
| `isEnum` / `enumValues` | Enum constraint when the leaf schema is an enum. |
| `blockedByLayer` | Present only when blocked somewhere writable: `global` = path is not in the global override allowlist; `user` = path is in `BLOCKED_OVERRIDE_FIELDS`. |

Layer order mirrors the loader merge exactly: package canonical →
global `user.json` → home `~/.specialists/user` → repo `.specialists/user` →
claude-bridge block (`execution.claude_bridge`, `execution.model` only).

## Non-goals

Read-only: no write path, no merge-order/allowlist changes, no replacement of
human `sp view` / `sp doctor` output. The MCP surface is not extended by this
contract; `specialist_list` shape changes are a separate decision.
