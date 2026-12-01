# AGENTS.md — WPS-Citation 开发指南（面向 agent）

Zotero 插件：给 WPS 文字（WPS Writer）装上与 Word 版同款的 Zotero 引用——「zotero citation in WPS」选项卡（添加/编辑引文、参考文献列表、笔记、批注、刷新、取消链接）。走 WPS 官方 JS 加载项通道：零 VBA、零联网、零管理员权限，个人版可用。

**仓库**：<https://github.com/GenePad/wps-citation>（GitHub org GenePad）。改代码前先读完本文件。

## 仓库地图

```
manifest.json             Zotero 10 清单（id wps-citation@local；update_url 指 GenePad/wps-citation
                          的 update.json——Zotero 10 对缺 update_url 的 manifest 直接判 invalid）
bootstrap.js              注册 chrome://wps-citation/content/，按依赖序 loadSubScript（util → wps → update → focus → index）
content/scripts/
  util.js                 日志/路径/pref（类型化 getter，ms 纪元存字符串）/toast——先加载，其余模块挂全局 WPS.*
  wps.js                  本体（WPS.Core）：WPS 检测 + jsaddons 安装器/卸载器 + jsapi 通道（oem.ini）
                          与信任记录（authaddin.json）修复（见坑 11）+ HTTP 端口自愈（ensureHttpServing，
                          见决策 9）+ /wps-citation/* 桥端点
  update.js               每周更新检查（WPS.Update）：GitHub Releases API → CDN 镜像下载 → Zotero 原生安装
  focus.js                Windows 强制前置（WPS.Focus）：包 Zotero.Utilities.Internal.activate，
                          ctypes AttachThreadInput 绕前台锁——见决策 8
  index.js                插件体：Zotero.WPSCitation.{version,checkUpdate,wpsStatus,wpsFix,wpsUninstall}
                          + 设置面板注册 + 生命周期
content/prefsPane.xhtml   设置面板片段（裸 XUL，绝不能带 <?xml?> 声明——见坑 5；「WPS 文字引用」+「插件更新」两组）
content/prefsPane.js      面板行为脚本（片段里的内联 <script> 不会执行，必须走 register 的 scripts: []）
content/wps-addon/        加载项本体（jsaddons 离线包，装机时原样复制到 WPS 的 jsaddons 目录）
  index.html + ribbon.xml + dialog.html + js/{config,html,dialog,document,protocol,ribbon}.js + images/*.svg
  js/config.js            装机时生成（内含配对令牌 token），不在 ADDON_FILES 清单里
prefs.js                  pref 默认值（autoUpdate/lastUpdateCheck；token 有意无默认——见文件内注释）
scripts/
  build-xpi.mjs           打包 + 校验 ADDON_FILES 与 wps-addon/ 目录一致（防漂移）
  check.mjs               全部 JS 语法检查（chrome 脚本 / ESM 两种目标）
tests/wps.test.mjs        离线全套：publish.xml 正则合并、ADDON_FILES 清单、oem.ini/jsapi 开关变换、
                          信任记录翻转、HTML→spans、域代码形态、对话框排队
.github/workflows/
  release.yml             tag vX.Y.Z → check → build → Release（wps-citation-<版本>.xpi）→ append update.json → 提交回 main
update.json               Zotero 原生更新清单（CI 维护；插件的每周检查读同一批 Release）
```

依赖关系：`wps.js` 的 `ADDON_FILES` 清单与 `content/wps-addon/` 实际内容、`build-xpi.mjs` 的校验三者必须一致——**增删 wps-addon 文件时只改 wps.js 的清单**，构建脚本会核对（不一致直接报错）。

## 架构关键决策（不要"简化"掉）

