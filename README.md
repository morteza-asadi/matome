# Matome

Matome (まとめ, "gathering things together") is a Chrome side panel that organizes open tabs into named, colored groups.

## Load in Chrome

1. Open `chrome://extensions` in desktop Chrome 114 or later.
2. Turn on **Developer mode** and click **Load unpacked**.
3. Choose this project's `extension` folder. Click **Matome** in the extensions menu to open its side panel.

## How it works

A **group** has a name and a color. Its open tabs live in a matching Chrome tab group. The extension stores your groups, your rules, and a short automatic history of your tab groups in the Chrome profile. Nothing is sent anywhere.

1. In **Groups**, create a group and pick a color.
2. In **Rules**, create a rule and choose a destination group. Under **Domain and subdomains**, put `github.com` and `gitlab.com` on separate lines to send both sites to the same group. For a specific repository, use **URL starts with** and a prefix such as `https://github.com/example/project/`. Any line in a rule can match, and the first matching rule wins. A pasted address such as `https://github.com/` is read as its domain. The play button on a rule groups this window's loose tabs that the rule matches right now, with Undo.
3. In **Open tabs**, use **View** to choose how the list is arranged. **Default** shows your tabs in the Chrome groups they are already in. **Rules** lists loose tabs under the group whose rule matches them. **Site** lists tabs by website. These views only rearrange the panel and never create, move, or change Chrome tab groups.
4. Select tabs and choose **Move to group**. This is the only way tabs are moved into a Chrome tab group. When your rules agree on one group for the selected tabs, that group is already chosen in the list and marked "matches a rule". Pinned tabs are skipped. **Ungroup** takes the selected tabs out of their Chrome groups. **Undo** appears for a few seconds after a move or removal and puts the tabs back where they were, recreating a group that disappeared because the tab was its last one.

Click any group header in **Open tabs** to collapse it, or use the collapse button. Each header has icons to **Copy** links, **Close** tabs, and **Bookmark** pages, with a checklist for close and bookmark. **Bookmark** requests Chrome bookmark access when you confirm and puts links in the **Matome** bookmark folder. **Copy** puts a plain list of links, one per line, on the clipboard. It is also available for every open tab (top right of **Open tabs**) and for the selected tabs (**Copy links** in the selection bar). Search matches open tab titles, sites, and URLs.

**History** remembers your groups without any Save button. A few seconds after tabs or groups change, the extension records the groups that are open. Groups that disappear are listed under **Recently closed groups**, and your groups from earlier browser sessions are listed under **Last sessions**. Expand an entry to see its pages. **Reopen** brings the pages back into a Chrome group of the same name and color, reusing matching tabs that are already open and skipping pages that are open elsewhere. It keeps the last 20 closed groups and the last 10 sessions, records only the pages inside groups, and never records private windows. **Clear history** forgets everything.

**Housekeeping:** when the same page is open more than once, a layers icon appears next to the copy button in **Open tabs**. It opens a checklist of the extra copies, keeping the pinned or grouped one, and closes only the ones you confirm. **Export backup** in **History** downloads your groups and rules as a file, and **Import backup** adds them back, skipping groups and rules you already have.

With more than one window open, **Open tabs** has a **This window / All windows** switch. Tabs from other windows carry a window icon and can be opened from the panel, and can be selected like any other tab. **Move** can send them into a group in this window, or to another or a new window, and warns when a window would close. The duplicates button follows the switch: with **All windows** it compares pages across every window, keeps this window's copy by default, warns when a window would close, and offers **Undo**. Search always covers every window.

A Chrome group you made yourself shows a **Save** button in **Open tabs**. It adds that group to **Groups** with the same name and color, without moving any tabs. When a group of that name already exists, the button reads **Link**.

An open tab is part of one Chrome group at a time. The link between a group and its Chrome tab group lasts for the current browser session and resets on extension reload. The extension supports HTTP and HTTPS pages in regular Chrome windows.

Chrome exposes the native [tabs](https://developer.chrome.com/docs/extensions/reference/api/tabs), [tab groups](https://developer.chrome.com/docs/extensions/reference/api/tabGroups), and [side panel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) interfaces used here.

## Development

```
npm test
```

Load the `extension/` folder from `chrome://extensions` with Developer mode on.

Commits follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `ci:`, `chore:`).

## Releasing

1. Bump `version` in `extension/manifest.json` and commit it (`chore: release 0.8.5`).
2. Tag and push: `git push && git tag v0.8.5 && git push origin v0.8.5`.
3. The Release workflow checks the tag against the manifest, runs the tests, and attaches `matome-v0.8.5.zip` to a GitHub release.
4. Download the zip and upload it in the Chrome Web Store dashboard under **Package**, then **Submit for review**.

Run the rule and search tests with `node --test tests/*.test.mjs`.
