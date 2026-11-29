// WPS Citation — shared helpers. Loaded first by bootstrap.js; every other
// module hangs off the WPS global (same shape as dsh-in-zotero's DSH.*).

var WPS = {};

WPS.Util = (() => {
	/** Portable logger: Zotero.debug with a fixed prefix (stderr-friendly). */
	function log(...parts) {
		const line = parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ');
		try {
			Zotero.debug(`WPS-Citation: ${line}`);
		}
		catch (e) { /* Zotero not up yet */ }
	}

	/** Home directory of the current OS user (Services.dirsvc "Home"). */
	function homeDir() {
		if (typeof PathUtils?.homeDir === 'string') return PathUtils.homeDir;
		return Services.dirsvc.get('Home', Components.interfaces.nsIFile).path;
	}

	/** Absolute-path join; splits slash-bearing segments (PathUtils.join rejects
	 * components that contain separators, e.g. 'js/config.js'). Rethrows with the
	 * segment list attached — PathUtils' bare NS_ERROR_FILE_UNRECOGNIZED_PATH
	 * says nothing about WHICH component it refused.
	 *
	 * POSIX absolute paths must NOT be handed to PathUtils.join as bare
	 * components: the split below strips the leading '/', and join would
	 * silently return a RELATIVE path ('/home/chief/.zotero/…' became
	 * 'home/chief/.zotero/…' resolved against the CWD — dsh-in-zotero 0.1.34
	 * Linux bring-up; macOS has the same bug, Windows never noticed because
	 * its absolute paths are single backslash segments that survive the
	 * split intact). Re-anchor those by hand; Windows/macOS drive or UNC
	 * leads keep using PathUtils.join. */
	function joinPath(...parts) {
		const list = parts.map((p) => String(p)).filter((p) => p !== '');
		const segments = [];
		for (const part of list) {
			for (const segment of part.split('/')) {
				if (segment !== '') segments.push(segment);
			}
		}
		try {
			if (list[0]?.startsWith('/')) return '/' + segments.join('/');
			return PathUtils.join(...segments);
		}
		catch (e) {
			throw new Error(`joinPath failed (${e?.message ?? e}): ${JSON.stringify(segments)}`);
		}
	}

	async function pathExists(path) {
		try {
			return await IOUtils.exists(path);
		}
		catch (e) {
			return false;
		}
	}

	async function readTextFile(path) {
		return IOUtils.readUTF8(path);
	}

	async function writeTextFile(path, text) {
		await IOUtils.makeDirectory(PathUtils.parent(path), { createAncestors: true });
		await IOUtils.writeUTF8(path, text);
	}

	// ---------------------------------------------------------------- prefs
	//
	// Typed pref helpers over extensions.zotero.wps-citation.* (defaults for
	// the documented ones live in prefs.js). Large integers (ms epochs) are
	// stored as STRINGS — nsIPrefBranch.setIntPref is int32 and Date.now()
	// would silently wrap.
	//
	// Gecko trap to keep in mind: writing a value EQUAL to the declared
	// default clears the user value (Gecko dedup) — harmless for a read,
	// but never implement a "migrate old value" step that only checks
	// "read something" without consuming the source (dsh-in-zotero pit 23).

	const PREF_ROOT = 'extensions.zotero.wps-citation.';

	function prefGet(name, fallback = undefined) {
		try {
			const branch = Services.prefs.getBranch(PREF_ROOT);
			switch (branch.getPrefType(name)) {
				case branch.PREF_BOOL: return branch.getBoolPref(name);
				case branch.PREF_INT: return branch.getIntPref(name);
				case branch.PREF_STRING: return branch.getStringPref(name);
				default: return fallback;
			}
		}
		catch (e) {
			return fallback;
		}
	}

	function prefSet(name, value) {
		try {
			const branch = Services.prefs.getBranch(PREF_ROOT);
			if (typeof value === 'boolean') branch.setBoolPref(name, value);
			else if (typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) < 2 ** 31) branch.setIntPref(name, value);
			else branch.setStringPref(name, String(value));
		}
		catch (e) {
			log(`prefSet ${name} failed`, e?.message ?? e);
		}
	}

	/** Progress toast helper (release toasts, update flow). Returns
	 * { update(text), done(text), error(text) } — a no-op object when the
	 * progress window is unavailable. */
	function toast(headline, line, opts = {}) {
		try {
			const pw = new Zotero.ProgressWindow({ closeOnClick: true });
			pw.changeHeadline(headline);
			if (line) pw.addLines(line);
			pw.show();
			let generation = 0;
			const arm = (ms) => {
				const gen = ++generation;
				pw.startCloseTimer(ms);
				void Zotero.Promise.delay(ms + 500).then(() => {
					if (generation !== gen) return;
					try { pw.close(); } catch (e) { /* already closed */ }
				});
			};
			arm(opts.ms || 8000);
			return {
				update(text) {
					try { pw.addLines(text); } catch (e) { /* closed */ }
					arm(90_000); // progress may legitimately go quiet for a while
				},
				done(text) {
					try { pw.addLines(text || '完成'); } catch (e) { /* closed */ }
					arm(3500);
				},
				error(text) {
					try { pw.addDescription(String(text)); } catch (e) { /* closed */ }
					arm(10_000);
				},
			};
		}
		catch (e) {
			log('toast failed', e);
			return { update() {}, done() {}, error() {} };
		}
	}

	return { log, homeDir, joinPath, pathExists, readTextFile, writeTextFile, prefGet, prefSet, toast };
})();