1. **三层分工——谁都不碰谁的地盘**：① 加载项本体 `content/wps-addon/` 跑在 WPS 自带 Chromium（Origin `file://`），实现 Zotero HTTP 集成协议的「文字处理器端」（Document.*/Field.* 命令集，域代码 `ITEM CSL_CITATION {…}` 线上形态 ↔ ` ADDIN ZOTERO_ITEM … ` 落盘形态，`fieldType Http↔Field` 互换）；② Zotero 侧 `content/scripts/wps.js`：安装器（`IOUtils.move` 到 jsaddons 目录 + `publish.xml` 正则合并登记，幂等）+ 桥端点 `/wps-citation/{ping,execCommand,respond,heartbeat,status,install,uninstall}`（`allowRequestsFromUnsafeWebContent: true`、text/plain 简单请求免预检、token 在查询串 `?t=`）；③ 设置面板「WPS 文字引用」分组。
2. **配对令牌**：pref `extensions.zotero.wps-citation.token`（40 位随机串，首次使用生成、永不轮换）——装好的加载项把它带在 config.js 里，**轮换等于每次重启断配对**。卸载时只撤 publish.xml 登记与 jsaddons 目录，不动 pref。
3. **桥端自己做事务槽位管理者**：Zotero 服务端从不复位 `HTTPIntegrationClient.inProgress`，远程客户端第二条命令起永远拿 503——所以 `tx` 事务状态记在 wps.js 里，Document.complete 后主动 `finish()` 复位，靠加载项 5s 心跳识别「WPS 中途被关掉」的僵尸事务（`abandon()`），并重置 `sendCommandPromise` 命令链（见坑 2）。
4. **加载项发现 Zotero 的方式**：桥基址先试上次用过的端口，再扫 Zotero 官方端口段 23119–23131（Connector 与本插件同段；`httpServer.enabled` 关闭时什么都扫不到，端点根本不存在）。令牌校验失败回 403 + 中文修复指引；协议层把 403 归类为「配对失效」、连不上归类为「无法连接 Zotero」。
5. **选项卡刻意不叫「Zotero」**：`%APPDATA%\Microsoft\Word\STARTUP\` 里的 Word 模板（官方 `Zotero.dotm`）会被 WPS 兼容加载成英文「Zotero」选项卡，重名会混淆排查——所以叫「zotero citation in WPS」；功能标签用「参考文献列表」（不用旧称「书目」）。
6. **幂等安装器 + 启动自动安装**：内容已正确且登记无误时什么都不动（WPS 对内容变化会重新弹「已被修改，是否继续加载」，无谓重写等于每次修复都让用户多点一次确认）。`force:true` 才无条件重写。先写 `<dir>.tmp` 再 `IOUtils.move(tmp, dir, {noOverwrite:true})`（Gecko 140 无 IOUtils.rename）。**启动自动安装**（`ensureInstalled()`，启动约 8s 后跑）：检测到 WPS 且加载项不健康（缺失/被改动/版本过旧——含本插件升级；jsapi 被关、信任记录被禁也算不健康）就自动装好并 toast 一次；healthy / 没装 WPS 时静默。**jsapi/信任记录的修复与文件重写解耦**——只修开关时不重写加载项文件（不触发「已被修改」弹窗）。受 pref `autoInstall`（默认 true）把关——**`uninstall()` 必须把它关掉**（否则卸载会在下次启动被装回来），`install()` 把它重新打开（「重新安装/修复」=「撤销卸载」）。首次装插件 → 重启 Zotero → 自动装好，全程零设置操作。
7. **双更新通道**：① Zotero 原生更新器读 manifest 的 `update_url`（指向本仓库 main 的 `update.json`，CI 在 tag 构建时 append 新版本条目并提交回 main）；② 插件自带的每周检查（`update.js`，pref `autoUpdate` 默认开、`lastUpdateCheck` 记时间戳）走 Releases API，发现新版 toast 后**自动下载安装**，下载依次试 gh-proxy.com / ghfast.top / ghproxy.net CDN 前缀、GitHub 直连兜底（镜像优先——直连在部分网络被墙或最慢，2026-11 实测 gh-proxy 1.9s vs 直连 7.9s）。设置面板「插件更新」提供手动检查 + 下载安装 + 发行说明渲染（markdown 先整体 HTML 转义再打标，杜绝注入）。`lastUpdateCheck` 是 ms 纪元——**必须存字符串 pref**（setIntPref 是 int32，Date.now() 会静默回绕）。
8. **Windows 强制前置集成对话框（focus.js 包 activate()）**：「文档首选项」「引注对话框」等全是 **Zotero 侧窗口**（`Zotero.Integration.displayDialog` → `Zotero.Utilities.Internal.activate(win)`），而 activate 的 Windows 分支只有 `win.focus()`+任务栏闪烁——前台锁不让后台进程抢前台，用户正点在 WPS 里，对话框就被压在 WPS 后面（时好时坏全看 Windows 是否恰好授权；mac/Linux 分支都有 ctypes 实现，Windows 是 Zotero 自己的缺口）。修法：插件启动时**包一层** `Zotero.Utilities.Internal.activate`（`__wpsForeground` 标记防叠层，shutdown 还原），js-ctypes 补上：`nsIBaseWindow.nativeHandle` 取 HWND → `AttachThreadInput(自己, 前台线程)` 借身份 → `SetForegroundWindow`（被拒再 `BringWindowToTop`；仍被拒则短暂 `HWND_TOPMOST` 盖上去 900ms 后落回）——核心是**只包 Zotero「想让某窗口到前面」的调用点，不改语义**，ctypes 失败静默退化原行为。HWND 归一化（`normalizeHandle`）与线程决策（`raisePlan`）是纯函数，离线可测。
9. **HTTP 端口自愈 + 报错分类（v1.3.0）**：Zotero core 起 HTTP server 绑定失败（端口被占——WSL mirrored 里 Windows 侧 Zotero、第二个 Zotero、其他程序）时**只记一条日志**，用户看到的就是 WPS 里「无法连接 Zotero」。本插件两层兜底：① Zotero 侧 `WPS.Core.ensureHttpServing()`（index.js 启动 5s 后跑；`install()` 手动修复时也跑）——先 `await Zotero.initializationPromise` 保证 core 的 init 已发生，桥不在应答就 `Zotero.Server.close()` + `init(port)` 按候选顺序（原端口→pref 端口→23119-23131 升序，`portCandidates` 纯函数）搬到空位（占用探测用 `nsIServerSocket` loopback 绑定，与 core 的 httpd 同构；`Zotero.Server.Endpoints` 注册表独立于 socket 生命周期，重启不丢端点）。**不写 `httpServer.port` pref**——占用是一时的，迁移只管本次会话，23119 空出来重启自然回默认，浏览器 Connector 始终默认连 23119。迁移**对用户静默**（v1.3.1 起，不 toast 不进修复消息；结果记在 `http.migrated` 供诊断，只留日志）；`overview()` 新增 `http` 体检块（enabled/prefPort/port/serving/migrated，curl status 可见）。`httpServer.enabled=false` 是用户自己的选择：**不代开**，走 nextSteps 给手动指引。② 加载项侧 `protocol.js` 的发现顺序 = 上次成功地址 → `config.js` 带来的装机端口提示（`portCandidates` 之外的自定义端口也能先试到）→ 端口段扫描；扫完没找到时 `classify()` 把结果分类（`offline` 拒连/超时——超时多半是代理吞包、`foreign` 有服务无桥、`expired` 403），每种 verdict 配各自的解法文案 + 实测摘要（试了几个地址、哪个端口什么状态）。`candidateOrigins`/`classify`/`portOf` 纯函数，离线可测。
## /wps-citation/* 端点（令牌守卫，查询串 `?t=`）

`POST http://127.0.0.1:23119/wps-citation/<op>?t=<pref extensions.zotero.wps-citation.token 的值>`（Zotero 换端口时扫 23119-23131）：

