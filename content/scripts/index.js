// WPS Citation — plugin body. Startup/shutdown hooks, the Zotero-facing API
// consumed by the settings pane (Zotero.WPSCitation.wpsStatus/wpsFix/
// wpsUninstall), and the preference-pane registration.

const PREFS_PANE_ID = 'wps-citation-pane';

function log(...parts) {
	WPS.Util.log(...parts);
}

function registerPrefsPaneOnce() {
	try {
		if (typeof Zotero.PreferencePanes?.register !== 'function') return false;
		Zotero.PreferencePanes.register({
			id: PREFS_PANE_ID,
			pluginID: ctx.ID,
			src: ctx.rootURI + 'content/prefsPane.xhtml',
			scripts: [ctx.rootURI + 'content/prefsPane.js'],
			label: 'WPS 文字引用',
			defaultXUL: true, // fragment uses bare XUL (html: prefix for HTML)
		});
		log('preference pane registered');
		return true;
	}
	catch (e) {
		log('preference pane register failed', e?.message ?? String(e), (e?.stack ?? '').slice(0, 400));
		return true; // it exists but refused us — retrying won't help
	}
}

/** Zotero.PreferencePanes may not exist yet at plugin startup — try + poll
 * (an inline <script> in the pane fragment never executes, so the behaviour
 * script must come in through the register call's `scripts` option). */
async function ensurePrefsPane() {
	for (let tries = 0; tries < 20; tries++) {
		if (registerPrefsPaneOnce()) return;
		await Zotero.Promise.delay(3000);
	}
	log('preference pane never became available');
}

Zotero.WPSCitation = {
	/** 本插件版本（设置面板「插件更新」分组显示用）。 */
	version() {
		return ctx.VERSION;
	},
	/** Check GitHub for a newer release; opts.install downloads & installs it.
	 * opts.forceVersion fakes the installed version (debug/testing). */
	checkUpdate(opts = {}) {
		return WPS.Update.check(opts);
	},
	/** WPS 文字引用加载项的状态（设置面板「WPS 文字引用」分组的状态行）。 */
	wpsStatus() {
		return WPS.Core.status();
	},
	/** 一键修复：安装/更新加载项文件、重写登记；内容已正确时不动任何文件。 */
	wpsFix() {
		return WPS.Core.install();
	},
	/** 卸载 WPS 文字引用加载项。 */
	wpsUninstall() {
		return WPS.Core.uninstall();
	},
	hooks: {
		onStartup() {
			log('starting', ctx.VERSION);

			// Bridge endpoints must exist before any WPS window loads the add-in.
			try {
				WPS.Core.register();
			}
			catch (e) {
				log('bridge register failed', e);
			}
			// Materialize the pairing token right away (pref write, once) so the
			// first install already finds it — and so the value is visible in
			// prefs.js for diagnostics.
			try {
				WPS.Core.token();
			}
			catch (e) {
				log('token init failed', e);
			}

			// The pane registers late-past-boot so it never fights Zotero's own
			// PreferencePanes initialization.
			Zotero.Promise.delay(5000).then(() => ensurePrefsPane()).catch(() => {});

			// HTTP self-heal (WPS.Core.ensureHttpServing): when Zotero's HTTP
			// server failed to come up — its port taken by another process (WSL
			// mirrored networking, a second Zotero instance, other software) —
			// move it to a free port in the official 23119-23131 range so the
			// add-in's scan always finds us. Silent no-op when serving fine.
			Zotero.Promise.delay(5000).then(async () => {
				try {
					await WPS.Core.ensureHttpServing();
				}
				catch (e) {
					log('http self-heal failed', e?.message ?? e);
				}
			}).catch(() => {});

			// Startup auto-install: detect WPS and install/repair the add-in
			// without any user action (the whole point of the plugin). Silent
			// no-op when healthy / no WPS / user uninstalled (autoInstall pref);
			// a real install toasts once — restart WPS and trust the add-in.
			Zotero.Promise.delay(8000).then(async () => {
				try {
					const r = await WPS.Core.ensureInstalled();
					if (r?.changed) {
						if (r.ok) WPS.Util.toast('WPS Citation', `${r.message} 重启 WPS 后生效。`);
						else log('auto-install not fully healthy', (r.issues ?? []).join('；'));
					}
					else if (r && r.ok === false) {
						log('auto-install left issues unfixed', (r.issues ?? []).join('；'), r.message ?? '');
					}
				}
				catch (e) {
					log('auto-install failed', e?.message ?? e);
				}
			}).catch(() => {});

			// Weekly update check (GitHub releases; CDN download fallback).
			try {
				WPS.Update.register();
			}
			catch (e) {
				log('update checker register failed', e);
			}

			// Force integration dialogs (doc prefs / citation) above WPS on Windows.
			try {
				WPS.Focus.register();
			}
			catch (e) {
				log('focus register failed', e);
			}
		},

		onShutdown() {
			try { WPS.Core.unregister(); } catch (e) { /* best effort */ }
			try { WPS.Focus.unregister(); } catch (e) { /* best effort */ }
			delete Zotero.WPSCitation;
		},
	},
};
