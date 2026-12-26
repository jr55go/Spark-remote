---
name: self-improve-and-revert
description: Safely edit Spark Remote or any local git repo with a checkpoint, tests, a CHANGE_LOG.md entry, and a clean git revert when the user says undo.
---

# Self-improve and revert

Use this skill when the user asks to change Spark Remote itself (for example "design this UI better") or any other local git repo.

## Before editing

```bash
git status
git rev-parse --show-toplevel
```

If there are unrelated uncommitted edits, stop and ask, or make a checkpoint commit first.

Create a checkpoint:

```bash
git stash push -u -m "spark-checkpoint-$(date +%Y%m%d-%H%M%S)" || true
git status
```

Prefer a normal commit over stash when the tree is already yours to save.

## Make the change

1. Edit the smallest set of files that solves the request.
2. Keep the project working.
3. Do not restart services yet.

## Verify

From the repo root, run what the project actually uses:

```bash
npm run typecheck
npm test
npm run build
```

If this is not a Node repo, run that project's typecheck, tests, and build instead.

If verification fails, fix it or revert your edits. Never restart `spark-remote` after a failed build.

## Commit and log

```bash
git add -A
git commit -m "Clear summary of the change"
SHA=$(git rev-parse --short HEAD)
```

Append to `CHANGE_LOG.md` in the repo root:

```markdown
## YYYY-MM-DD HH:MM
- Summary: <one line>
- Commit: <sha>
- Revert: `git revert <sha>`
```

## Restart Spark Remote only after a green build

If you edited Spark Remote itself:

```bash
npm run build
systemctl --user restart spark-remote
```

Only restart after the build succeeds.

Tell the user the short commit SHA and that they can say **"undo that"** or **"revert the last change"**.

## Undo

When the user asks to undo or revert:

```bash
# read CHANGE_LOG.md and git log first
git revert --no-edit <sha>
```

If the repo is Spark Remote, rebuild and restart the bridge only after a successful build. Confirm the project is back to the previous state.