- `ping` — 最轻量握手探针（200+{ok, zotero, addon, plugin, busy} / 403=令牌错）
- `execCommand` — 开始一次引用操作（事务第一条命令随响应返回）
- `respond` — 回传上一条命令的执行结果，领下一条；Document.complete 后事务复位
- `heartbeat` — 事务期间 5s 一次的心跳（WPS 中途关闭时 Zotero 借此收尾）
- `status` — 全量状态（healthy/issues/wps/addon/installed/upToDate/registered/jsapi/auth），curl 可驱动做实机自检
- `openUrl {url}` — 用系统默认浏览器打开 http(s) 网页（加载项「帮助」按钮 → genepad.cn/wps-citation；scheme 白名单校验）
- `install {force?}` / `uninstall` — 与设置面板按钮同一代码路径

## 构建与测试

```bash
node scripts/check.mjs        # 语法检查（改完任何 .js 先跑这个）
node scripts/build-xpi.mjs    # 产出 wps-citation.xpi（自带 ADDON_FILES 清单校验）
node tests/wps.test.mjs       # 离线全套（无需 Zotero、无需 WPS）
```

实机部署（拷 xpi 装进 Zotero）：**Zotero 必须在安装前完全退出**（add-on 数据库只在启动时读）；实机验证用 `curl POST /wps-citation/status`（令牌读 profile 的 prefs.js 里 `extensions.zotero.wps-citation.token`）。改完 wps-addon 后记得：安装器幂等——实机上要点「一键安装」或 curl install 才会把新文件落进 jsaddons 目录。

