# Workspace, Code & Git settings

Open **Settings → Code & Git** to configure repositories, source control integrations, Git
worktrees, diff display, and the embedded preview browser.

## Repositories & cloning

- **Default repository folder (`Add project starts in`):** The base directory used when mounting or
  cloning a repository. Leave it empty to start in `~/`.
- **Clone into host folders:** Clones repositories into `<host>/<owner>/<repo>` under the base
  directory, matching [ghq](https://github.com/x-motemen/ghq) layout.

## Source control

Configure version control tools and hosting integrations (GitHub, GitLab, Forgejo/Gitea, Bitbucket,
Azure DevOps, GitCafe, and Cursor Origin), plus **Commits & pull requests** writing style,
**Review guides**, **Follow pull request templates**, and **Source control writer model**. See
[Source control](./source-control.md) for per-host authentication details.

## Worktrees

### Branch checkout and submodules

- **Start from origin:** Fetch and create new worktrees from the remote default branch instead of
  the local ref.
- **Submodules** (under **Advanced**): New worktrees initialize git submodules recursively by
  default. For repositories with many nested submodules, choose **Top level only** or **Skip** to
  leave them for a setup script. A repository's `silan.json` (or legacy `t3.json`) can also set
  `"worktreeSubmodules"` when left on **Inherit**.
- **Sparse checkouts:** For large repositories, set `"worktreeSparsePatternsPath"` in `silan.json`
  (or legacy `t3.json`) to a repository-relative file of git sparse-checkout patterns (non-cone
  syntax; requires Git 2.35+). Both files are read from the branch being checked out (`silan.json`
  takes precedence when both exist). If the pattern file is missing, worktree creation fails instead
  of checking out every file.

### Worktree branch names

Under **Settings → Code & Git → Branches**, choose how Silan names automatically created worktree
branches: a static prefix (default `t3/`, invalid characters replaced with hyphens), a
model-selected semantic prefix such as `feat/` or `fix/`, or custom naming instructions. Worktree
directories keep their generated directory names; if generation fails or the name is already taken,
the temporary branch name stays.

### Worktree location

New worktrees are stored under `~/.silan/worktrees` (the `worktrees` folder in your Silan data
directory). To store them elsewhere, such as on another disk, set **Worktree location** under
**Settings → Code & Git** to an absolute path like `~/worktrees`. Existing worktrees stay where
they are, and automatic cleanup covers both the default and custom locations.

### Worktree and storage cleanup

Under **Settings → Code & Git** (worktree rules) and **Settings → Maintenance & diagnostics**
(artifacts, logs, and **Delete now**), you can enable automatic cleanup. Policies are off by default
and run at server startup, when changed, and hourly.

Worktrees can be removed after a chosen number of inactive days, after a thread settles, after
merging, or when they have no commits beyond the default branch and their thread is settled or
archived. Only Silan-managed worktrees are eligible; active sessions and shared worktrees are never
removed.

- **Keep worktrees with local changes** defaults to **Uncommitted changes**, protecting tracked
  edits and untracked files while allowing ignored files such as `.env` and build output to be
  removed. **Any local files** also protects ignored files other than `node_modules`; **Edited
  tracked files** protects only tracked edits. Branches and thread history remain intact, and
  starting another turn recreates the checkout.
- **Delete worktrees with deleted threads** removes safe worktrees after their last thread is
  deleted.
- **Delete now** (in **Settings → Maintenance & diagnostics**) runs enabled rules immediately and
  reports which worktrees were removed or kept and why.
- The inactive and settled retention periods also apply to the scratch folders of
  [threads without a project](./thread-sidebar.md#start-without-a-project) (which are not Git
  repositories, so deleted scratch files cannot be recovered; folders containing a Git repository
  are kept).
- Browser captures and rotated logs have separate retention settings in **Settings → Maintenance &
  diagnostics**. Current logs, message attachments, and browser profiles are always kept.

## Diffs

Under **Settings → Code & Git → Diffs**, configure:

- **Diff colors:** Choose the additions/deletions color palette (including colorblind-friendly
  options).
- **Diff layout:** Stacked (unified) or split (side by side).
- **Default diff file state:** Expanded or collapsed by default.
- **Hide whitespace changes:** Ignore whitespace-only edits by default.

## Browser

Under **Settings → Code & Git**, configure embedded preview browser settings:

- **Agent access:** Allow coding agents to use the headless browser and toggle **Auto-show floating
  preview** when an agent opens a page.
- **Browsing:** Default viewport, zoom, and appearance (under **Advanced**), plus **Browser
  profiles** (see [Import browser sessions](./browser-import.md)).
- **Recordings:** Frame rate and key/mouse press overlays for browser recordings.
