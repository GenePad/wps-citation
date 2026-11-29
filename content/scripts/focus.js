// WPS Citation — Windows 上把 Zotero 的集成对话框真正带到前台。
//
// 「文档首选项」「引注对话框」等都是 Zotero 侧的窗口：Zotero.Integration.displayDialog
// 用 nsIWindowWatcher 开窗后调 Zotero.Utilities.Internal.activate(window) 尝试前置。
// activate() 的 Windows 分支只有 win.focus() + getAttention()（任务栏闪烁）——Windows
// 的前台锁不允许后台进程抢前台，而用户此刻正点在 WPS 里，于是对话框被压在 WPS 后面，
// 只有任务栏闪两下；能否到最前面全看 Windows 是否恰好授予前台权限（macOS/Linux 分支
// 都有 ctypes 实现，唯独 Windows 没有——Zotero 自己的缺口）。
//
// 本模块在插件启动时给 activate() 包一层：用 js-ctypes 补上 Windows 缺失的强制前置
// （AttachThreadInput 借前台线程的输入权限 → SetForegroundWindow；被前台锁拒绝则短暂
// TOPMOST 兜底，保证对话框至少盖在 WPS 上可见）。只包 Zotero 自己「想让某个窗口到
// 前面」的调用点，不改它的语义；ctypes 不可用时静默退化成原行为。