## 发布

- bump `manifest.json` 与 `package.json` 两处版本（必须一致；测试的 `_internals` 不依赖版本）→ 提交 → `git tag vX.Y.Z && git push origin vX.Y.Z`。
- GitHub Actions（release.yml）自动：语法检查 → 构建 → **发布 Release**（资产 `wps-citation-<版本>.xpi`，自动生成 release notes）→ 把新版本 append 进 `update.json` 并提交回 main（commit message `chore: update.json for vX.Y.Z [skip ci]`）。update.json 的条目保留旧版本（老安装才能找到下一跳）。
- 调试更新流：插件侧 `checkUpdate({forceVersion:'0.0.1'})` 可强制走「有新版」分支（面板手动检查不暴露 forceVersion——临时改 prefsPane.js 或用 Zotero 的 runJS）；`{install:true}` 实测下载安装。

## 实机踩过的坑（每条都花过 30 分钟以上）

1. **Zotero 10 的 manifest 必须 `applications.zotero.update_url`**：对缺失 update_url/strict_max_version/id 的 manifest 直接判 invalid，安装报"可能不兼容"。
2. **HTTP 集成的 `sendCommandPromise` 命令链会被死掉的事务毒化（产品级）**：`Zotero.HTTPIntegrationClient.sendCommand` 把每条新命令 `.then()` 在全局 `sendCommandPromise` 链尾；事务中途客户端消失（WPS 被杀/加载项刷新）后，链子停在「永远等不到应答」的那条命令上，**下一个事务的每条命令都永远发不出来**——症状：abandon 正常触发、`refresh (docId)` 有日志、但「first command -> …」永远不出现，execCommand 挂到 HTTP 超时。修复：`abandon()`/`finish()` 里重置 `client.sendCommandPromise = Zotero.Promise.resolve(); client.deferredResponse = null;`（`resetCommandChain()`）。诊断靠给 sendResponse 捕获加日志（「first command -> …」/「extra sendResponse … dropped」）。
3. **wps.ShowDialog 的三个坑**：① 主页面 `setItem` 到对话框页可见有 60–150ms 延迟——dialog.html 启动时读不到参数必须**等**（最多 2s，等不到就显示失败页并按取消回传），自关会让主页面干等；② 上一个对话框**尚未真正消失**就请求下一个，WPS 会在拆旧窗口时把新窗口连带关掉（新窗口出现 ~60ms 后自己消失，实机录得）——修复=主页面排队：等 pagehide 标记（`.closed` 键）或心跳（`.alive` 键 250ms/次）停了，再 +500ms 余量才弹下一个；③ 页面没有焦点时回车/Esc 被 WPS 的 Qt 层原生处理（直接关窗、结果丢失）——心跳停了以后主页面按取消收尾（≤4s），不再干等。返回值语义对齐 Zotero 10 `integration.js`：OK_CANCEL 取消=0/确定=1，YES_NO_CANCEL 0/1/2（取消/否/是），关窗=取消。
4. **jsaddons 安装与信任弹窗**：`IOUtils.rename` 不存在（Gecko 140）→ `IOUtils.move(tmp, dir, {noOverwrite: true})`；`publish.xml` 用正则合并（bootstrap 沙箱没有 DOMParser），保留他人条目与注释；信任授权记录在 `authaddin.json`（内容加密，无法预置免确认）；首次加载「是否信任」/内容变化「是否继续加载」弹窗类名 `Qt5QWindow`/标题「WPS 文字」，**UIA 桌面子窗口列表看不到 Qt 弹窗，必须 EnumWindows（按 exe 过滤）再按句柄接 UIA**，`invoke()` 点「确定」可靠。测试注入（改 jsaddons 内容）必触发「已被修改」弹窗；安装器做成幂等（healthy 且非 force 不动文件）避免无谓弹窗。**坑中坑**：`%APPDATA%\Microsoft\Word\STARTUP\` 里的 Word 模板（官方 `Zotero.dotm`、第三方 dotm）会被 WPS 兼容加载成英文「Zotero」选项卡（个人版无 VBA 跑不动 dotm——这正是「WPS 里 Zotero 坏了」的真身之一），排查重复选项卡先看这里。
5. **设置面板片段绝不能带 `<?xml?>` 声明**：Zotero 把 pane src 当片段嵌进自己的包装文档解析（`defaultXUL:true`），文档中部的 XML 声明会让解析抛 `not well-formed XML`（只出现在 stderr），面板整页空白且无 UI 提示。片段直接裸写 XUL（`html:` 前缀用 HTML），注册时带 `defaultXUL: true`；**内联 `<script>` 不会执行**，行为脚本必须走 register 的 `scripts: []`；`Zotero.PreferencePanes` 在插件 startup 时刻可能尚未定义——「尝试 + 轮询重试」（index.js 的 ensurePrefsPane）。
6. **`nsIWindowsRegKey.open()` 是 void 方法**——IDL 里 `open()` 原地打开接收者、无返回值，`key = rk.open(...)` 把 undefined 赋给 key，下一行 `key.childCount` 立即 TypeError（被外层 catch 吞掉变静默死代码）。正解：语句式 `rk.open(...)` 后直接用 rk 本身；`readStringValue` 对缺失值抛异常——逐值 try/catch，否则任何一个无 DisplayName 的卸载项都会中断整个枚举；企业版 NSIS 是 32 位进程，每机器安装项落在 WOW64 视图，需显式补扫 `HKLM\Software\WOW6432Node\...`。
7. **`WPS.Util.joinPath` 必须保留 POSIX 绝对路径的首个 `/`**：'/' 拆段后 PathUtils.join 会把 `/home/...` 变成相对路径（WSL 实弹；Windows 永远察觉不了——绝对路径是含反斜杠的单段）。util.js 的实现已带首段手工重锚，别"简化"掉。
8. **Linux（WSL）实弹**：WPS 官方 deb/rpm 固定装在 `/opt/kingsoft/wps-office`（二进制 `office6/wps`），jsaddons 落 `~/.local/share/Kingsoft/wps/jsaddons`（XDG_DATA_HOME 优先）——机制与 Windows 同构（实测：检测/安装/信任弹窗/引文写入全链路跑通）。WSL mirrored 网络下 23119 可能被 Windows 侧 Zotero 占用（端口镜像共享）——v1.3.0 起 `ensureHttpServing()` 会自动把 WSL 侧 Zotero 搬到扫描段内空闲端口（见决策 9），不再需要手动改 pref。
9. **payload 增文件必须同步清单**：wps.js 的 ADDON_FILES 与 wps-addon/ 目录、build-xpi.mjs 的校验、tests/wps.test.mjs 的清单断言——不一致会在构建/测试时直接报错（这是特性，别绕过）。
10. **端到端自动化的工具链教训**（历史：%LOCALAPPDATA%\Temp\wpsfix-tools\）：① 驾驭 Zotero 窗口用 e2e eval 钩子，驾驭加载项页面用本地中枢 hub（长轮询下发 JS）+ 注入的 e2e-harness.js；**hub 必须按页面 id 路由**——WPS 重启后旧页面的死轮询会把命令抢走丢掉；② 模拟客户端直接打 `execCommand/respond` 可以完全脱离页面验证 busy/挂起/恢复，比在页面里拦 `ZW.Doc.dispatch` 稳得多；③ 强杀 WPS 后下一次启动可能整个卡死（有进程无窗口），要「杀到进程归零 + 30s 没见到页面登记就再杀一次重启」；④ **人在机器前时 PIL ImageGrab 截屏可用**（离开/锁屏会话才是「句柄无效」），CUA 按窗口 pid 绑定，别绑到无窗口的渲染进程；WPS 功能区选项卡不在 UIA 树里，按截图坐标真点。⑤ **先截图确认再动进程**——「无窗口」多数是绑错了 pid，不是卡死；强杀会把用户正开着的 WPS 连人带文档一起带走（实机教训）。
11. **「WPS 没启用 jsapi/JSA」有两道闸，别只查文件**：① 安装目录 `office6\cfgs\oem.ini` 的 `[Support] JsApiPlugin`——官方启用写法就是把它设为 `true`；**新版个人版没有该配置、通道默认开**（实测 12.1 个人版的 oem.ini 全是安装器加密残留、根本没有 [Support] 段），企业/定制包才可能显式 false。只有明确 false 才在启动自动路径写；「有文件没配置」留给手动修复补显式 true（不动没坏的配置）。oem.ini 装在 Program Files（企业版）时写不进去＝需要管理员，带手动指引不抛错。文件字节安全：UTF-8 严格解码失败退 latin1（解码/编码是恒等变换，GBK 注释原样保留），写入内容纯 ASCII，CRLF/LF 跟随原文件。② 信任记录 `jsaddons\authaddin.json`：对「是否信任」弹窗点「否」→ 条目 `enable=false`，**WPS 从此静默禁用、永不再问**（论坛与实机共同结论）——改回 true 即恢复。两道都在 `overview()` 里体检（issues/jsapi/auth 字段），修复与文件重写解耦（见决策 6）。
12. **替换 profile 里的已装 xpi 不一定生效——Gecko 的 XPIState 缓存会「原样信任旧状态」（实机 1.3.0 部署踩坑）**：Zotero 完全退出后把新 xpi 覆盖 `%APPDATA%\Zotero\Zotero\Profiles\<p>\extensions\<id>.xpi` 再启动，跑起来的可能仍是旧版（`addonStartup.json.lz4` 记着旧文件的形态，启动扫描没把替换当变更；`extensions.json` 的 version 也停在旧值）。症状：`/wps-citation/ping` 报的 `plugin` 版本不对、新端点行为缺失。可靠做法（按优先级）：① GUI「工具 → 插件 → ⚙ → Install Plugin From File」（走 AddonManager 正规安装，立刻更新状态）；② 退出 Zotero 后**删 `addonStartup.json.lz4`（及 .bak，纯缓存可再生成）**再启动——实测必生效。另：xpi 里的 manifest.json 可以 `unzip -p <xpi> manifest.json` 现场核实版本；curl 无 body 的 POST 会被 Zotero 回 400「Content-length not provided」，探活必须带 `-d '{}'`。

## 约定

- Zotero 侧脚本共享一个 sandbox：bootstrap 建 `ctx`（并 `ctx.ctx = ctx`，因为子脚本看得到目标属性、看不到绑定本身）；`WPS` 全局对象由 util.js 首行 `var WPS = {}` 创建，后续模块挂 `WPS.<Name>`（Util/Core，按加载序）。
- 用户可见的 Zotero 侧 API 是 `Zotero.WPSCitation`（wpsStatus/wpsFix/wpsUninstall）——设置面板跨 sandbox 调它。
- 中文优先：所有 UI 文案与提示词中文；代码注释中英混排可接受。
- 保持零运行时依赖：构建/测试只用 Node 内置。
