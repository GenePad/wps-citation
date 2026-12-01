// WPS Citation — Zotero 引用 in WPS 文字（WPS Writer）。
//
// 两件事：
//   1. 安装器：把随 xpi 打包的 WPS JS 加载项（content/wps-addon/）部署到 WPS 的
//      jsaddons 目录并登记。WPS 个人版没有 VBA、装不了 Zotero.dotm，所以这里走
//      WPS 官方的 JS 加载项通道——零 VBA、零联网、零管理员权限。加载项用 Zotero
//      自己的 HTTP 集成协议（agent='http'）对接，写出的文档与 Word 版同构。
//   2. 桥接：加载项页面跑在 WPS 自带的 Chromium 里，Zotero 的 HTTP 服务器会把
//      「浏览器发出的」请求直接掐断且不回 CORS 头，所以加载项只与本插件的
//      /wps-citation/* 端点说话，由这里中转给 Zotero 的集成端点。
//   3. 通道保障：WPS 的 JS 加载项通道（jsapi）本身也可能被关——企业/定制包在
//      安装目录 office6/cfgs/oem.ini 里写了 JsApiPlugin=false，或者用户对「是否
//      信任」弹窗误点「否」（authaddin.json 里 enable=false，WPS 从此静默禁用、
//      不再询问）。安装/修复时一并打开。新版个人版没有这些配置、通道默认开
//      （实测 12.1 个人版的 oem.ini 根本没有 [Support] 段）；该通道在个人版
//      免费可用，不需要会员或专业版。
//
// 部署形态（实测 WPS 12.1 个人版，与官方 wpsjs build --exe 自解压包的写法一致）：
//   Windows: %APPDATA%\Kingsoft\wps\jsaddons\zotero-in-wps_<版本>\{index.html,ribbon.xml,js\…}
//   Linux:   ~/.local/share/Kingsoft/wps/jsaddons\… （同一机制同一格式，实测 WSL
//            Ubuntu 22.04 的 WPS Office 12.1.2；官方 deb 固定装在 /opt/kingsoft/wps-office）
//   公共登记文件（两种平台同名同格式）：
//   <jsaddons>\publish.xml
//     <jsplugins><jsplugin name="zotero-in-wps" type="wps" url="zotero-in-wps_<版本>"
//       version="<版本>" enable="enable_dev" install="null" customDomain=""/></jsplugins>
// WPS 首次加载（以及文件内容变化后）会弹一次「是否信任 / 已被修改，是否继续加载」，
// 这是它自己的安全机制——所以安装器是幂等的：内容没变就不重写任何文件。

