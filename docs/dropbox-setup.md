# Dropbox backup integration: maintainer setup

FloCafe can optionally place database backups in a store owner's Dropbox App Folder. The feature is
off until a maintainer supplies an app key and an authorized owner connects Dropbox from
**Settings > Backup & Data**.

Backups are full SQLite database copies and are not client-side encrypted. They can contain customer
and staff data. Dropbox protects the files according to the connected account's security settings;
FloCafe's Master PIN is not a portable encryption key.

## Create the Dropbox app

1. Open the [Dropbox App Console](https://www.dropbox.com/developers/apps) and create an app.
2. Choose **Scoped access** and **App folder**. Do not choose Full Dropbox access.
3. On **Permissions**, enable `account_info.read`, `files.content.read`, `files.content.write`, and
   `files.metadata.read`, then submit the changes.
4. Keep refresh tokens enabled. FloCafe requests offline access with OAuth 2.0 PKCE so scheduled
   backups can run while the app is open.
5. Copy the app key. Do not add an app secret: a desktop application cannot keep one confidential.

6. Under **OAuth 2 > Redirect URIs**, add `http://localhost:53134/oauth2callback`. Dropbox accepts
   only an exactly registered URI, so FloCafe always listens on loopback port `53134` (`127.0.0.1`,
   plus a best-effort `::1` listener when IPv6 loopback is available).

## Configure the build

Set the app key in the build or runtime environment. A build writes it to
`dist/dropbox-client.json`; release builds read the `DROPBOX_APP_KEY` repository secret.

```bash
DROPBOX_APP_KEY=your-dropbox-app-key
```

For local development, export the variable before building or starting FloCafe. Never commit the
app key. With no key, the UI reports that Dropbox is unavailable and no Dropbox request is made.

## Security and data lifecycle

- OAuth uses PKCE S256 and a random state value checked in constant time.
- Tokens are encrypted in `userData/dropbox/tokens.enc` with Electron `safeStorage`; connection is
  refused when secure storage is unavailable.
- The App Folder boundary means the token cannot browse the rest of the account.
- Disconnect asks Dropbox to revoke the token and clears its local copy. If Dropbox is unreachable
  or revocation fails, disconnect still succeeds locally and logs the failure; the owner can revoke
  the app's access directly in Dropbox account settings if required.
- Restore, database replacement, Offline mode, and Demo mode invalidate or stop provider work.
- Each database upload has a SHA-256 manifest. Restore verifies the byte count, digest, schema, and
  application version before replacing the database.

Automatic retention deletes only automatic FloCafe backups beyond the configured count. Manual
backups remain until the owner deletes them.
