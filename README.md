# ClearURLs Userscript

A userscript version of the [ClearURLs](https://github.com/ClearURLs/Addon) browser extension.
It removes tracking parts from URLs, for example `utm_source`, `fbclid` or Amazon's `ref=` and `qid=`.

## Install

1. Install a userscript manager.
2. Open this link and click "Install":
   **[clearurls.user.js](https://raw.githubusercontent.com/Bush-cat/ClearURLs-userscript/main/clearurls.user.js)**

### Important for Chrome, Brave and other Chromium browsers

Userscript managers only work if you allow them to run userscripts:

- Open `chrome://extensions` and turn on **Developer mode** (top right).
- On newer versions, also open **Details** of your userscript manager and turn on **Allow User Scripts**.

I did not test this on Firefox Browsers because you can just use the official Extension.

### Check that it works

Open any website, press `F12` and go to **Console**. You should see:

```
[ClearURLs] userscript active with 206 rule providers
```

The number may be different.

## What it does

- Cleans the page address when a page opens and when the site changes it.
- Cleans links when you hover, click or right-click them, so you copy, open and bookmark clean links.
- Cleans background requests made by the page (fetch / XHR).
- Skips redirect pages, for example Google's `/url?q=...`.
- Blocks known tracking domains (you can turn this off).
- Blocks link tracking pings.

Settings are in your userscript manager's menu.

## Rules

The script uses the official ClearURLs rules. It checks for new rules once a day and only uses them if they match the official hash.

## Limits compared to the extension

A userscript cannot control the browser's network the way an extension can.
So images, scripts and other files loaded by a page are not cleaned.
If you paste a tracking link into the address bar, the first request still contains the tracking parts. The address is cleaned right after.

Not included: statistics, badge counter, log and ETag filtering.

If you can use the real extension, use that.

## Credits

All the cleaning logic and rules come from **[ClearURLs](https://github.com/ClearURLs/Addon)** by **Kevin Röbert** and contributors.
This project only turns it into a userscript. Please support the original project.

The rules are from [ClearURLs/Rules](https://github.com/ClearURLs/Rules).
