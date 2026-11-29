# WPS Citation

[Zotero](https://www.zotero.org/) 引用 × WPS 文字：给 WPS Writer 装上与 Word 版同款的 Zotero 引用插件——功能区出现「**zotero citation in WPS**」选项卡：添加/编辑引文、添加/编辑参考文献列表、插入笔记、插入批注、文档首选项、刷新、取消链接。

走 WPS 官方 **JS 加载项**通道：个人版可用、不需要 VBA、不联网、不需要管理员权限。写出的引文域与 Word 版 Zotero 插件逐字节同构——在 Word 和 WPS 之间来回改同一篇文档都能识别。

> 选项卡刻意不叫「Zotero」：`%APPDATA%\Microsoft\Word\STARTUP\` 里的 Word 模板（官方 `Zotero.dotm`）会被 WPS 兼容加载成英文「Zotero」选项卡，重名会混淆排查。

本插件由 [dsh-in-zotero](https://github.com/Masterchiefm/dsh-in-zotero) 0.1.35 的「WPS 文字引用」功能独立而成（0.1.36 起该插件只留提示词指引本仓库）。

## 安装

1. 下载 [`wps-citation-1.0.2.xpi`](https://github.com/GenePad/wps-citation/releases/latest)（Release 资产），Zotero → 工具 → 插件 → 齿轮 → Install Plugin From File。
2. 重启 Zotero——**没有别的步骤了**：插件启动时会自动检测本机 WPS 并把引用加载项装好（toast 提示一次）。
3. 完全退出 WPS（关掉所有 WPS 窗口），重新打开。
4. 打开文档时 WPS 会弹一次「加载项 zotero-in-wps 首次加载，是否信任？」——点「确定」。

之后在 WPS 文字里打开任意文档，功能区即出现「zotero citation in WPS」选项卡。插引文时弹出的选择窗口属于 Zotero，操作期间保持 Zotero 在运行。

**设置面板**（设置 → 「WPS 文字引用」）只做三件事：看安装状态、卸载、重新安装/修复——平时无需进入。「卸载」会同时关闭启动自动安装（否则下次启动会装回来），「重新安装 / 修复」把它重新打开。**平台支持**：Windows 与 Linux（官方 deb/rpm 包，装在 `/opt/kingsoft/wps-office`，实测 WPS Office 12.1.2 / WSL Ubuntu 22.04）；macOS 尚未实测支持。

## 自动更新

两层机制，与 [dsh-in-zotero](https://github.com/Masterchiefm/dsh-in-zotero) 完全同款：

- **每周自动检查**（默认开启，可在设置 → 「插件更新」关闭）：启动约 90 秒后静默查 GitHub Releases，发现新版本自动**下载并安装**——下载依次尝试 gh-proxy.com / ghfast.top / ghproxy.net CDN 镜像、GitHub 直连兜底（镜像优先：直连在部分网络下被墙或最慢），重启 Zotero 生效。
- **手动检查更新**：设置 → 「插件更新」→「检查更新」——显示当前版本、远端最新版本与远端发行说明（Markdown 渲染，链接用 Zotero 打开），「下载并安装」走同一条 CDN 链。
- Zotero 原生更新器也在并行工作（manifest 的 `update_url` 指向本仓库 `update.json`，与上面读的是同一个清单）。

## 从 dsh-in-zotero 迁移

- dsh-in-zotero 0.1.36+ 不再带 WPS 功能；`zotero_wps_fix` 工具移除，dsh 会话里 agent 只会引导用户安装本插件。
- 装好本插件后**自动重新配对**（本插件用自己的配对令牌，与旧插件无关）；WPS 会再弹一次「已被修改，是否继续加载」，点「确定」。
- 文档里已经插入的引文域不受任何影响。

## 开发

```bash
node scripts/check.mjs        # 语法检查
node scripts/build-xpi.mjs    # 打包 wps-citation.xpi（校验加载项文件清单）
node tests/wps.test.mjs       # 离线测试（无需 Zotero / WPS）
```

仓库布局、架构决策与实机坑全集见 [AGENTS.md](AGENTS.md)。

## 发布

三步（CI 自动完成其余）：

1. `manifest.json` 与 `package.json` 两处版本号同步改；
2. 提交并打 tag：`git tag vX.Y.Z && git push origin vX.Y.Z`；
3. GitHub Actions（`.github/workflows/release.yml`）自动：语法检查 → 构建 → 发布 Release（`wps-citation-<版本>.xpi`）→ 把新版本 append 进根目录 `update.json` 并提交回 main（Zotero 原生更新器与插件内每周检查读它）。

## 诊断

`POST http://127.0.0.1:23119/wps-citation/status?t=<token>`——token 在 Zotero profile 的 `prefs.js`（`extensions.zotero.wps-citation.token`）。返回加载项安装/登记/健康状态；`install {force:true}` / `uninstall` 与设置面板按钮同一代码路径。Zotero 换端口时扫 23119-23131。

## 许可

[MIT](LICENSE)
