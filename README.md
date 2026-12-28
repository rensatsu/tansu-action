# Tansu action

Publishes Windows, Android, Linux, macOS and other builds to a [Tansu](https://tansu.rensatsu.com) catalog. It signs in with GitHub's OIDC, so no API keys are needed.

## Use

A Tansu admin has to create the app and link its GitHub repo first.

```yaml
permissions:
  contents: read
  id-token: write

steps:
  # ...build steps...
  - uses: rensatsu/tansu-action@master
    with:
      app: my-app
      platform: windows
      version: 1.4.${{ github.run_number }}
      files: dist/*.zip
      installer: inno
```

Android needs less, because the version, package name, `versionCode` and certificate are read from the APK:

```yaml
  - uses: rensatsu/tansu-action@master
    with:
      app: my-app
      platform: android
      files: app/build/outputs/apk/release/*.apk
```

| Input | Notes |
|---|---|
| `app`, `platform`, `files` | Required. `files` takes one path or glob per line. Prefix a line with `arm64=` and so on if the name doesn't say. |
| `platform` | `windows`, `android`, `linux`, `macos`, or `other` for plugins and the like. Only Windows builds appear in winget. |
| `version` | Must be higher than the last one. Optional on Android. |
| `installer` | Required on Windows: `inno`, `nsis`, `msi`, `wix`, `burn`, `portable`, or `none` to skip winget. |
| `nested-file` | The program inside the zip, if it holds more than one `.exe` or `.msi`. |
| `product-code` | `{APP-GUID}_is1` for Inno Setup. Lets winget recognize copies installed by hand. |
| `command` | Command name for portable apps. |
| `changelog` | Plain text, passed to winget as release notes. Not shown on the site. Defaults to the commit message. |
| `server` | Defaults to `https://tansu.rensatsu.com`. |

- winget can't install `.tar` files. Use `.zip`, or upload the installer as is.
- Workflows triggered by pull requests can't upload.
- Android updates need the same signing key and a higher `versionCode`. Uploads that break either are rejected.

## Develop

Needs Node 24. There are no dependencies to install.

```bash
node --test
```
