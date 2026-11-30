# Prompt links

A prompt link opens Silan with a draft prompt ready to review and send.

A link never executes anything automatically—it opens a draft in the composer using your own permission mode, branch, and worktree defaults.

## Make a link

Open the command palette and choose **Copy prompt link** (or **Copy prompt link with repo and model** when the project has a GitHub remote). You can also construct a `silan://` link directly:

```text
silan://new?prompt=Summarize%20recent%20changes
silan://new?prompt=Fix%20the%20build&repo=owner/name&provider=codex&model=gpt-5.5
silan://new?pr=owner/name/123&prompt=Fix%20the%20failing%20check
```

| Parameter  | Meaning                                                                       |
| ---------- | ----------------------------------------------------------------------------- |
| `prompt`   | The prompt. Required, except on pull request links. At most 8,000 characters. |
| `repo`     | A GitHub repository, as `owner/name` or its URL.                              |
| `provider` | A provider such as `codex` or `claude`.                                       |
| `model`    | A model of that provider, by its id or name.                                  |
| `pr`       | A GitHub pull request, as `owner/name/123` or its URL.                        |

URL-encode parameter values (for example with `encodeURIComponent`).

## Open a link

- **No `repo`**: opens a draft without a project on your current environment.
- **`repo`**: opens in your most recently used project for that repository, or offers **Clone** / **Use without project**.
- **`provider` and `model`**: used when configured on that environment; otherwise your default model applies.
- **`pr`**: opens the thread linked to that pull request, or prepares a draft for a new worktree on the PR branch after you confirm.

Silan strips invisible zero-width and hidden tag characters from incoming prompt links and warns when hidden characters were removed.
