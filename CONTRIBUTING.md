# Contributing

This guide is for maintainers of this package. See the [README](./README.md#developer-setup) to set up the repository.

## Updating Biome

Our configs target a specific Biome version, through the `$schema` URL in each config file and the `@biomejs/biome` peer dependency. When a new Biome version is out, follow these steps to update them.

### 1. Find out what changed

Run the schema diff script:

```sh
npm run diff-schemas
```

By default, it compares the schema of the version set in `biome.json` with the latest version published on npm. You can also pass the versions to compare explicitly:

```sh
npm run diff-schemas -- 2.6.3 2.6.10
```

The report has three sections:

- **Rules used in our configs**: rules that no longer exist in the group we set them in, because they were moved (usually promoted out of `nursery`), renamed or removed. The script exits with an error if there's any.
- **Rule changes**: the rules added, moved or removed in each group, with a short description.
- **Configuration option changes**: the config options added or removed (like `markdown.parser.frontmatter`), rules excluded.

The schema doesn't tell everything, so also read the [Biome changelog](https://biomejs.dev/internals/changelog/) from the current version up to the target one. Look for:

- rules we use whose behavior, options or default severity changed;
- rules that became recommended or stopped being recommended;
- new rules or options worth adding to our configs (each rule has a documentation page at `https://biomejs.dev/linter/rules/<rule-name>`);
- changes in language support (new Markdown rules, formatter changes, etc.).

### 2. Update the version

- Update the `$schema` URL in `biome.json`, `biome.app.json` and `biome.lib.json`.
- Update the minimum version of the `@biomejs/biome` peer dependency in `package.json`.
- Run `npm install`, then check that `npx biome --version` gives the target version.

### 3. Update the rules

- Move the rules reported in the "Rules used in our configs" section to their new group, or replace them if they were renamed. `npx biome migrate --write` can do part of this work, but review its changes.
- Add the new rules and options you want to enable. Choose the severity carefully: `error` breaks the CI of the projects that use these configs, while `warn` and `info` don't.

> Note: the `recommended` preset never enables `nursery` rules, even the ones flagged as recommended in their documentation. A `nursery` rule must be set explicitly to be enabled. When it's promoted to another group, its entry can be removed if it's recommended and its default severity is the one we want.

### 4. Test the configs

- Run `npm run validate` to make sure the config files are valid JSON.
- Run `npx biome check .` to check the files of this repository with the new config.
- Test the configs in a real project. Run `npm pack` to build the package archive, then install it in the project with `npm i -D <path-to-archive>`, and run `npx biome check .` there. Make sure to test the `biome.app.json` and `biome.lib.json` variants too.

> Note: if you copy the config files in a project instead of installing the package, put them in a folder ignored by Git (like `node_modules`). Otherwise Biome reports a nested root configuration, since `biome.json` doesn't set `root` to `false`.

### 5. Commit and release

Releases are automated with `semantic-release`, which picks the next version number from the commit messages (see [Conventional Commits](https://www.conventionalcommits.org/v1.0.0/)):

- use `feat: migrate to Biome x.y.z` for a version update, since raising the minimum Biome version and enabling new rules can affect the projects that use these configs;
- add a `BREAKING CHANGE:` footer for a new major version of Biome, or for changes that require projects to update their own config.

`CHANGELOG.md` is updated automatically on release: don't edit it manually.
