# Working with threads

Silan organizes ongoing work into [Spaces](./spaces.md) and conversations, and launches coding
threads when you or a Bot work on a mounted repository. Choose **New worktree** when a coding
thread needs its own isolated Git branch and working directory.

## Start a thread

Use **New thread** (or a project's new-thread action) to start a separate coding task. A new thread
carries your current model and permission mode selections. To continue in an existing worktree,
choose **New thread in this worktree** from the branch toolbar.

When you switch a new thread's project, Silan stays on the current machine if that project exists
there; otherwise it selects a connected machine that has it.

### Start without a project

A coding thread does not require a mounted project. Choose **No project** when starting a thread to
work in a dedicated folder under `~/.silan/scratch` (the `scratch` folder of your Silan data
directory), named after the date, first words of your prompt, and a short ID. Deleting a thread
keeps its scratch folder until you delete it or cleanup removes it. Branch, worktree, and diff
controls stay hidden because scratch folders are not Git repositories.

When the work grows into a real project, pick **Turn into project** from the thread's menu so the
folder becomes a project in place, then use **Initialize Git** if you want branch and diff controls.

### Start in the background

Press `Cmd+Enter` on macOS or `Ctrl+Enter` on Windows and Linux from a new thread composer to start
the thread in the background and immediately open another draft with the same workspace mode and
base branch.

To send the same prompt to multiple models in a Git project, **Shift-click** models in a new
thread's model picker and send; each selection starts its own thread and worktree.

## Pin, reorder, and undo

- **Pin and reorder:** Pin a thread from its menu or drag threads within and between sections to
  pin, unpin, settle, un-settle, or wake them. The server saves your order so it persists across
  reloads and connected devices.
- **Undo:** Unpinning, settling, snoozing, archiving, or discarding a draft shows a five-second
  notice with **Undo** (`mod+z`, even right after the action from the composer; see
  [Keybindings](./keybindings.md#commands-with-special-behavior)).
- **Drag files onto a thread row:** Opens the thread and attaches the dropped files in its composer
  (see [Attach files](./composer.md#attach-files)).
- **Regenerate title:** Open a thread's menu and choose **Regenerate title** to generate a fresh
  title from the conversation. Configure text generation models in **Settings → Silan model**.

## Settle finished work

Choose **Settle thread** from its menu to move finished work out of the active list without
deleting the conversation, or **Un-settle thread** to bring it back. You can also press a thread's
**Settle**, **Un-settle**, or **Wake** button and drag across adjacent rows (press `Escape` to
cancel).

Settling dismisses unanswered async questions and closes idle terminals while keeping their output.
To stop a long-running action command (such as a dev server) or run a cleanup command (such as
`cargo clean`) when a thread settles, declare `"stopOnSettle": true` or `"runOnSettle": true` on
the action in the repository's `silan.json` (or legacy `t3.json`).

By default, inactive threads settle automatically after seven days, and threads whose linked pull
request merged settle automatically (work in progress, pending questions or approvals, and active
background waits prevent auto-settlement). To keep a specific thread from ever auto-settling, open
its menu and set **Auto-settle behavior → Never** (choose **Follow settings** to restore defaults).

## Link a pull request

The server detects the pull request for each unsettled thread's branch automatically. Right-click a
pull request link in a thread and choose **Link to thread** or **Unlink from thread** to change
which pull request is linked.

## Find and reference work

Press `Cmd/Ctrl+K` to open the command palette and search across connected machines by title,
branch, pull request, project, or message content (message search requires at least three letters,
or two CJK characters).

Customize shortcuts for file search and copying thread references in **Settings → Shortcuts**.
Copying a thread reference uses its pull request link when available, or a link to the thread that
pastes into a composer as a thread chip (see [sharing a thread](./prompt-links.md#share-a-thread)).
Use **Copy → Thread** to copy the thread link even when a PR is linked, or **Thread ID** for the
bare ID used by scripts and the `silan` CLI.

## Inspect agent work

- **Usage limits:** **Limited** means the provider hit a rate or quota limit. Press **Resume** in
  an empty composer to continue when the provider supports native continuation, or choose **Resume
  at reset** / **Snooze until reset** when the provider reports a reset time. Queued messages stay
  saved and run after continuation finishes.
- **Subagents:** Open **Agents** to follow delegated subagent work. Stopping a parent thread also
  stops its subagents, and subagent approval requests appear in the parent conversation.
- **Tool calls:** Expand any tool call in the conversation to inspect its full command and output.
- **Local servers:** The thread details card lists local servers started by the thread's terminals
  or Claude agent with their ports. Select one to open it in the preview browser, or choose **Stop**
  to end that server without stopping the agent or Silan (Linux/macOS).

## Side chats

Ask a quick question about a thread without adding to its main conversation by starting a message
with `/side` or `/btw`, or choosing **Side chat** from the right panel's **+** menu. Side chats
open as tabs in the right panel using the parent thread's folder, permissions, model, and reasoning
level. Choose **Bring back** while the parent thread is idle to feed what you learned into your
next message there.

## Snooze until later

Choose **Snooze** from a thread's menu (or **Snooze → Custom…** to pick a date, time, or duration)
to hide a thread until later, or **Wake thread** to bring it back early. A snoozed thread keeps
working in the background and wakes early if it needs an approval, asks a question, fails, or
receives a new message.
