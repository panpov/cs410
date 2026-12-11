# Handoff

This file covers how to release a new Firefox and Chrome version of the extension, how to install the signed build, where the database lives, and where the dashboard lives.

## 1. Build the Firefox package

From the `ai-tracker/` folder:

```bash
npm install
npm run zip:firefox
```

This writes the package to `ai-tracker/.output/`. The file name ends in `-firefox.zip`, for example `wxt-starter-1.5.0-firefox.zip`.

Before each upload, raise the version number. Mozilla rejects a version number it has already received. Change it in both places so they match:

- `ai-tracker/wxt.config.js` → `manifest.version`
- `ai-tracker/package.json` → `version`

Do not change the gecko id (`ai-tracker@campus.edu`) in `wxt.config.js`. Mozilla uses it to link each upload to the existing add-on listing.

## 2. Sign and upload a new version (Mozilla Add-ons)

1. Go to https://addons.mozilla.org/en-US/developers/ and sign in.
2. Open the extension and click **Edit Product Page**.
3. Click **Upload New Version**.
4. Click **Select a file** and choose the `...-firefox.zip` from `ai-tracker/.output/`.
5. When Mozilla asks whether the extension uses code generators, minifiers, bundlers or template engines, answer **Yes**. WXT bundles and minifies the code with Vite.
6. When asked for source code, upload the `...-sources.zip` with the same version number from `ai-tracker/.output/` (for example `wxt-starter-1.5.0-sources.zip`). `npm run zip:firefox` creates it next to the Firefox zip. If the reviewer asks for build instructions, give them: `npm install` then `npm run zip:firefox`, run in `ai-tracker/`.
7. Follow the remaining prompts to submit. Mozilla validates and signs the upload.

## 3. Install the signed extension

1. Go to https://addons.mozilla.org/en-US/developers/.
2. Open the extension and click **Edit Product Page**.
3. Click **Manage Status & Versions**.
4. Click the version you want.
5. Download the `.xpi` file.
6. Open the `.xpi` in Firefox (drag it into a Firefox window, or go to `about:addons` → gear icon → **Install Add-on From File...**).

## Build the Chrome package

From the `ai-tracker/` folder:

```bash
npm install
npm run zip:chrome
```

## 4. Database (Firebase Realtime Database)

Console link:
https://console.firebase.google.com/project/ai-traffic-app-d5404/database/ai-traffic-app-d5404-default-rtdb/data

You need to be added to the `ai-traffic-app-d5404` Firebase project to open it. Ask the current project owner to add your Google account under **Project settings → Users and permissions**.

## 5. Dashboard

The dashboard is on the `gh-pages` branch of this repository (https://github.com/panpov/cs410), served by GitHub Pages. It contains:

- `index.html`
- `dashboard.js`, `dashboard.css`
- `firebase-source.js`: reads data from the Firebase database
- `stats-lib.js`
- `favicon.svg`

To update it:

```bash
git checkout gh-pages
# edit files
git commit -am "Update dashboard"
git push origin gh-pages
```

GitHub Pages republishes the site a minute or two after the push.
