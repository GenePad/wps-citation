// Zotero in WPS 加载项 — 与 Zotero 之间的通道 + 一次引用事务的命令循环。
//
// 加载项页面运行在 WPS 自带的 Chromium 里（Origin: file://），而 Zotero 的 HTTP
// 服务器会掐断一切「浏览器发出的」请求，也不回 CORS 头。所以加载项不直接找
// Zotero，而是全部经 WPS Citation 插件自己的桥端点中转：
//     POST /wps-citation/ping         探测 + 配对令牌校验
//     POST /wps-citation/execCommand  开始一次引用操作
//     POST /wps-citation/respond      回传上一条命令的执行结果，领下一条
//     POST /wps-citation/heartbeat    事务期间的心跳（WPS 中途关闭时 Zotero 借此收尾）
// 请求体一律是 text/plain 的 JSON（「简单请求」，不触发 CORS 预检），令牌放在查询串里。
//
// 一次事务 = execCommand 的响应带来第一条命令，此后每条 respond 带回上一条命令的
// 执行结果、领回下一条，直到收到 Document.complete。命令由 ZW.Doc 执行（文档操作）。
//
// Zotero 的发现顺序：上次成功的地址 → config.js 带来的装机端口提示 → 官方端口段
// 23119-23131 逐个扫（Zotero 侧的插件会在端口被占时自动搬到这段里的空位，见
// content/scripts/wps.js 的 ensureHttpServing）。扫完还找不到时，classify 把
// 「拒连 / 有服务但不是我们的桥 / 令牌对不上」分门别类，报错文案各配各的解法。

