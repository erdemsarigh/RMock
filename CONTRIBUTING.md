# Contributing

Thanks for taking a look. For anything bigger than a small fix, please open an issue first so we can agree on the approach.

Set the project up as described under [Run it locally](README.md#run-it-locally). [docs/development.md](docs/development.md) explains the layout.

Before you open a pull request:

```sh
npm run typecheck
npm test
npm run e2e    # needs the three dev commands running
```

- The end-to-end check signs in several times. Wait a minute between runs, or the sign-in limit stops it.
- The dashboard is in English and Turkish. Write texts as `t("English", "Türkçe")`. If you do not know Turkish, repeat the English text and say so in the pull request.
- New rule behavior needs a test in `packages/engine/test`.

Report security problems privately, as described in [SECURITY.md](SECURITY.md).
