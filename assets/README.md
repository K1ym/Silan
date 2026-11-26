# Brand assets

Silan's brand icons and platform artwork live under [`assets/silan/`](./silan/).

- `assets/silan/platform/{dev,nightly,prod}/` contains the generated web, desktop, and launcher icons for each release channel.
- `assets/icon.svg` is the base vector mark retained for managed project folder defaults.

Run `vp run silan:assets:sync` from the repository root to synchronize generated Silan brand assets into `apps/web/public` and `apps/desktop/resources`, and `vp run silan:assets:check` to verify they are up to date.
