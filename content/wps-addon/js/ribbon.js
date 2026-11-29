// Zotero in WPS 加载项 — 功能区（「zotero citation in WPS」选项卡）入口。
//
// 按钮与 Word 版 Zotero 选项卡一一对应。所有点击都交给 ZW.Protocol.run：它异步
// 等待 Zotero（引文选择、文档首选项都是 Zotero 自己的窗口），期间 WPS 保持响应。
// WPS 在加载 ribbon.xml 时按名字查找这些全局函数（OnAddinLoad / OnAction / GetImage）。

function OnAddinLoad(ribbonUI) {
	try {
		if (typeof wps !== 'object' || !wps) return true;
		if (typeof wps.ribbonUI !== 'object' || !wps.ribbonUI) wps.ribbonUI = ribbonUI;
	}
	catch (e) { /* 拿不到 ribbonUI 只影响界面刷新，不影响功能 */ }
	return true;
}

// control.Id → Zotero 集成命令（名称即 Zotero.Integration.Interface 上的方法名）
const ZW_COMMANDS = {
	btnAddEditCitation: 'addEditCitation',
	btnAddEditBibliography: 'addEditBibliography',
	btnAddNote: 'addNote',
	btnAddAnnotation: 'addAnnotation',
	btnDocPrefs: 'setDocPrefs',
	btnRefresh: 'refresh',
	btnUnlink: 'removeCodes',
};

// 帮助网页（还在搭建中，上线即用）
const HELP_URL = 'https://genepad.cn/wps-citation';
const HELP_PROBE_MS = 2500; // 可达性探测超时：没上线/没网时别让人对着空窗等

function OnAction(control) {
	const id = control && control.Id;
	if (id === 'btnAbout') {
		void ZW.Dialog.info(aboutText());
		return true;
	}
	if (id === 'btnHelp') {
		void openHelp();
		return true;
	}
	const command = ZW_COMMANDS[id];
	if (command) void ZW.Protocol.run(command);
	return true;
}

/**
 * 打开帮助网页，从里到外三层：
 *   ① wps.ShowDialog 开 WPS 自家窗口加载页面——「内建浏览器」，窗口归 WPS 所有，
 *     天然盖在 WPS 上，不存在系统浏览器被前台锁压到 WPS 后面的问题；
 *   ② WPS 太老没有 ShowDialog 时，经 Zotero 桥用系统默认浏览器打开（这个仍可能
 *     被 WPS 挡住，是兜底路径）；
 *   ③ 打开前先探测可达性：网页还没上线 / 没有网络时直接明说，不弹一个空白窗。
 */
async function openHelp() {
	try {
		const controller = typeof AbortController === 'function' ? new AbortController() : null;
		const timer = controller ? setTimeout(() => controller.abort(), HELP_PROBE_MS) : null;
		try {
			await fetch(HELP_URL, { mode: 'no-cors', signal: controller ? controller.signal : undefined });
		}
		finally {
			if (timer) clearTimeout(timer);
		}
	}
	catch (e) {
		void ZW.Dialog.alert('帮助网页暂时无法访问（可能还没上线，或当前没有网络）：\n' + HELP_URL, 2, 0);
		return;
	}
	try {
		if (typeof wps === 'object' && wps && typeof wps.ShowDialog === 'function') {
			wps.ShowDialog(HELP_URL, '帮助', 980, 680, false);
			return;
		}
	}
	catch (e) { /* 落到系统浏览器兜底 */ }
	void ZW.Protocol.openUrl(HELP_URL).catch((e) => {
		void ZW.Dialog.info('打不开帮助网页：' + String((e && e.message) || e) + '\n\n也可以手动访问：' + HELP_URL);
	});
}

function aboutText() {
	const config = window.ZOTERO_WPS_CONFIG || {};
	return 'Zotero 引用（WPS 文字版）· WPS Citation\n\n'
		+ '加载项版本 ' + (config.addonVersion || '?') + (config.pluginVersion ? ' · 插件版本 ' + config.pluginVersion : '') + '\n\n'
		+ '在 WPS 文字里插入/编辑引文、参考文献表，与 Word 版 Zotero 插件读写同一种文档格式，\n'
		+ '同一份文档可以在 Word 与 WPS 之间接着写。引文样式、条目数据都来自你正在运行的 Zotero。\n\n'
		+ '遇到问题：在 Zotero 的「设置 → WPS 文字引用」里点「一键安装 WPS Zotero 引用插件」，\n'
		+ '或点「帮助」按钮访问 genepad.cn/wps-citation。';
}

function GetImage(control) {
	const id = control && control.Id;
	const images = {
		btnAddEditCitation: 'images/citation.svg',
		btnAddEditBibliography: 'images/bibliography.svg',
		btnAddNote: 'images/note.svg',
		btnAddAnnotation: 'images/annotation.svg',
		btnDocPrefs: 'images/prefs.svg',
		btnRefresh: 'images/refresh.svg',
		btnUnlink: 'images/unlink.svg',
		btnAbout: 'images/about.svg',
		btnHelp: 'images/help.svg',
	};
	return images[id] || 'images/zotero.svg';
}
