# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues, in [`meyden92/luna`](https://github.com/meyden92/luna).

**Invoke the `meyden-github:github` skill before any tracker operation and follow its rules**: it carries the organisation's issue lifecycle, pull-request conventions, and non-interactive `gh` usage. That skill is required: if it is not available, stop and install the `meyden-github` plugin rather than improvising `gh` calls.

GitHub numbers issues and pull requests in one space, so `#42` may be either; `gh issue view` on a PR fails with a hint rather than answering.

## This repo's work lifecycle

Every piece of work references an issue, so it stays traceable. The flow, as defined in the root `CLAUDE.md`:

1. **Pick up an issue** — read it in full (`gh issue view <n> --comments`), including the parent epic if it has one.
2. **Mark it in progress** — `gh issue edit <n> --add-label "Doing" --remove-label "todo"`.
3. **Branch** — work on a separate branch, never directly on the default branch.
4. **Open a PR when done** — `gh pr create --title "..." --body-file <file>`, referencing the issue as `Part of #<n>`. Never a closing keyword (`Closes`, `Fixes`, `Resolves`): it would close the issue on merge, before the user has tested it.
5. **Hand over for testing** — opening the PR sets `testing` on every open issue named as `Part of #<n>` and removes `Doing` (`.github/workflows/issue-lifecycle.yml`); then tell the user how to test the change.

The issue is closed after the user has verified it, not when the PR opens.

**Bug reports arriving mid-task**: when the user reports a bug unrelated to the current work, create an issue for it (`--label bug`) and keep going. Don't start the fix.

### Labels

Lifecycle: `todo` → `Doing` → `testing`, then close. Closing an issue as completed removes its status labels (`todo`, `Doing`, `testing`, `ready-for-agent`) automatically. Alongside those: `bug`, `documentation`, `duplicate`, `enhancement`, `wontfix`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read the issue with its comments through the `meyden-github:github` skill (`meyden-gh issue view <number>`).

## Epics

Planned work that breaks into several tickets is an **epic**: one umbrella issue that owns them, titled `[Epic] <what it delivers>`. Create it before the tickets so each can be attached. Work that is not a body of work — a lone bug report, a single improvement — stays standalone unless the user says otherwise.

The epic is an **ordinary issue**, and its tickets are its **native sub-issues** — GitHub parents issue→issue directly. Attach at creation (`gh issue create --parent <epic>`) or after the fact (`gh issue edit <epic> --add-sub-issue <ticket>`). The epic renders its sub-issue list with a progress bar by itself; don't mirror the children into its body, and don't encode membership in titles.

Blocking is a separate relation from membership — a native dependency, written explicitly (`gh issue edit <ticket> --add-blocked-by <blocker>`), and free to cross repositories (`owner/repo#N`). Use both; neither substitutes for the other.

## Wayfinding operations

Used by `/meyden-devflow:wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map ...`. Its tickets are its native sub-issues (`gh issue create --parent <map>`).
- **Child ticket**: a sub-issue of the map, labelled `wayfinder:<type>` (`research`/`prototype`/`interview`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's **native issue dependency**, the canonical, UI-visible representation: `gh issue edit <child> --add-blocked-by <blocker>`. A ticket is unblocked when every blocker is closed.
- **Frontier query**: the map's open sub-issues with no assignee and no open blocker, in map order; the first wins. `gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`. `gh issue view <n> --json blockedBy` lists closed blockers too, so count open ones with `.issue_dependencies_summary.blocked_by`.
- **Claim**: `gh issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n> --reason completed` (on an already-closed issue, `gh issue close --comment` drops the comment and still exits 0), then add a context pointer (gist + link) under the map's `## Decisions so far` heading.