WPS.Focus = (() => {
	const POLL_STEP_MS = 150; // 窗口句柄还没就绪时的重试间隔
	const RAISE_WINDOW_MS = 3000; // 等窗口句柄出现/前置完成的总预算
	const TOPMOST_RELEASE_MS = 900; // TOPMOST 兜底撤除的延时
	const SW_RESTORE = 9;
	const SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOACTIVATE = 0x10;
	const HWND_TOPMOST = -1, HWND_NOTOPMOST = -2;
	const HANDLE_MAX = 0x20000000000000n; // 2^53：用户态地址/窗口句柄远到不了这里

	let api = undefined; // ctypes 函数表；undefined = 未初始化，null = 环境不支持
	let original = null; // 被包住的原始 Zotero.Utilities.Internal.activate

	// ------------------------------------------------------------ 纯函数（离线测试）

	/** 统一各处来的地址表示（'0x1A2b'、十进制串、ctypes 指针的 toString）为 '0x' 小写
	 * 十六进制；无效/为 0 返回 ''。ctypes 指针的字符串形态各版本有出入，这里容不住的
	 * 一律给 ''，调用方据此走保守路径——正确性不依赖字符串形态。 */
	function normalizeHandle(value) {
		try {
			const s = String(value ?? '').trim();
			if (!/^(?:0x)?[0-9a-f]+$/i.test(s)) return '';
			const n = BigInt(s);
			if (n <= 0n || n > HANDLE_MAX) return '';
			return '0x' + n.toString(16);
		}
		catch (e) {
			return '';
		}
	}

	/**
	 * 前置一次的行动计划（纯函数，离线测试用）。tid 允许传数字或带 valueOf 的对象
	 * （ctypes 标量）。attach = 是否借前台线程的输入权限绕过 Windows 前台锁——只有
	 * 前台窗口属于别的线程（用户正点在 WPS 里）时才需要。
	 */
	function raisePlan({ myTid, foreTid, targetHandle, foregroundHandle }) {
		if (!targetHandle) return { skip: 'no-window' };
		if (foregroundHandle && foregroundHandle === targetHandle) return { skip: 'already-front' };
		const mine = Number(myTid) || 0;
		const fore = Number(foreTid) || 0;
		return { skip: '', attach: !!(fore && fore !== mine) };
	}

	// ------------------------------------------------------------ ctypes 函数表

	function ensureApi() {
		if (api !== undefined) return api;
		try {
			const { ctypes } = ChromeUtils.importESModule('resource://gre/modules/ctypes.sys.mjs');
			const user32 = ctypes.open('user32.dll');
			const kernel32 = ctypes.open('kernel32.dll');
			const ptr = ctypes.voidptr_t;
			api = {
				ctypes,
				getForeground: user32.declare('GetForegroundWindow', ctypes.default_abi, ptr),
				getWindowThread: user32.declare('GetWindowThreadProcessId', ctypes.default_abi, ctypes.uint32_t, ptr, ctypes.uint32_t.ptr),
				currentThread: kernel32.declare('GetCurrentThreadId', ctypes.default_abi, ctypes.uint32_t),
				attachInput: user32.declare('AttachThreadInput', ctypes.default_abi, ctypes.bool, ctypes.uint32_t, ctypes.uint32_t, ctypes.bool),
				setForeground: user32.declare('SetForegroundWindow', ctypes.default_abi, ctypes.bool, ptr),
				bringToTop: user32.declare('BringWindowToTop', ctypes.default_abi, ctypes.bool, ptr),
				isIconic: user32.declare('IsIconic', ctypes.default_abi, ctypes.bool, ptr),
				showWindow: user32.declare('ShowWindow', ctypes.default_abi, ctypes.bool, ptr, ctypes.int32_t),
				isWindow: user32.declare('IsWindow', ctypes.default_abi, ctypes.bool, ptr),
				setWindowPos: user32.declare('SetWindowPos', ctypes.default_abi, ctypes.bool, ptr, ptr,
					ctypes.int32_t, ctypes.int32_t, ctypes.int32_t, ctypes.int32_t, ctypes.uint32_t),
			};
		}
		catch (e) {
			WPS.Util.log('foreground: ctypes 初始化失败，保持 Zotero 默认行为', e?.message ?? e);
			api = null;
		}
		return api;
	}

	/** XUL 窗口 → 原生窗口句柄（'0x…' 字符串）。openWindow 之后句柄可能要等一小会儿，
	 * 拿不到返回 ''。三条取法逐条退化（Gecko 对 chrome 窗口各接口支持有差异）。 */
	function nativeHandleOf(win) {
		const Ci = Components.interfaces;
		const chains = [
			() => win.getInterface(Ci.nsIBaseWindow),
			() => win.getInterface(Ci.nsIDocShell).treeOwner,
			() => win.getInterface(Ci.nsIWebNavigation).QueryInterface(Ci.nsIDocShellTreeItem).treeOwner,
		];
		for (const chain of chains) {
			try {
				const handle = normalizeHandle(chain().QueryInterface(Ci.nsIBaseWindow).nativeHandle);
				if (handle) return handle;
			}
			catch (e) { /* 下一条取法 */ }
		}
		return '';
	}

	/** 前台锁拒绝时的兜底：短暂 TOPMOST 把窗口盖到 WPS 上（不抢焦点），再落回普通层。
	 * 落回后它仍在普通层最上——用户看得到、点一下就正常激活。 */
	function flashAbove(hwnd) {
		try {
			const { ctypes } = api;
			const flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
			const after = (v) => ctypes.voidptr_t(ctypes.Int64(v));
			api.setWindowPos(hwnd, after(HWND_TOPMOST), 0, 0, 0, 0, flags);
			Zotero.Promise.delay(TOPMOST_RELEASE_MS).then(() => {
				try {
					if (api.isWindow(hwnd).value) api.setWindowPos(hwnd, after(HWND_NOTOPMOST), 0, 0, 0, 0, flags);
				}
				catch (e) { /* 尽力而为 */ }
			}).catch(() => {});
		}
		catch (e) { /* 兜底失败就交给原行为（任务栏闪烁） */ }
	}

	/** 把句柄为 handle（'0x…'）的窗口推到前台，返回是否拿到前台。
	 * 经典的前台锁绕过：把自己的线程暂时挂到「前台窗口的线程」上，借它被允许
	 * SetForegroundWindow 的身份，推完立刻解开。 */
	function forceForeground(handle) {
		const { ctypes } = api;
		const hwnd = ctypes.voidptr_t(ctypes.UInt64(handle));
		const fore = api.getForeground();
		const foregroundHandle = fore.isNull() ? '' : normalizeHandle(fore.toString());
		const pid = ctypes.uint32_t(0);
		const foreTid = fore.isNull() ? 0 : api.getWindowThread(fore, pid.address()).value;
		const myTid = api.currentThread().value;
		const plan = raisePlan({ myTid, foreTid, targetHandle: handle, foregroundHandle });
		if (plan.skip) return true; // already-front（handle 非空，no-window 到不了这里）
		let attached = false;
		if (plan.attach) {
			try { attached = !!api.attachInput(myTid, foreTid, true).value; } catch (e) { /* 借不到就硬闯 */ }
		}
		if (api.isIconic(hwnd).value) api.showWindow(hwnd, SW_RESTORE);
		let ok = api.setForeground(hwnd).value;
		if (!ok) ok = !!api.bringToTop(hwnd).value;
		if (attached) {
			try { api.attachInput(myTid, foreTid, false); } catch (e) { /* detach 尽力而为 */ }
		}
		if (!ok) flashAbove(hwnd);
		return ok;
	}

	async function raiseWindow(win) {
		if (!ensureApi()) return false;
		const deadline = Date.now() + RAISE_WINDOW_MS;
		while (Date.now() < deadline) {
			if (win.closed) return false;
			const handle = nativeHandleOf(win);
			if (handle) return forceForeground(handle);
			await Zotero.Promise.delay(POLL_STEP_MS);
		}
		return false;
	}

	// ------------------------------------------------------------ activate() 包装

	/** activate() 的目标窗口：给参用参；无参沿用 mac 分支「激活应用」的意图——集成
	 * 对话框开着就抬它（shouldAbortCommand 的场景），否则抬主窗口。 */
	function pickTarget(win) {
		if (win && !win.closed) return win;
		const integration = Zotero.Integration?.currentWindow;
		if (integration && !integration.closed) return integration;
		const main = Zotero.getMainWindow?.();
		return main && !main.closed ? main : null;
	}

	/** 启动时包一层 activate()（仅 Windows；mac/Linux 已有各自的系统级实现）。 */
	function register() {
		if (!Zotero.isWin) return;
		const current = Zotero.Utilities?.Internal?.activate;
		if (typeof current !== 'function' || current.__wpsForeground) return;
		original = current;
		const patched = function (win) {
			try {
				const target = pickTarget(win);
				if (target) raiseWindow(target).catch(() => {}); // 异步推进，绝不拖慢开窗流程
			}
			catch (e) {
				WPS.Util.log('foreground: 前置失败，退回默认行为', e?.message ?? e);
			}
			return original(win);
		};
		patched.__wpsForeground = true;
		Zotero.Utilities.Internal.activate = patched;
		WPS.Util.log('foreground: Zotero.Utilities.Internal.activate 已接管（Windows 强制前置）');
	}

	/** 关停时还原（插件重载后再包一次，不叠层）。 */
	function unregister() {
		const current = Zotero.Utilities?.Internal?.activate;
		if (original && current && current.__wpsForeground) Zotero.Utilities.Internal.activate = original;
		original = null;
	}

	return { register, unregister, _internals: { normalizeHandle, raisePlan } };
})();
