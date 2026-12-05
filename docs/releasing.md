# Making a release (for the maintainer)

Each release is a **version tag** (`v1.1.0`) plus a **GitHub Release** whose text comes from `CHANGELOG.md`.

0. **Run the checks:** `npm test`, `npm run lint` and `npm run format:check` (GitHub also runs them on every push).
1. **Update the version** in `package.json` (`"version": "1.1.0"`). It's shown in Settings > Status.
2. **Write the changelog entry** at the top of `CHANGELOG.md`: the version, the date, **Upgrade notes** (anything people must change), then Added / Changed / Fixed.
3. **Commit** the release (GitHub Desktop: summary `Release 1.1.0`), then **Push origin**.
4. **Tag it.** In GitHub Desktop: **History** tab, right-click the release commit, **Create Tag…**, name it `v1.1.0`, then **Push origin** again (the button now says it will push the tag too).

   Or on the command line: `git tag v1.1.0 && git push origin v1.1.0`.
5. **Publish the Release** on github.com: the repository's **Releases** (right-hand side) > **Draft a new release** > choose the tag `v1.1.0` > title `VHS Time 1.1.0` > paste that version's section of `CHANGELOG.md` into the description > **Publish release**.

GitHub attaches the source code as `.zip` and `.tar.gz` to every release, so people can download a version without Git.

**Version numbers:** 1.1.**1** for fixes only, 1.**2**.0 for new features that keep working with existing setups, **2**.0.0 if people must change something to keep it working.

**Releasing two versions at once** (say 1.1.0 was never pushed, and 1.1.1 is ready too): you only need the newest tag. Push everything, tag `v1.1.1`, and paste both changelog sections into its release, newest first.
