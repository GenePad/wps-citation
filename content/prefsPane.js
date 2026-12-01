// WPS Citation settings-pane behaviour (loaded via PreferencePanes'
// `scripts` option — inline scripts in the pane fragment never execute).
// All work happens in the main sandbox (WPS.Core via Zotero.WPSCitation);
// this side only paints the outcome. Repair is idempotent — a healthy
// install leaves files untouched, so WPS never re-asks its "add-in was
// modified" confirmation.

(function () {
	'use strict';

	/** The WPS section: status line, the one-click install button and uninstall. */
	function wireWps(doc) {
		const btn = doc.getElementById('wpsc-fix');
		if (!btn || doc.getElementById('wpsc-wired')) return;
		const marker = doc.getElementById('wpsc-wired') || doc.createElementNS('http://www.w3.org/1999/xhtml', 'span');
		marker.id = 'wpsc-wired';
		marker.style.display = 'none';
		if (!marker.parentNode) (btn.parentNode || doc.documentElement).appendChild(marker);
		const api = () => window.Zotero?.WPSCitation;
		const statusEl = doc.getElementById('wpsc-status');
		const resultEl = doc.getElementById('wpsc-result');
		const uninstallBtn = doc.getElementById('wpsc-uninstall');
		const showResult = (text) => {
			if (!resultEl) return;
			resultEl.hidden = !text;
			resultEl.textContent = text ?? '';
		};
		const refresh = async () => {
			if (typeof api()?.wpsStatus !== 'function') return;
			try {
				const s = await Promise.resolve(api().wpsStatus());
				if (statusEl) {
					// 通信体检：桥正常时闭嘴（避免刷屏），不在应答才给出针对性指引
					const http = s?.http;
					const httpNote = !http || http.serving
						? ''
						: http.enabled === false
							? '另外：Zotero 的本地通信服务未开启——在「设置 → 高级」里勾选「允许此计算机上的其他程序与 Zotero 通信」后重启 Zotero。'
							: '另外：Zotero 的本地服务没有在应答（端口可能被占用）——点「一键安装」可自动迁移到空闲端口。';
					statusEl.textContent = !s?.wps
						? '没有检测到 WPS 文字。安装 WPS（https://www.wps.cn）后再点「一键安装」。'
						: s.healthy
							? `状态正常：WPS ${s.wps.version || ''}，加载项 v${s.addon?.version ?? ''}。${httpNote}`
							: `需要修复：${(s.issues ?? []).join('；')}。${httpNote}`;
				}
				if (uninstallBtn) uninstallBtn.disabled = !s?.installed;
			}
			catch (e) {
				if (statusEl) statusEl.textContent = `状态检测失败：${e?.message ?? e}`;
			}
		};
		btn.addEventListener('command', async () => {
			if (typeof api()?.wpsFix !== 'function' || btn.disabled) return;
			btn.disabled = true;
			const prevLabel = btn.label;
			btn.label = '正在修复…';
			try {
				const r = await Promise.resolve(api().wpsFix());
				showResult([r?.message, ...(r?.nextSteps ?? [])].filter(Boolean).join('\n'));
			}
			catch (e) {
				showResult(`修复失败：${e?.message ?? e}`);
			}
			finally {
				btn.disabled = false;
				btn.label = prevLabel;
			}
			await refresh();
		});
		uninstallBtn?.addEventListener('command', () => {
			if (typeof api()?.wpsUninstall !== 'function' || uninstallBtn.disabled) return;
			const ok = Services.prompt.confirm(window, '卸载 WPS 引用加载项',
				'将移除为 WPS 文字安装的 Zotero 引用加载项（「zotero citation in WPS」选项卡），并关闭启动时的自动安装（否则下次启动会装回来）。\n\n文档里已经插入的引文不受影响。继续？');
			if (!ok) return;
			void Promise.resolve(api().wpsUninstall())
				.then((r) => { showResult(r?.message ?? '已卸载。重启 WPS 后「zotero citation in WPS」选项卡消失。'); })
				.catch((e) => showResult(`卸载失败：${e?.message ?? e}`))
				.finally(() => refresh());
		});
		void refresh();
	}

	/** Minimal markdown → HTML for GitHub release notes (headings, lists,
	 * bold/italic/inline-code, fenced code, links, images stripped to their
	 * alt text). Everything is HTML-escaped BEFORE the tag substitutions, so
	 * the note body can never inject markup — the only tags in the output are
	 * the ones produced here. */
	function mdToHtml(md) {
		const esc = (s) => String(s)
			.replace(/&/g, '&amp;').replace(/</g, '&lt;')
			.replace(/>/g, '&gt;').replace(/"/g, '&quot;');
		const inline = (s) => esc(s)
			.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // image → alt text
			.replace(/`([^`]+)`/g, '<code>$1</code>')
			.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
			.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
			.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
		const out = [];
		let list = null;
		let code = null;
		const flushList = () => {
			if (list !== null) { out.push(`<ul>${list}</ul>`); list = null; }
		};
		for (const raw of String(md ?? '').split(/\r?\n/)) {
			if (/^\s*```/.test(raw)) {
				if (code !== null) { out.push(`<pre>${esc(code.join('\n'))}</pre>`); code = null; }
				else { flushList(); code = []; }
				continue;
			}
			if (code !== null) { code.push(raw); continue; }
			const line = raw.trimEnd();
			const heading = /^(#{1,4})\s+(.*)$/.exec(line);
			if (heading) {
				flushList();
				const level = Math.min(heading[1].length + 2, 6); // # → h3 … #### → h6
				out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
				continue;
			}
			const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
			if (bullet) {
				if (list === null) list = '';
				list += `<li>${inline(bullet[1])}</li>`;
				continue;
			}
			if (line.trim() === '') { flushList(); continue; }
			flushList();
			out.push(`<p>${inline(line)}</p>`);
		}
		flushList();
		return out.join('\n');
	}

	/** The update section: version line, manual check, download & install,
	 * release-notes display. The auto checkbox is bound to its pref by
	 * Zotero's automatic `preference` binding; the weekly loop itself lives
	 * in WPS.Update (main sandbox). */
	function wireUpdate(doc) {
		const versions = doc.getElementById('wpsc-update-versions');
		const checkBtn = doc.getElementById('wpsc-update-check');
		const installBtn = doc.getElementById('wpsc-update-install');
		const statusEl = doc.getElementById('wpsc-update-status');
		if (!versions || !checkBtn) return;
		const api = () => window.Zotero?.WPSCitation;
		const show = (text) => {
			if (statusEl) { statusEl.hidden = !text; statusEl.textContent = text ?? ''; }
		};

		let current = '';
		try { current = String(api()?.version?.() ?? ''); }
		catch (e) { /* cosmetic — label falls back to ？ */ }
		const paintVersions = (latest, available) => {
			versions.textContent = `当前版本 ${current || '？'}　·　远端最新 ${latest || '？'}`
				+ (available ? '（有新版本）' : latest ? '（已是最新）' : '');
		};
		paintVersions('', false);

		const fmtDate = (iso) => {
			try {
				const d = new Date(iso);
				if (Number.isNaN(d.getTime())) return '';
				const two = (n) => String(n).padStart(2, '0');
				return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
			}
			catch (e) { return ''; }
		};

		const renderNotes = (info) => {
			const box = doc.getElementById('wpsc-release-box');
			const title = doc.getElementById('wpsc-release-title');
			const notes = doc.getElementById('wpsc-release-notes');
			if (!box) return;
			const body = mdToHtml(info?.notes);
			if (!body) { box.hidden = true; return; }
			const date = fmtDate(info?.publishedAt);
			if (title) title.textContent = `远端发行说明：v${info?.latest ?? ''}${info?.releaseName ? ` ${info.releaseName}` : ''}${date ? `（${date} 发布）` : ''}`;
			if (notes) notes.innerHTML = body;
			box.hidden = false;
		};

		// Links inside the notes open externally — the pane never navigates.
		doc.getElementById('wpsc-release-notes')?.addEventListener('click', (ev) => {
			const anchor = ev.target.closest?.('a[href]');
			if (!anchor) return;
			ev.preventDefault();
			const url = anchor.getAttribute('href');
			try { window.Zotero?.launchURL?.(url); }
			catch (e) { try { window.open(url, '_blank'); } catch (e2) { /* give up */ } }
		});

		const runCheck = async () => {
			const a = api();
			if (typeof a?.checkUpdate !== 'function' || checkBtn.disabled) return;
			checkBtn.disabled = true;
			const prevLabel = checkBtn.label;
			checkBtn.label = '正在检查…';
			try {
				const info = await a.checkUpdate();
				current = String(info?.current ?? current);
				paintVersions(info?.latest ?? '', !!info?.updateAvailable);
				if (installBtn) installBtn.disabled = !info?.updateAvailable;
				renderNotes(info);
				show(info?.updateAvailable
					? `发现新版本 ${info.latest}，点「下载并安装」更新（安装后需重启 Zotero 生效）。`
					: '已是最新版本。');
			}
			catch (e) {
				show(`检查更新失败：${e?.message ?? e}`);
			}
			finally {
				checkBtn.label = prevLabel;
				checkBtn.disabled = false;
			}
		};
		checkBtn.addEventListener('command', () => { void runCheck(); });

		installBtn?.addEventListener('command', async () => {
			const a = api();
			if (typeof a?.checkUpdate !== 'function' || installBtn.disabled) return;
			installBtn.disabled = true;
			const prevLabel = installBtn.label;
			installBtn.label = '正在下载并安装…';
			try {
				const info = await a.checkUpdate({ install: true });
				if (info?.installed) show(`已下载并安装 ${info.latest}，重启 Zotero 后生效。`);
				else if (!info?.updateAvailable) show('检查时已是最新版本。');
			}
			catch (e) {
				show(`下载或安装失败：${e?.message ?? e}`);
				installBtn.disabled = false; // let the user retry without re-checking
				installBtn.label = prevLabel;
				return;
			}
			installBtn.label = prevLabel;
		});

		// Fill the remote half of the versions line once, silently.
		void runCheck();
	}

	function wire(doc) {
		wireWps(doc);
		wireUpdate(doc);
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', () => wire(document), { once: true });
	}
	else {
		wire(document);
		// The pane may be injected as a fragment after this script first ran —
		// retry briefly until our elements exist.
		let tries = 0;
		const timer = setInterval(() => {
			tries += 1;
			const found = !!document.getElementById('wpsc-fix');
			if (found) wire(document);
			if (found || tries > 40) clearInterval(timer);
		}, 100);
	}
})();