ZW.Protocol = (function () {
	const BRIDGE = '/wps-citation/';
	const PORTS = [23119, 23120, 23121, 23122, 23123, 23124, 23125, 23126, 23127, 23128, 23129, 23130, 23131];
	const PROBE_MS = 1500;
	const SLOW_MS = 300; // status 0 且耗到它以上 → 不是「拒连」的秒拒，多半是代理/防火墙在吞包
	const HEARTBEAT_MS = 5000;
	const MAX_STEPS = 200000; // 防死循环：正常事务只有几十到几百步
	let base = null; // 已确认可达的桥基址（http://127.0.0.1:端口）
	let busy = false;
	let beatTimer = null;

	function config() {
		return window.ZOTERO_WPS_CONFIG || {};
	}

	function parse(text) {
		try {
			const value = JSON.parse(text);
			return value && typeof value === 'object' ? value : null;
		}
		catch (e) {
			return null;
		}
	}

	/** POST 到桥端点。网络层失败返回 { status: 0 }，交由调用方归类成用户能看懂的话。
	 * ms：这一趟的耗时——拒连是毫秒级，等满超时说明有东西拦着不是拒连。 */
	function post(path, payload, timeoutMs) {
		const token = String(config().token || '');
		const url = base + BRIDGE + path + '?t=' + encodeURIComponent(token);
		const started = Date.now();
		const controller = typeof AbortController === 'function' ? new AbortController() : null;
		let timer = null;
		const options = {
			method: 'POST',
			mode: 'cors',
			headers: { 'Content-Type': 'text/plain' },
			body: JSON.stringify(payload === undefined ? {} : payload),
		};
		if (controller) {
			options.signal = controller.signal;
			if (timeoutMs) timer = setTimeout(() => controller.abort(), timeoutMs);
		}
		return fetch(url, options)
			.then((res) => res.text().then((text) => ({ status: res.status, text, ms: Date.now() - started })))
			.catch(() => ({ status: 0, text: '', ms: Date.now() - started }))
			.finally(() => {
				if (timer) clearTimeout(timer);
			});
	}

	/** 装机时 config.js 带来的端口提示（可能是端口段外的自定义端口）。 */
	function configPort() {
		const port = Number(config().port);
		return port >= 1 && port <= 65535 ? port : null;
	}

	/** 发现顺序：上次成功的地址 → config 提示端口 → 端口段。去重。纯函数。 */
	function candidateOrigins(lastBase, hintPort, ports) {
		const out = [];
		const push = (origin) => {
			if (origin && out.indexOf(origin) < 0) out.push(origin);
		};
		push(lastBase);
		if (hintPort) push('http://127.0.0.1:' + hintPort);
		for (const port of ports) push('http://127.0.0.1:' + port);
		return out;
	}

	const portOf = (origin) => (String(origin).match(/:(\d+)$/) || [])[1] || '?';

	/** 端口扫描没找到桥时，把结果归成「一句话能说清 + 照着办」的结论。
	 * verdict 与 MESSAGES 的键一一对应；detail 是给排障看的实测摘要。纯函数。
	 *   offline — 整段无人应答（Zotero 没开 / 通信服务没开 / 被代理拦）
	 *   foreign — 有服务应答但不是本插件的桥（另一个 Zotero / 插件被禁用）
	 *   expired — 403：令牌对不上（重装过后出现）
	 *   ok      — 防御分支：桥其实在（正常流程在 discover 里就返回了） */
	function classify(attempts) {
		if (attempts.some((a) => a.status === 200)) return { verdict: 'ok', detail: '' };
		const denied = attempts.filter((a) => a.status === 403);
		if (denied.length) {
			return { verdict: 'expired', detail: `端口 ${denied.map((a) => portOf(a.origin)).join('、')} 应答 403（令牌对不上）。` };
		}
		const answered = attempts.filter((a) => a.status > 0);
		if (answered.length) {
			const sample = answered.slice(0, 3).map((a) => `${portOf(a.origin)}→HTTP ${a.status}`).join('，');
			return { verdict: 'foreign', detail: `有服务应答但不是本插件的桥（${sample}${answered.length > 3 ? ' 等' : ''}）。` };
		}
		const slow = attempts.filter((a) => (a.ms ?? 0) >= SLOW_MS);
		return {
			verdict: 'offline',
			detail: `已探测 ${attempts.length} 个地址，全部无应答${slow.length ? `（其中 ${slow.length} 个等待到超时——可能有代理或防火墙拦截 127.0.0.1）` : ''}。`,
		};
	}

	/** 找到 Zotero 桥：按 candidateOrigins 的顺序逐个 ping，成功即用并记住；
	 * 全部失败时交 classify 分类。返回 { verdict, detail }（verdict: 'ok' 即找到）。 */
	async function discover() {
		if (!String(config().token || '')) return { verdict: 'unpaired', detail: '' };
		const attempts = [];
		for (const origin of candidateOrigins(base, configPort(), PORTS)) {
			base = origin;
			const r = await post('ping', {}, PROBE_MS);
			attempts.push({ origin, status: r.status, ms: r.ms });
			if (r.status === 200 && /"ok"\s*:\s*true/.test(r.text)) return { verdict: 'ok', detail: '' };
		}
		base = null;
		return classify(attempts);
	}

	/** 桥返回的错误体 → 中文说明；不是结构化错误时用 fallback。 */
	function explain(r, fallback) {
		const body = parse(r.text);
		const message = body && body.error && body.error.message ? String(body.error.message) : '';
		if (message) return message;
		if (r.status === 503) return 'Zotero 正在处理另一个引用操作（可能是在 Word 里），请等它完成后再试。';
		return fallback + (r.status ? `（HTTP ${r.status}）` : '');
	}

	const MESSAGES = {
		unpaired: '这个加载项还没有和 Zotero 配对。请在 Zotero 里打开「设置 → WPS 文字引用」，点「一键安装 WPS Zotero 引用插件」，然后重启 WPS。',
		expired: 'WPS 引用加载项与 Zotero 插件的配对已失效（重装过 Zotero 或本插件后会出现）。请在 Zotero 的「设置 → WPS 文字引用」里点「一键安装 WPS Zotero 引用插件」，然后重启 WPS。',
		offline: '无法连接 Zotero：它的本地服务没有在监听 127.0.0.1 的 23119-23131 端口段。\n请确认 Zotero 正在运行；如果「设置 → 高级」里的「允许此计算机上的其他程序与 Zotero 通信」没有勾选，勾上后重启 Zotero。',
		foreign: '端口上有服务应答，但不是 WPS 文字引用插件的桥——可能是另一个 Zotero 实例占着端口，或本插件在 Zotero 里被禁用。\n请打开装了本插件的那个 Zotero，或在它的「设置 → WPS 文字引用」里点「一键安装 WPS Zotero 引用插件」。',
	};

	const messageFor = (outcome) => MESSAGES[outcome.verdict] + (outcome.detail ? `\n${outcome.detail}` : '');

	function startHeartbeat(docId) {
		stopHeartbeat();
		beatTimer = setInterval(() => {
			post('heartbeat', { docId }, 4000);
		}, HEARTBEAT_MS);
	}

	function stopHeartbeat() {
		if (beatTimer) clearInterval(beatTimer);
		beatTimer = null;
	}

	/**
	 * 让 Zotero 用系统默认浏览器打开一个网页（帮助按钮用）。加载项页面自己开不了
	 * 系统浏览器，交给 Zotero 桥的 openUrl 端点做。
	 * @returns {Promise<{ok: boolean}>} 端点应答；失败时 reject（调用方决定怎么提示）
	 */
	async function openUrl(url) {
		const target = String(url || '');
		if (!/^https?:\/\//i.test(target)) throw new Error('不是 http(s) 网页地址：' + target);
		if (!base) {
			const found = await discover();
			if (found.verdict !== 'ok') throw new Error(messageFor(found));
		}
		const r = await post('openUrl', { url: target }, 4000);
		if (r.status !== 200) throw new Error(explain(r, '无法打开网页。'));
		const body = parse(r.text);
		if (!body || body.ok !== true) throw new Error('Zotero 未能打开网页。');
		return body;
	}

	/** 跑一次引用操作（addEditCitation / refresh / …）。所有失败都以中文提示框收尾。 */
	async function run(command) {
		if (busy) {
			await ZW.Dialog.alert('上一个引用操作还在进行：请在 Zotero 或弹出的对话框里完成或取消它。', 2, 0);
			return;
		}
		busy = true;
		let stepError = null;
		try {
			const found = await discover();
			if (found.verdict !== 'ok') throw new Error(messageFor(found));
			ZW.Doc.begin();
			const first = await ZW.Doc.dispatch('Application.getActiveDocument', []);
			const docId = first.documentID;
			startHeartbeat(docId); // 从发出请求起就报活：Zotero 那边可能先要忙几秒
			let r = await post('execCommand', { command, docId, client: { name: 'zotero-in-wps', version: String(config().addonVersion || '') } });
			if (r.status !== 200) throw new Error(explain(r, 'Zotero 未能开始这次引用操作。'));
			for (let step = 0; step < MAX_STEPS; step++) {
				const message = parse(r.text);
				if (!message || typeof message.command !== 'string') throw new Error('Zotero 返回了无法识别的数据。');
				if (message.command === 'Document.complete') return; // 事务正常结束
				let result;
				try {
					// 命令失败不中断循环：把错误交回 Zotero，由它决定提示什么、何时收尾
					result = await ZW.Doc.dispatch(message.command, message.arguments);
				}
				catch (e) {
					result = { error: 'Error', message: String((e && e.message) || e), stack: String((e && e.stack) || '') };
				}
				r = await post('respond', result === undefined ? null : result);
				if (r.status === 0) throw new Error(messageFor({ verdict: 'offline', detail: '' }));
				if (r.status === 409) return; // Zotero 侧事务已不在（例如加载项刚被重新加载）
				if (r.status !== 200) throw new Error(explain(r, '与 Zotero 的通信中断。'));
			}
			throw new Error('这次引用操作的步骤数超出预期，已中止。');
		}
		catch (e) {
			stepError = e;
		}
		finally {
			stopHeartbeat();
			ZW.Doc.end();
			busy = false;
		}
		await ZW.Dialog.alert(String((stepError && stepError.message) || stepError), 0, 0);
	}

	return { run, discover, openUrl, isBusy: () => busy, _internals: { explain, MESSAGES, classify, candidateOrigins, portOf } };
})();
