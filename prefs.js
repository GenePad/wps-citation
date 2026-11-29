// Default preferences for WPS Citation.
// The branch is `extensions.zotero.wps-citation.*` (Zotero prefixes prefs.js
// entries with extensions.zotero. — matching how other plugins ship defaults).

// Weekly GitHub-release update check with automatic download + install
// (CDN mirrors as download fallback). Timestamp of the last check is kept
// in lastUpdateCheck (ms epoch, internal; stored as a string — setIntPref
// is int32 and Date.now() would silently wrap).
pref("extensions.zotero.wps-citation.autoUpdate", true);
pref("extensions.zotero.wps-citation.lastUpdateCheck", 0);

// Startup auto-install of the WPS add-in: detect WPS on every Zotero start
// and install/repair the jsaddons payload without user action. uninstall()
// turns this OFF (an explicit uninstall must stick), install() turns it back
// ON — the settings pane's reinstall button is the "undo my uninstall".
pref("extensions.zotero.wps-citation.autoInstall", true);

// The pairing token shared with the installed WPS add-in has NO default
// here: it is generated once on first use and lives on the user branch
// (extensions.zotero.wps-citation.token, 40 random chars). A declared
// default would risk Gecko's "user value equal to default is cleared"
// dedup playing games with it.