WPS.Core = (() => {
	const { log } = WPS.Util;

	const ADDON_NAME = 'zotero-in-wps';
	const ADDON_VERSION = '1.0.0';
	const ADDON_SOURCE = ctx.rootURI + 'content/wps-addon/';
	// 随 xpi 打包、原样复制的加载项文件（改动 wps-addon/ 目录时同步；build-xpi.mjs 会核对）
	const ADDON_FILES = [
		'index.html', 'ribbon.xml', 'dialog.html',
		'js/html.js', 'js/dialog.js', 'js/document.js', 'js/protocol.js', 'js/ribbon.js',
		'images/about.svg', 'images/annotation.svg', 'images/bibliography.svg', 'images/citation.svg',
		'images/help.svg', 'images/note.svg', 'images/prefs.svg', 'images/refresh.svg', 'images/unlink.svg', 'images/zotero.svg',
	];
	const CONFIG_FILE = 'js/config.js'; // 装机时生成（内含配对令牌），不在 ADDON_FILES 里
	const PUBLISH_FILE = 'publish.xml';
	const AUTH_FILE = 'authaddin.json';
	const WPS_EXE_REL = ['office6', 'wps.exe'];
	// 加载项可触发的 Zotero 集成命令（Zotero.Integration.Interface 上的方法名）
	const COMMANDS = ['addEditCitation', 'addEditBibliography', 'addNote', 'addAnnotation', 'setDocPrefs', 'refresh', 'removeCodes'];
	const STALE_MS = 25000; // 加载项每 5s 心跳一次；连续 5 次没消息且 Zotero 没开着自己的窗口 = WPS 已经不在了

	// ---------------------------------------------------------------- 路径与检测

	/** The per-user app-data root holding Kingsoft/wps/jsaddons on this
	 * platform: %APPDATA% on Windows; the XDG data home (~/.local/share) on
	 * Linux — the Linux WPS keeps jsaddons there (same mechanism and publish
	 * format as Windows, measured on WPS 12.1.2 in WSL Ubuntu 22.04);
	 * ~/Library/Application Support on macOS by convention — no real machine
	 * to verify, and detectWps() refuses to promise it either. */
	function appDataDir() {
		if (Zotero.isMac) return WPS.Util.joinPath(WPS.Util.homeDir(), 'Library', 'Application Support');
		if (!Zotero.isWin) {
			try {
				const xdg = Services.env.get('XDG_DATA_HOME');
				if (xdg) return xdg;
			}
			catch (e) { /* env unavailable — fall to the default below */ }
			return WPS.Util.joinPath(WPS.Util.homeDir(), '.local', 'share');
		}
		try {
			const env = Services.env.get('APPDATA');
			if (env) return env;
		}
		catch (e) { /* fall through */ }
		return Services.dirsvc.get('AppRegD', Components.interfaces.nsIFile).path;
	}

	function envDir(name) {
		try {
			return Services.env.get(name) || '';
		}
		catch (e) {
			return '';
		}
	}

	function jsaddonsDir() {
		return WPS.Util.joinPath(appDataDir(), 'Kingsoft', 'wps', 'jsaddons');
	}

	function addonDirName() {
		return `${ADDON_NAME}_${ADDON_VERSION}`;
	}

	function addonDir() {
		return WPS.Util.joinPath(jsaddonsDir(), addonDirName());
	}

	/** 注册表字符串值；键或值不存在返回 ''（readStringValue 对缺失值会抛）。
	 * nsIWindowsRegKey.open() 是 void 方法——原地打开接收者本身，无返回值；
	 * 把它的返回值赋给 key 再用会 TypeError（赋出来是 undefined）。 */
	function regString(root, path, name) {
		const rk = Components.classes['@mozilla.org/windows-registry-key;1']
			.createInstance(Components.interfaces.nsIWindowsRegKey);
		try {
			rk.open(root, path, rk.ACCESS_READ); // void——原地打开 rk 本身
			return String(rk.readStringValue(name) ?? '');
		}
		catch (e) {
			return '';
		}
		finally {
			try { rk.close(); } catch (e) { /* 已关闭 */ }
		}
	}

	function versionValue(version) {
		return String(version || '').split('.').map((part) => Number(part) || 0);
	}

	function newer(a, b) {
		const va = versionValue(a);
		const vb = versionValue(b);
		for (let i = 0; i < Math.max(va.length, vb.length); i++) {
			if ((va[i] || 0) !== (vb[i] || 0)) return (va[i] || 0) > (vb[i] || 0);
		}
		return false;
	}

	/**
	 * 检测 WPS。Windows：注册表 InstallRoot（个人版装在 %LOCALAPPDATA%，企业版
	 * 常在 %ProgramFiles%），找不到再扫常见安装目录；Linux：官方 deb/rpm 固定
	 * 装在 /opt/kingsoft/wps-office（无版本号子目录，二进制 office6/wps）；
	 * macOS：没有实机依据，不做承诺（返回 null，链路优雅降级）。
	 * 返回 { dir, exe, version, origin } 或 null。
	 */
	async function detectWps() {
		if (Zotero.isMac) return null;
		if (!Zotero.isWin) return detectWpsLinux();
		const Ci = Components.interfaces;
		const COMMON = 'Software\\Kingsoft\\Office\\6.0\\Common';
		const candidates = [];
		const push = (dir, version, origin) => {
			if (dir && !candidates.some((c) => c.dir.toLowerCase() === dir.toLowerCase())) candidates.push({ dir, version: version || '', origin });
		};
		for (const [root, path] of [
			[Ci.nsIWindowsRegKey.ROOT_KEY_CURRENT_USER, COMMON],
			[Ci.nsIWindowsRegKey.ROOT_KEY_LOCAL_MACHINE, COMMON],
			[Ci.nsIWindowsRegKey.ROOT_KEY_LOCAL_MACHINE, 'Software\\WOW6432Node\\Kingsoft\\Office\\6.0\\Common'],
		]) {
			push(regString(root, path, 'InstallRoot'), regString(root, path, 'Version'), 'registry');
		}
		// 兜底：安装根目录下通常按版本号分子目录，取最高的那个
		for (const base of [
			WPS.Util.joinPath(envDir('LOCALAPPDATA'), 'Kingsoft', 'WPS Office'),
			WPS.Util.joinPath(envDir('ProgramFiles'), 'WPS Office'),
			WPS.Util.joinPath(envDir('ProgramFiles'), 'Kingsoft', 'WPS Office'),
			WPS.Util.joinPath(envDir('ProgramFiles(x86)'), 'Kingsoft', 'WPS Office'),
		]) {
			if (!base || !(await WPS.Util.pathExists(base))) continue;
			push(base, '', 'default-location');
			let children = [];
			try {
				children = await IOUtils.getChildren(base, { kind: 'directory' });
			}
			catch (e) {
				children = [];
			}
			for (const child of children) {
				const name = PathUtils.filename(child);
				if (/^\d+\.\d+/.test(name)) push(child, name, 'default-location');
			}
		}
		candidates.sort((a, b) => (newer(b.version, a.version) ? 1 : newer(a.version, b.version) ? -1 : 0));
		for (const candidate of candidates) {
			const exe = WPS.Util.joinPath(candidate.dir, ...WPS_EXE_REL);
			if (await WPS.Util.pathExists(exe)) return { ...candidate, exe };
		}
		return null;
	}

	/** Linux 的 WPS 检测：目录探测就够（deb/rpm 布局固定），注册表是 Windows
	 * 专属通道。版本号留空（dpkg 元数据的解析不值得为此引入）。 */
	async function detectWpsLinux() {
		for (const dir of ['/opt/kingsoft/wps-office', '/usr/local/kingsoft/wps-office']) {
			const exe = WPS.Util.joinPath(dir, 'office6', 'wps');
			if (await WPS.Util.pathExists(exe)) return { dir, exe, version: '', origin: 'default-location' };
		}
		return null;
	}

	// ---------------------------------------------------------------- jsapi 开关与信任记录
	//
	// WPS 的 JS 加载项通道有个总开关：安装目录 office6/cfgs/oem.ini 里 [Support]
	// 段的 JsApiPlugin。新版个人版缺省开启（实测 12.1 个人版的 oem.ini 没有
	// [Support] 段），企业/定制包常默认关闭——官方文档的启用办法就是在这个文件
	// 里补 JsApiPlugin = true。只有「明确写了 false」才在启动自动修复时动手；
	// 「有文件但没配置」算未确认，手动修复才补显式 true——不动没坏的配置。
	// 另一道闸是信任记录（jsaddons\authaddin.json）：对「是否信任」弹窗点过
	// 「否」的加载项被标成 enable=false，WPS 从此静默禁用、永不再询问——把它
	// 改回 true 即恢复（论坛与实机的共同结论）。

	function oemIniPath(wps) {
		return WPS.Util.joinPath(wps.dir, 'office6', 'cfgs', 'oem.ini');
	}

	/** 解码 ini 字节：先按 UTF-8 严格解码，失败退回 latin1——latin1 的解码/
	 * 编码是恒等变换，回写时非 ASCII 字节（GBK 注释等）原样保留；我们写入的
	 * 键名键值都是纯 ASCII，与 GBK/ANSI 也兼容。 */
	function decodeIni(bytes) {
		try {
			return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), latin1: false };
		}
		catch (e) {
			let text = '';
			for (const b of bytes) text += String.fromCharCode(b);
			return { text, latin1: true };
		}
	}

	/** decodeIni 的逆：按解码时的形态编码回字节。 */
	function encodeIni(text, latin1) {
		if (!latin1) return new TextEncoder().encode(text);
		const bytes = new Uint8Array(text.length);
		for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
		return bytes;
	}

	/** oem.ini 文本里 [Support] JsApiPlugin 的只读判定。返回
	 * { section, raw, state }；state：'enabled'（true/1）| 'disabled'（写了别的值，
	 * 含空值——宁可错杀去补一个显式 true，也不放过被关掉的通道）| 'absent'
	 * （没有 [Support] 段或段里没有这个键）。注释行（; 或 #）不算配置。 */
	function oemIniJsapiState(text) {
		const lines = String(text ?? '').split(/\r?\n/);
		let start = -1;
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i].trim();
			if (line === '' || /^[;#]/.test(line)) continue;
			if (/^\[support\]$/i.test(line)) { start = i + 1; break; }
		}
		if (start < 0) return { section: false, raw: null, state: 'absent' };
		for (let i = start; i < lines.length; i++) {
			const line = lines[i].trim();
			if (line.startsWith('[')) break; // 下一段开始
			if (line === '' || /^[;#]/.test(line)) continue;
			const match = /^jsapiplugin\s*=\s*(.*)$/i.exec(line);
			if (match) {
				const raw = match[1].trim().replace(/^["']|["']$/g, '').toLowerCase();
				return { section: true, raw, state: raw === 'true' || raw === '1' ? 'enabled' : 'disabled' };
			}
		}
		return { section: true, raw: null, state: 'absent' };
	}

	/** 把 oem.ini 文本改成 [Support] JsApiPlugin = true（官方启用的写法）。其余
	 * 内容原样保留（注释、空行、行尾风格）；键已存在就改值、在段内其他键之后
	 * 插入；没有段就在文件尾追加一段。返回 { text, changed }。 */
	function oemIniEnableJsapi(text) {
		const eol = /\r\n/.test(text) ? '\r\n' : '\n';
		const lines = String(text ?? '').split(/\r?\n/);
		let sec = -1;
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i].trim();
			if (line === '' || /^[;#]/.test(line)) continue;
			if (/^\[support\]$/i.test(line)) { sec = i; break; }
		}
		if (sec >= 0) {
			for (let i = sec + 1; i < lines.length; i++) {
				const line = lines[i].trim();
				if (line.startsWith('[')) break;
				if (line === '' || /^[;#]/.test(line)) continue;
				const match = /^(\s*jsapiplugin\s*=\s*)(.*)$/i.exec(lines[i]);
				if (match) {
					const value = match[2].trim().replace(/^["']|["']$/g, '').toLowerCase();
					if (value === 'true' || value === '1') return { text, changed: false };
					lines[i] = `${match[1]}true`;
					return { text: lines.join(eol), changed: true };
				}
			}
			// 段里没有键：插在该段最后一个非空行之后（段尾的空行留给下一段）
			let end = sec + 1;
			for (let i = sec + 1; i < lines.length; i++) {
				const line = lines[i].trim();
				if (line.startsWith('[')) break;
				if (line !== '') end = i + 1;
			}
			lines.splice(end, 0, 'JsApiPlugin = true');
			return { text: lines.join(eol), changed: true };
		}
		while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
		const base = lines.join(eol);
		return { text: `${base ? base + eol : ''}[Support]${eol}JsApiPlugin = true${eol}`, changed: true };
	}

	async function readOemIni(wps) {
		const path = oemIniPath(wps);
		if (!(await WPS.Util.pathExists(path))) return null;
		try {
			return { path, ...decodeIni(await IOUtils.read(path)) };
		}
		catch (e) {
			return null;
		}
	}

	/** oem.ini 开关的只读体检。state：'enabled' | 'disabled' | 'absent'（有
	 * oem.ini 但没配置）| 'default'（连 oem.ini 都没有——新版个人版的缺省形态）。 */
	async function jsapiStatus(wps) {
		const ini = await readOemIni(wps);
		return { path: oemIniPath(wps), state: ini ? oemIniJsapiState(ini.text).state : 'default' };
	}

	/**
	 * 打开 WPS 的 JS 加载项通道：把安装目录 oem.ini 的 [Support] JsApiPlugin 写成
	 * true。onlyDisabled（启动自动路径）只在明确写了 false 时动文件；手动修复对
	 * 「有文件但没配置」也补上显式 true。写失败（企业版装在 Program Files 需要
	 * 管理员权限）不抛——把错误带回去交给 message/nextSteps。
	 */
	async function enableJsapi(wps, { onlyDisabled = false } = {}) {
		const path = oemIniPath(wps);
		const ini = await readOemIni(wps);
		if (!ini) return { attempted: false, changed: false, state: 'default', path };
		const state = oemIniJsapiState(ini.text);
		if (state.state === 'enabled') return { attempted: false, changed: false, state: 'enabled', path: ini.path };
		if (onlyDisabled && state.state !== 'disabled') return { attempted: false, changed: false, state: state.state, path: ini.path };
		const { text } = oemIniEnableJsapi(ini.text);
		try {
			await IOUtils.write(ini.path, encodeIni(text, ini.latin1));
			log(`jsapi enabled in ${ini.path}`);
			return { attempted: true, changed: true, state: 'enabled', path: ini.path };
		}
		catch (e) {
			log('jsapi enable failed', e?.message ?? e);
			return { attempted: true, changed: false, state: state.state, path: ini.path, error: String(e?.message ?? e) };
		}
	}

	/** 遍历信任记录里本加载项的条目（authaddin.json 结构：{ "wps": { <id>:
	 * { name, enable, … }, namelist } }，值可能加密——只挑解析得出的对象）。 */
	function* authEntries(data, name = ADDON_NAME) {
		for (const section of Object.values(data ?? {})) {
			if (!section || typeof section !== 'object') continue;
			for (const value of Object.values(section)) {
				if (value && typeof value === 'object' && value.name === name) yield value;
			}
		}
	}

	async function readAuthaddin() {
		const path = WPS.Util.joinPath(jsaddonsDir(), AUTH_FILE);
		const text = await readText(path);
		if (!text) return { path, disabled: false };
		try {
			const data = JSON.parse(text);
			return { path, disabled: [...authEntries(data)].some((entry) => entry.enable === false) };
		}
		catch (e) {
			return { path, disabled: false }; // 内容加密/半截：交不出结论，也不瞎猜
		}
	}

	/** 信任记录里 enable=false 的本加载项条目改回 true（就地修改）。返回条数。 */
	function reEnableAuthEntries(data, name = ADDON_NAME) {
		let changed = 0;
		for (const entry of authEntries(data, name)) {
			if (entry.enable === false) {
				entry.enable = true;
				changed += 1;
			}
		}
		return changed;
	}

	async function reEnableAuthaddin() {
		const path = WPS.Util.joinPath(jsaddonsDir(), AUTH_FILE);
		const text = await readText(path);
		if (!text) return 0;
		try {
			const data = JSON.parse(text);
			const fixed = reEnableAuthEntries(data);
			if (fixed) {
				await WPS.Util.writeTextFile(path, JSON.stringify(data, null, 4) + '\n');
				log(`authaddin.json: re-enabled ${ADDON_NAME} (${fixed} entries)`);
			}
			return fixed;
		}
		catch (e) {
			log('authaddin.json re-enable failed', e?.message ?? e);
			return 0;
		}
	}

	/** publish.xml 条目的 enable 属性是不是「禁用」形态（false/0/disable/
	 * disabled）。我们的写法是 enable_dev（开发模式，实测可加载）；用户在 WPS
	 * 的加载项管理器里禁用后可能被改成这些值——那就要重写登记。 */
	function entryDisabled(item) {
		const value = (itemAttribute(item, 'enable') ?? '').trim().toLowerCase();
		return value === 'false' || value === '0' || value === 'disable' || value === 'disabled';
	}

	// ---------------------------------------------------------------- 文件工具

	async function fetchText(url) {
		const response = await fetch(url);
		if (!response.ok) throw new Error(`插件包里缺少 ${url}`);
		return response.text();
	}

	/** 读出目录下全部文件 { 相对路径: 文本 }；目录不存在返回 null。 */
	async function readTree(dir) {
		if (!(await WPS.Util.pathExists(dir))) return null;
		const out = {};
		const walk = async (path, rel) => {
			for (const child of await IOUtils.getChildren(path)) {
				const name = PathUtils.filename(child);
				const childRel = rel ? `${rel}/${name}` : name;
				const stat = await IOUtils.stat(child);
				if (stat.type === 'directory') await walk(child, childRel);
				else {
					try {
						out[childRel] = await IOUtils.readUTF8(child);
					}
					catch (e) {
						out[childRel] = null; // 非 UTF-8：一定与期望内容不同
					}
				}
			}
		};
		await walk(dir, '');
		return out;
	}

	async function listDir(dir) {
		try {
			return await IOUtils.getChildren(dir);
		}
		catch (e) {
			return [];
		}
	}

	async function removeDir(path) {
		if (!(await WPS.Util.pathExists(path))) return;
		// Windows 上刚被占用的句柄可能晚一点才释放，重试几次
		for (let attempt = 0; attempt < 4; attempt++) {
			try {
				await IOUtils.remove(path, { recursive: true, ignoreAbsent: true });
				if (!(await WPS.Util.pathExists(path))) return;
			}
			catch (e) { /* retry */ }
			await Zotero.Promise.delay(500);
		}
	}

	async function readText(path) {
		try {
			return await IOUtils.readUTF8(path);
		}
		catch (e) {
			return '';
		}
	}

	// ---------------------------------------------------------------- publish.xml
	//
	// WPS 的加载项登记表。根元素 <jsplugins> 下是自闭合的 <jsplugin …/>（离线/
	// 在线加载项）和 <jspluginonline …/>（调试模式）。这个文件里没有 Zotero 的
	// DOM 解析器可用（bootstrap 沙箱没有 DOMParser），所以用正则做增删。

	/** 文件里所有自闭合的加载项元素与注释，按原顺序。 */
	function publishItems(text) {
		const items = [];
		const re = /<!--[\s\S]*?-->|<([A-Za-z][\w:-]*)(?=[\s/>])[^>]*?\/>/g;
		for (const match of String(text ?? '').matchAll(re)) {
			if (match[1] && !/^jsplugin/i.test(match[1])) continue; // 只认加载项元素
			items.push(match[0]);
		}
		return items;
	}

	function itemAttribute(item, name) {
		const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(item);
		return match ? match[1] : null;
	}

	function addonElement(version = ADDON_VERSION, name = ADDON_NAME) {
		return `<jsplugin name="${name}" type="wps" url="${name}_${version}" version="${version}" enable="enable_dev" install="null" customDomain=""/>`;
	}

	/** 把 publish.xml 改写成「我们的登记在最前 + 其他加载项的登记原样保留」。 */
	function rewritePublish(text, element, name = ADDON_NAME) {
		const kept = publishItems(text).filter((item) => itemAttribute(item, 'name') !== name);
		const items = element ? [element].concat(kept) : kept;
		return items.length
			? '<jsplugins>\n    ' + items.join('\n    ') + '\n</jsplugins>\n'
			: '<jsplugins>\n</jsplugins>\n';
	}

	function findPublishEntry(text, name = ADDON_NAME) {
		for (const item of publishItems(text)) {
			if (itemAttribute(item, 'name') === name) {
				return { url: itemAttribute(item, 'url'), version: itemAttribute(item, 'version'), raw: item };
			}
		}
		return null;
	}

	// ---------------------------------------------------------------- 安装 / 卸载 / 状态

	/** 加载项 ↔ 本插件之间的配对令牌。首次使用时生成一次并落 pref，之后永不
	 * 变——装好的加载项把它带在 config.js 里，令牌轮换等于每次重启都断配对。 */
	function token() {
		let t = WPS.Util.prefGet('token');
		if (!t) {
			t = Zotero.Utilities.randomString(40, '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ');
			WPS.Util.prefSet('token', t);
		}
		return t;
	}

	function configSource() {
		// port：装机时的实际监听端口，给加载项当发现顺序里的首选提示（跨端口段的
		// 自定义端口也能先试到；Zotero 后来搬家的话加载项还有整段扫描兜底）。
		return '// 由 WPS Citation 插件的安装器（WPS.Core.install）在装机时生成：token 是加载项与 Zotero 桥之间的配对令牌，port 是 Zotero 的通信端口。\n'
			+ `window.ZOTERO_WPS_CONFIG = ${JSON.stringify({ token: token(), port: httpServingPort() ?? httpPrefPort(), addonVersion: ADDON_VERSION, pluginVersion: String(ctx.VERSION) })};\n`;
	}

	/** 加载项目录应当具有的全部文件 { 相对路径: 文本 }。 */
	async function wantedFiles() {
		const want = {};
		for (const rel of ADDON_FILES) want[rel] = await fetchText(ADDON_SOURCE + rel);
		want[CONFIG_FILE] = configSource();
		return want;
	}

	function sameTree(have, want) {
		if (!have) return false;
		const haveKeys = Object.keys(have);
		const wantKeys = Object.keys(want);
		return haveKeys.length === wantKeys.length && wantKeys.every((rel) => have[rel] === want[rel]);
	}

	/** 本插件名下、却不该再存在的目录：旧版本号目录和写了一半的临时目录。 */
	async function staleDirs() {
		const prefix = `${ADDON_NAME}_`;
		const keep = addonDirName();
		const out = [];
		for (const child of await listDir(jsaddonsDir())) {
			const name = PathUtils.filename(child);
			if (name.indexOf(prefix) === 0 && name !== keep) out.push(child);
		}
		return out;
	}

	async function overview() {
		const [wps, have, want, publishText, stale, http] = await Promise.all([
			detectWps(), readTree(addonDir()), wantedFiles(), readText(WPS.Util.joinPath(jsaddonsDir(), PUBLISH_FILE)), staleDirs(), httpBlock(),
		]);
		const entry = findPublishEntry(publishText);
		const filesOk = sameTree(have, want);
		const registered = !!entry && entry.url === addonDirName() && entry.version === ADDON_VERSION && !entryDisabled(entry.raw);
		const [jsapi, auth] = await Promise.all([wps ? jsapiStatus(wps) : Promise.resolve(null), readAuthaddin()]);
		const issues = [];
		if (!wps) issues.push('没有检测到 WPS 文字');
		else {
			if (!have) issues.push('WPS 引用加载项尚未安装');
			else if (!filesOk) issues.push('WPS 引用加载项的文件缺失、被改动或版本过旧');
			if (!registered) issues.push('WPS 的加载项登记（publish.xml）缺失或失效');
			if (jsapi.state === 'disabled') issues.push('WPS 的 JS 加载项通道被关闭（oem.ini 里 JsApiPlugin=false）');
			if (auth.disabled) issues.push('加载项被 WPS 标记为不启用（可能曾对「是否信任」点了「否」）');
		}
		if (stale.length) issues.push('残留着旧版本的加载项目录');
		return {
			ok: true,
			healthy: issues.length === 0,
			issues,
			wps: wps ? { version: wps.version || '', dir: wps.dir } : null,
			addon: { name: ADDON_NAME, version: ADDON_VERSION, dir: addonDir() },
			installed: !!have,
			upToDate: filesOk,
			registered,
			stale: stale.length,
			// jsapi.state：enabled / disabled（要修）/ absent（有 oem.ini 没配置）/
			// default（没有 oem.ini，新版个人版的缺省形态）；没检测到 WPS 时为 null
			jsapi,
			auth: { disabled: auth.disabled },
			// HTTP 服务体检块（决策 9）：{ enabled, prefPort, port, serving, migrated }
			http,
		};
	}

	async function status() {
		return overview();
	}

	/**
	 * 启动自动安装：检测到 WPS 且加载项缺失/被改动/版本过旧时自动装好——
	 * 用户装完本插件重启 Zotero 即完成整个安装，无需进设置。幂等（healthy 时
	 * 什么都不动），WPS 没装时静默跳过。auto 路径下 jsapi 开关只在被明确关闭
	 * （oem.ini 写了 false）时才打开，不碰「没配置」的安装。
	 *
	 * 受 autoInstall pref 把关：uninstall() 把它关掉（否则卸载会在下次启动被
	 * 装回来），install() 把它重新打开——「一键安装」就是「重新安装」。
	 */
	async function ensureInstalled() {
		if (WPS.Util.prefGet('autoInstall', true) === false) return { ok: true, skipped: 'pref' };
		const before = await overview();
		if (!before.wps) return { ok: true, skipped: 'no-wps' };
		if (before.healthy) return { ok: true, skipped: 'healthy' };
		return install({ auto: true });
	}

	/**
	 * 安装 / 修复。文件内容已经正确且登记无误时不动任何文件（WPS 对内容变化会
	 * 重新弹「是否继续加载」，无谓的重写等于每次修复都让用户多点一次）——
	 * jsapi 开关 / 信任记录的问题单独修，不触发文件重写。
	 * @param {{force?: boolean, auto?: boolean}} [options] force 无条件重写文件；
	 *   auto 为启动自动路径：jsapi 只在明确 false 时才写 oem.ini
	 */
	async function install({ force = false, auto = false } = {}) {
		// 手动安装/修复重新开启启动自动安装（uninstall 关掉它）——「一键安装」即「重新安装」
		WPS.Util.prefSet('autoInstall', true);
		const before = await overview();
		if (!before.wps) {
			const hint = Zotero.isMac
				? 'macOS 的 WPS 安装路径尚未实测支持。'
				: Zotero.isWin
					? '请先安装 WPS：https://www.wps.cn ，装好后再点一次修复。'
					: '请先安装 WPS Office（官方 deb/rpm 包，装在 /opt/kingsoft/wps-office），装好后再点一次修复。';
			return {
				ok: false,
				code: 'wps/not-installed',
				healthy: false,
				message: `没有检测到 WPS 文字（WPS Writer）。${hint}`,
				status: before,
			};
		}
		if (!force && before.healthy) {
			return { ...before, changed: false, restartNeeded: false, message: 'WPS 引用加载项状态正常，无需修复。' };
		}
		const notes = [];
		const nextSteps = [];
		// 文件与登记只在确实不对时才重写——jsapi/信任记录的问题不值得让 WPS
		// 重新弹「已被修改，是否继续加载」
		if (force || !before.upToDate || !before.registered || before.stale > 0) {
			const dir = addonDir();
			const tmp = `${dir}.tmp`;
			const want = await wantedFiles();
			// 先写临时目录再换名：写一半的目录不会被 WPS 加载
			await removeDir(tmp);
			for (const [rel, text] of Object.entries(want)) {
				await WPS.Util.writeTextFile(WPS.Util.joinPath(tmp, ...rel.split('/')), text);
			}
			await removeDir(dir);
			// Gecko 140 的 IOUtils 没有 rename；move 到一个尚不存在的路径就是改名。
			// noOverwrite：目录没删干净时宁可报错，也不悄悄盖上去。
			IOUtils.move(tmp, dir, { noOverwrite: true });
			for (const stale of await staleDirs()) await removeDir(stale);
			const publishPath = WPS.Util.joinPath(jsaddonsDir(), PUBLISH_FILE);
			await WPS.Util.writeTextFile(publishPath, rewritePublish(await readText(publishPath), addonElement()));
			notes.push(before.installed ? '已修复 WPS 引用加载项。' : '已为 WPS 文字安装 Zotero 引用加载项。');
		}
		// JS 加载项通道被关（oem.ini）：enableJsapi 自己按 onlyDisabled 取舍
		const jsapi = before.jsapi ? await enableJsapi(before.wps, { onlyDisabled: auto }) : null;
		if (jsapi?.changed) notes.push('已打开 WPS 的 JS 加载项通道（oem.ini）。');
		if (jsapi?.error) {
			nextSteps.push(`自动修改 oem.ini 失败（${jsapi.error}）。手动启用：用记事本打开 ${jsapi.path}，`
				+ '在 [Support] 段加一行 JsApiPlugin = true（没有该段就在文件末尾补一段），保存后重启 WPS。');
		}
			// 信任记录里被禁（误点「否」后 WPS 永不再问、静默不加载）：改回 enable=true
			const authFixed = await reEnableAuthaddin();
			if (authFixed) notes.push('已在 WPS 的信任记录里重新启用本加载项。');
			// 通信体检：桥没在应答（端口被占/服务没起来）就自愈；用户自己关了
			// httpServer 则不动手，给手动指引。与文件重写无关，不需要重启 WPS。
			let httpNote = '';
			if (before.http && !before.http.serving) {
				if (before.http.enabled === false) {
					nextSteps.push('Zotero 的本地通信服务未开启：在「设置 → 高级」里勾选「允许此计算机上的其他程序与 Zotero 通信」，重启 Zotero 后 WPS 里的引用才能工作。');
				}
				else {
					const fix = await ensureHttpServing();
					if (fix?.ok && fix.migrated && fix.migrated.to !== fix.migrated.from) httpNote = `Zotero 的本地通信端口 ${fix.migrated.from} 被占用，已自动迁移到 ${fix.migrated.to}（WPS 里重新点击即可）。`;
					else if (!fix?.ok) httpNote = `${fix?.message ?? 'Zotero 的本地服务没有在监听。'}`;
				}
			}
			const after = await overview();
			log(`wps addon installed: ${addonDir()} (healthy=${after.healthy})`);
			const changed = notes.length > 0 || authFixed > 0;
			return {
				...after,
				ok: after.healthy,
				changed,
				restartNeeded: changed,
				reinstall: before.installed,
				message: (notes.length
					? `${notes.join('')}重启 WPS 后生效。`
					: after.healthy
						? 'WPS 引用加载项状态正常，无需修复。'
						: `修复未完全生效：${after.issues.join('；')}`) + httpNote,
				...(nextSteps.length ? { nextSteps } : {}),
			};
		}

	async function uninstall() {
		// 关掉启动自动安装：不关的话，卸载在下次 Zotero 启动时会被装回来。
		// 「一键安装」/面板开关随时可以重新打开。
		WPS.Util.prefSet('autoInstall', false);
		const dir = addonDir();
		await removeDir(dir);
		for (const stale of await staleDirs()) await removeDir(stale);
		const publishPath = WPS.Util.joinPath(jsaddonsDir(), PUBLISH_FILE);
		if (await WPS.Util.pathExists(publishPath)) {
			await WPS.Util.writeTextFile(publishPath, rewritePublish(await readText(publishPath), null));
		}
		await forgetAuthorization();
		return { ok: true, message: '已卸载 WPS 引用加载项。', status: await overview() };
	}

	/** 从 WPS 的授权记录（authaddin.json）里抹掉本加载项的条目。记录值是 WPS 加密
	 * 存放的，这里只按 name 精确匹配删除，不解释其他内容。 */
	async function forgetAuthorization() {
		const path = WPS.Util.joinPath(jsaddonsDir(), AUTH_FILE);
		const text = await readText(path);
		if (!text) return;
		let data;
		try {
			data = JSON.parse(text);
		}
		catch (e) {
			return;
		}
		let changed = false;
		for (const section of Object.values(data)) {
			if (!section || typeof section !== 'object') continue;
			for (const [key, value] of Object.entries(section)) {
				if (value && typeof value === 'object' && value.name === ADDON_NAME) {
					delete section[key];
					changed = true;
				}
			}
			// namelist 是全部记录 id 的列表；只有它恰好只含本加载项时才动它
			if (changed && typeof section.namelist === 'string' && !Object.keys(section).some((key) => key !== 'namelist' && section[key] && typeof section[key] === 'object')) {
				delete section.namelist;
			}
		}
		if (changed) await WPS.Util.writeTextFile(path, JSON.stringify(data, null, 4) + '\n');
	}

	// ---------------------------------------------------------------- HTTP 服务体检与端口自愈
	//
	// 加载项靠扫官方端口段（23119-23131）找到 Zotero，而 Zotero 自己的 HTTP 服务
	// 默认只监听 23119（Connector 同段）。端口被别的进程占走（WSL mirrored 网络里
	// Windows 侧的 Zotero、第二个 Zotero 实例、其他软件）时，core 的
	// Zotero.Server.init() 绑定失败后只记一条日志，用户什么都看不见——WPS 里的
	// 症状就是「能看到选项卡，点谁都报无法连接」。这里在启动后做一次体检：桥没在
	// 应答就找个空位把服务搬过去再起（Zotero.Server.init/close 都接受显式端口，
	// 端点注册表 Zotero.Server.Endpoints 独立于 socket 生命周期，重启不丢）。
	// 不写 httpServer.port pref：占用是一时的，迁移只管本次会话，23119 空出来后
	// 重启自然回默认，浏览器 Connector 也始终默认连 23119。

	const PORT_RANGE = [23119, 23131]; // 官方端口段，与加载项 protocol.js 的扫描窗一致
	let httpMigration = null; // 本次会话的迁移记录 { from, to }（诊断展示用）

	/** Zotero 配置的通信端口（pref extensions.zotero.httpServer.port，默认 23119）。 */
	function httpPrefPort() {
		try {
			return Number(Zotero.Prefs.get('httpServer.port')) || PORT_RANGE[0];
		}
		catch (e) {
			return PORT_RANGE[0];
		}
	}

	/** 实际监听端口（Zotero.Server.port；没在监听返回 null）。 */
	function httpServingPort() {
		try {
			return Zotero.Server.port;
		}
		catch (e) {
			return null;
		}
	}

	/** 端口能不能绑上（占用探测）：nsIServerSocket 与 Zotero 的 httpd 一样按
	 * loopback 绑定，init 后立刻关闭，不留任何状态。 */
	function bindable(port) {
		try {
			const socket = Components.classes['@mozilla.org/network/server-socket;1']
				.createInstance(Components.interfaces.nsIServerSocket);
			socket.init(port, true, -1);
			socket.close();
			return true;
		}
		catch (e) {
			return false;
		}
	}

	/** 本进程的桥是否正在 port 上应答（ping + 令牌校验；网络层异常一律 false）。 */
	async function bridgeAlive(port) {
		const controller = typeof AbortController === 'function' ? new AbortController() : null;
		const timer = controller ? setTimeout(() => controller.abort(), 1500) : null;
		try {
			const response = await fetch(`http://127.0.0.1:${port}/wps-citation/ping?t=${encodeURIComponent(token())}`, {
				method: 'POST',
				headers: { 'Content-Type': 'text/plain' },
				body: '{}',
				signal: controller ? controller.signal : undefined,
			});
			return response.ok && /"ok"\s*:\s*true/.test(await response.text());
		}
		catch (e) {
			return false;
		}
		finally {
			if (timer) clearTimeout(timer);
		}
	}

	/** 端口迁移的尝试顺序：先原端口（占用者可能已离开），再官方端口段升序。纯函数。 */
	function portCandidates(prefPort, servingPort) {
		const out = [];
		const push = (port) => {
			if (port >= 1 && port <= 65535 && out.indexOf(port) < 0) out.push(port);
		};
		push(Number(servingPort) || 0);
		push(Number(prefPort) || 0);
		for (let port = PORT_RANGE[0]; port <= PORT_RANGE[1]; port++) push(port);
		return out;
	}

	/** 通信体检块（overview 的 http 字段）。 */
	async function httpBlock() {
		let enabled = true;
		try {
			enabled = Zotero.Prefs.get('httpServer.enabled') !== false;
		}
		catch (e) { /* 保持 true */ }
		const port = httpServingPort();
		return {
			enabled,
			prefPort: httpPrefPort(),
			port, // 实际监听端口；null = 没在监听
			serving: port === null ? false : await bridgeAlive(port),
			migrated: httpMigration,
		};
	}

	/**
	 * 确保 Zotero 的 HTTP 服务正在应答本插件的桥。桥健康时是一次零副作用的
	 * 自探测；没在应答（端口被占 / 服务没起来）就按 portCandidates 的顺序找
	 * 空位重起服务，并 toast 告知迁移结果。httpServer.enabled 被用户关掉时
	 * 不动——那是用户自己的选择，交回 message 指引。
	 */
	async function ensureHttpServing() {
		if (typeof Zotero.Server?.init !== 'function' || typeof Zotero.Prefs !== 'object') {
			return { ok: true, skipped: 'unsupported' };
		}
		// 等 Zotero 自己的启动收尾：core 的 Server.init()（成功或失败）都发生过
		// 之后再下结论，不把「还没起」误判成「起不来」。
		try {
			await Zotero.initializationPromise;
		}
		catch (e) { /* 拿不到就按现状体检 */ }
		const prefPort = httpPrefPort();
		if (Zotero.Prefs.get('httpServer.enabled') === false) {
			return {
				ok: false,
				code: 'httpServer/disabled',
				message: 'Zotero 的本地通信服务未开启：在「设置 → 高级」里勾选「允许此计算机上的其他程序与 Zotero 通信」后重启 Zotero。',
				prefPort,
			};
		}
		const servingPort = httpServingPort();
		if (servingPort !== null && await bridgeAlive(servingPort)) {
			return { ok: true, port: servingPort };
		}
		log(`http server not serving the bridge (pref=${prefPort}, serving=${servingPort ?? 'none'}); trying to move it`);
		for (const port of portCandidates(prefPort, servingPort)) {
			if (port !== servingPort && !bindable(port)) continue; // 被别的进程占着
			Zotero.Server.close();
			await Zotero.Promise.delay(200); // 让旧 socket 先释放
			try {
				await Zotero.Server.init(port);
			}
			catch (e) {
				log(`http server restart on ${port} failed`, e?.message ?? e);
			}
			if (await bridgeAlive(port)) {
				const from = servingPort ?? prefPort;
				httpMigration = { from, to: port };
				log(`http server: serving the bridge on ${port} (was ${from})`);
				if (port !== from) WPS.Util.toast('WPS Citation', `Zotero 的本地通信端口 ${from} 被占用，WPS 引用桥已自动迁移到 ${port}。`);
				return { ok: true, port, migrated: httpMigration };
			}
			Zotero.Server.close(); // 起不来就收拾干净，试下一个
		}
		log('http server: no free port in the official range');
		return {
			ok: false,
			code: 'httpServer/not-listening',
			message: 'Zotero 的 HTTP 服务没有在监听，官方端口段内也找不到空位。',
			prefPort,
		};
	}

	// ---------------------------------------------------------------- 桥接端点

	const CORS_HEADERS = {
		'Content-Type': 'application/json; charset=utf-8',
		'Access-Control-Allow-Origin': '*', // 加载项页面的 Origin 是 file://，只能用通配
		'Cache-Control': 'no-store',
	};

	// --- 集成事务中转 ---------------------------------------------------------
	//
	// Zotero 的 HTTP agent 把「要文字处理器执行的命令」写进上一个 HTTP 请求的响应，
	// 再用下一个 respond 请求领取结果，两个端点靠 HTTPIntegrationClient 上两个全局
	// 槽位（sendResponse / deferredResponse）对接；而「事务进行中」标志只有 Zotero
	// 自己充当客户端时才复位——远程客户端第二条命令起永远拿到 503。所以这里不把
	// 请求原样转给那两个端点，而是自己做槽位的管理者：事务状态记在 tx 里，
	// Document.complete 之后主动复位，并靠加载项的心跳识别「WPS 中途被关掉」留下
	// 的僵尸事务。

	let tx = null;

	function httpAgent() {
		return Zotero.HTTPIntegrationClient;
	}

	function isComplete(body) {
		try {
			return JSON.parse(body)?.command === 'Document.complete';
		}
		catch (e) {
			return false;
		}
	}

	function finish() {
		httpAgent().inProgress = false;
		resetCommandChain();
		tx = null;
	}

	/** 把 HTTP agent 的命令链重置回可用状态。死掉的流程会把 sendCommandPromise 留在
	 * 「永远等不到应答」的那条命令上，而 HTTP 集成把每条新命令都 .then() 在链尾——
	 * 不重置的话，下一个事务的每条命令都永远发不出来（实机：WPS 崩溃后集成卡死）。 */
	function resetCommandChain() {
		const client = httpAgent();
		if (!client) return;
		try {
			client.sendCommandPromise = Zotero.Promise.resolve();
			client.deferredResponse = null;
		}
		catch (e) { /* 旧版 Zotero 没有这些槽位 */ }
	}

	/** 加载项已经不在了（心跳断绝且 Zotero 没开着引文/首选项窗口）：收拾它留下的全局状态。
	 * 旧事务的执行流程永远停在自己那条 deferred 上，不会再被唤醒，也就不会再碰共享槽位。 */
	function abandon() {
		try {
			Zotero.Integration.currentSession?.progressBar?.hide(true);
		}
		catch (e) { /* 进度条已经不在 */ }
		if (!Zotero.Integration.currentWindow) {
			Zotero.Integration.currentDoc = false;
			Zotero.Integration.currentSession = null;
		}
		resetCommandChain();
		tx = null;
	}

	function isStale() {
		return !!tx && Date.now() - tx.beatAt > STALE_MS && !Zotero.Integration.currentWindow;
	}

	function parseBody(data) {
		// 与 Zotero 端点一致：请求体就是结果的 JSON 文本，能解析就解析，否则原样
		try {
			return JSON.parse(data);
		}
		catch (e) {
			return data;
		}
	}

	// 中转处理器的统一返回形态：{ status, body, raw }。raw 表示 body 已是 JSON 文本——
	// 集成命令由 Zotero 自己序列化，不能再包一层。
	const errorReply = (status, code, message) => ({ status, body: { ok: false, error: { code, message } }, raw: false });
	const relay = ([status, body]) => ({ status, body, raw: true }); // Zotero 给加载项的下一条命令
	const busyResponse = (message) => errorReply(503, 'zotero/busy', message);

	async function proxyExecCommand(data) {
		if (!httpAgent()) {
			return errorReply(500, 'zotero/unsupported', '当前 Zotero 版本没有 HTTP 集成接口，无法与 WPS 加载项对接。');
		}
		const payload = typeof data === 'string' ? parseBody(data) : data;
		const command = String(payload?.command ?? '');
		if (!COMMANDS.includes(command)) {
			return errorReply(400, 'zotero/invalid', `不支持的引用操作：${command}`);
		}
		if (tx) {
			if (!isStale()) return busyResponse('Zotero 正在处理另一个引用操作（可能在 Word 或另一个 WPS 窗口里），请等它完成后再试。');
			log('wps integration: previous transaction lost its client, abandoning it');
			abandon();
		}
		if (Zotero.Integration.currentDoc) {
			// Word 版插件的事务在跑：交由 execCommand 处理只会弹 Zotero 自己的原生提示，直接回绝
			return busyResponse('Zotero 正在处理 Word 里的引用操作，请等它完成后再试。');
		}
		const client = httpAgent();
		client.inProgress = true;
		const first = Zotero.Promise.defer();
		let sent = false;
		client.sendResponse = (code, type, body) => {
			if (sent) {
				log('wps integration: extra sendResponse before first respond, dropped', String(body).slice(0, 120));
				return;
			}
			sent = true;
			log(`wps integration: first command -> ${String(body).slice(0, 100)}`);
			first.resolve([code, body]);
		};
		tx = { docId: String(payload.docId ?? ''), beatAt: Date.now(), run: null };
		log(`wps integration: ${command} (${tx.docId})`);
		const run = Zotero.Integration.execCommand('http', command, payload.docId);
		tx.run = run;
		const settle = () => first.resolve(null); // 流程结束却没向加载项发过任何命令
		run.then(settle, (e) => {
			log('wps integration: execCommand rejected', e?.message ?? e);
			settle();
		});
		const result = await first.promise;
		if (!result) {
			log('wps integration: execCommand ended without sending any command');
			finish();
			return busyResponse('Zotero 没有开始这次引用操作（可能弹出了提示或已被取消），请稍后重试。');
		}
		return relay(result);
	}

	async function proxyRespond(data) {
		if (!tx || !httpAgent()) {
			return errorReply(409, 'zotero/no-transaction', '没有进行中的引用操作。');
		}
		tx.beatAt = Date.now();
		const client = httpAgent();
		const next = Zotero.Promise.defer();
		let sent = false;
		client.sendResponse = (code, type, body) => {
			if (sent) return;
			sent = true;
			next.resolve([code, body]);
		};
		const settle = () => next.resolve(null);
		tx.run.then(settle, settle);
		const deferred = client.deferredResponse;
		if (deferred) {
			const payload = parseBody(data);
			if (payload && typeof payload === 'object' && payload.error) {
				const error = new Zotero.Exception.Alert(String(payload.message ?? payload.error));
				error.stack = typeof payload.stack === 'string' ? payload.stack : JSON.stringify(payload.stack ?? '');
				deferred.reject(error);
			}
			else {
				deferred.resolve(payload);
			}
		}
		const result = await next.promise;
		if (!result) {
			// 流程已结束却没发 Document.complete（标准流程之外的收尾）：替它结束，加载项才不会干等
			const docId = tx.docId;
			finish();
			return relay([200, JSON.stringify({ command: 'Document.complete', arguments: [docId] })]);
		}
		if (isComplete(result[1])) finish();
		return relay(result);
	}

	function endpoint(handler) {
		const e = function () {};
		e.prototype = {
			supportedMethods: ['POST'],
			supportedDataTypes: '*', // 加载项发 text/plain（简单请求，不触发 CORS 预检）
			// 加载项页面的 UA 以 Mozilla/ 开头且带 Origin，Zotero 默认把它当浏览器
			// 请求直接断开——这里是给自家加载项开的门，靠查询串里的配对令牌把关
			allowRequestsFromUnsafeWebContent: true,
			init: async ({ data, searchParams }) => {
				const provided = searchParams ? searchParams.get('t') : '';
				if (!provided || provided !== token()) {
					Zotero.debug('WPS-Citation: bridge call with bad token');
					return [403, CORS_HEADERS, JSON.stringify({ ok: false, error: { code: 'zotero/bad-token', message: 'WPS 加载项与 Zotero 插件的配对已失效，请在 Zotero 设置里点「一键安装 WPS Zotero 引用插件」。' } })];
				}
				try {
					// handler 返回 { status, body, raw }；raw 表示 body 已是 JSON 文本
					// （集成命令由 Zotero 序列化，不能再包一层）
					const { status, body, raw } = await handler(data);
					return [status, CORS_HEADERS, raw ? body : JSON.stringify(body)];
				}
				catch (e) {
					log('bridge op failed', e?.message ?? e, (e?.stack ?? '').slice(0, 400));
					return [500, CORS_HEADERS, JSON.stringify({ ok: false, error: { code: 'zotero/error', message: e?.message ?? String(e) } })];
				}
			},
		};
		return e;
	}

	const ENDPOINTS = {
		// 探测 + 配对校验；busy 让加载项能在开事务前就知道 Zotero 是否被占用
		'ping': () => ({ status: 200, body: { ok: true, zotero: Zotero.version, addon: ADDON_VERSION, plugin: String(ctx.VERSION), busy: !!tx }, raw: false }),
		'execCommand': proxyExecCommand,
		'respond': proxyRespond,
		'heartbeat': () => {
			if (tx) tx.beatAt = Date.now();
			return { status: 200, body: { ok: true }, raw: false };
		},
		// 诊断/运维面（curl 可驱动；令牌在 pref extensions.zotero.wps-citation.token）：
		// status 全量状态，install/uninstall 与设置面板按钮同一代码路径
		'status': async () => ({ status: 200, body: await overview(), raw: false }),
		// 用系统默认浏览器打开网页（加载项的「帮助」按钮）。只放行 http(s) 绝对地址
		'openUrl': (data) => {
			const body = typeof data === 'string' ? parseBody(data) : (data || {});
			const url = String(body?.url || '');
			if (!/^https?:\/\//i.test(url)) {
				return { status: 400, body: { ok: false, error: { code: 'zotero/bad-url', message: '只支持 http(s) 网页地址。' } }, raw: false };
			}
			Zotero.launchURL(url);
			return { status: 200, body: { ok: true }, raw: false };
		},
		'install': async (data) => {
			const force = typeof data === 'string' ? parseBody(data)?.force === true : data?.force === true;
			return { status: 200, body: await install({ force }), raw: false };
		},
		'uninstall': async () => ({ status: 200, body: await uninstall(), raw: false }),
	};

	const PREFIX = '/wps-citation/';

	function register() {
		unregister();
		for (const [name, handler] of Object.entries(ENDPOINTS)) {
			Zotero.Server.Endpoints[PREFIX + name] = endpoint(handler);
		}
	}

	function unregister() {
		for (const name of Object.keys(ENDPOINTS)) {
			delete Zotero.Server.Endpoints[PREFIX + name];
		}
		tx = null;
	}

	return {
		ADDON_NAME, ADDON_VERSION, ADDON_FILES, COMMANDS,
		token, detectWps, jsaddonsDir, addonDir,
		status, install, uninstall, ensureInstalled, ensureHttpServing,
		register, unregister,
		// 离线测试用：publish.xml 合并 + oem.ini/jsapi + 信任记录 + 端口迁移顺序的纯函数
		_internals: {
			rewritePublish, findPublishEntry, addonElement, publishItems, sameTree,
			entryDisabled, oemIniJsapiState, oemIniEnableJsapi, decodeIni, encodeIni, reEnableAuthEntries,
			portCandidates,
		},
	};
})();
