/* WPS Citation bootstrap — standard Zotero 7+ bootstrapped-plugin shape
 * (modeled on Zotero's official make-it-red sample).
 *
 * Registers chrome://wps-citation/content/ and loads the plugin body into a
 * sandboxed sub-script context, then forwards shutdown.
 */

var chromeHandle;

function install(data, reason) {}

async function startup({ id, version, resourceURI, rootURI }, reason) {
	await Zotero.initializationPromise;

	// String 'rootURI' introduced in Zotero 7
	if (!rootURI) {
		rootURI = resourceURI.spec;
	}

	var aomStartup = Components.classes[
		"@mozilla.org/addons/addon-manager-startup;1"
	].getService(Components.interfaces.amIAddonManagerStartup);
	var manifestURI = Services.io.newURI(rootURI + "manifest.json");
	chromeHandle = aomStartup.registerChrome(manifestURI, [
		["content", "wps-citation", rootURI + "content/"],
	]);

	// Global variables for plugin code.
	const ctx = {
		rootURI,
		ID: id,
		VERSION: version,
	};
	ctx._globalThis = ctx;
	ctx.ctx = ctx; // subscripts see the target's properties as globals, not the binding

	// Load modules in dependency order into the shared plugin scope.
	const scripts = [
		'content/scripts/util.js',
		'content/scripts/wps.js',
		'content/scripts/update.js',
		'content/scripts/focus.js',
		'content/scripts/index.js',
	];
	for (const script of scripts) {
		Services.scriptloader.loadSubScript(`chrome://wps-citation/${script}`, ctx);
	}
	Zotero.WPSCitation.hooks.onStartup();
}

function shutdown({ id, version, resourceURI, rootURI }, reason) {
	if (reason === APP_SHUTDOWN) {
		return;
	}

	if (typeof Zotero === "undefined") {
		Zotero = Components.classes[
			"@zotero.org/Zotero;1"
		].getService(Components.interfaces.nsISupports).wrappedJSObject;
	}
	Zotero.WPSCitation?.hooks.onShutdown();

	Cc["@mozilla.org/intl/stringbundle;1"]
		.getService(Components.interfaces.nsIStringBundleService)
		.flushBundles();

	for (const script of [
		'content/scripts/index.js',
		'content/scripts/focus.js',
		'content/scripts/update.js',
		'content/scripts/wps.js',
		'content/scripts/util.js',
	]) {
		Services.scriptloader.unload(`chrome://wps-citation/${script}`);
	}

	if (chromeHandle) {
		chromeHandle.destruct();
		chromeHandle = null;
	}
}
