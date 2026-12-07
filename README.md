# WPS Citation

[![已收录 Zotero 中文社区](https://img.shields.io/badge/Zotero中文社区-收录-CC2936)](https://zotero-chinese.com/plugins/#plugin=GenePad/wps-citation)
[![下载量](https://img.shields.io/github/downloads/GenePad/wps-citation/total?label=下载量)](https://github.com/GenePad/wps-citation/releases)

给 Zotero 加上 **WPS 文字（WPS Writer）的文献引用支持**。Zotero 官方的文字处理软件集成只有 Word、LibreOffice 和 Google Docs，没有 WPS——本插件把它补上：装好后 WPS 功能区多一个「**zotero citation in WPS**」选项卡，用法与 Word 版一致。

- 添加 / 编辑引文
- 添加 / 编辑参考文献列表
- 插入笔记、插入批注
- 文档首选项、刷新、取消引文链接

## 安装

1. 下载插件（单个 .xpi 文件，任选其一）：
   - [GenePad 直链](https://genepad.cn/release/wps-citation.xpi) —— 最新版 .xpi，境内访问速度较优；
   - [GitHub Releases](https://github.com/GenePad/wps-citation/releases/latest) —— 版本化 `wps-citation-<版本>.xpi` 与源码，GitHub 直连受限时可经加速镜像前缀下载。
2. Zotero → 工具 → 插件。

   ![Zotero 菜单栏「工具」下拉菜单里的「插件」](docs/screenshots/01-zotero-tools-plugins.png)

3. 点右上角的齿轮 → Install Plugin From File…。

   ![插件管理器右上角齿轮菜单里的 Install Plugin From File…](docs/screenshots/02-install-plugin-from-file.png)

4. 选中下载好的 xpi，点「打开」。

   ![文件选择框里选中的 wps-citation.xpi](docs/screenshots/03-select-xpi.png)

5. 装好了——列表里出现「WPS Citation」。重启 Zotero。没有别的步骤了——插件启动时会自动检测本机 WPS 并装好引用加载项（toast 提示一次）。

   ![插件列表里出现 WPS Citation](docs/screenshots/04-installed.png)

6. 完全退出 WPS（关掉所有 WPS 窗口），重新打开。

7. 打开文档时 WPS 会问一次「加载项 zotero-in-wps 首次加载，是否信任？」——点「确定」。

   ![WPS 文字弹出的「是否信任」提示](docs/screenshots/06-wps-trust-dialog.png)

之后在 WPS 文字里打开任意文档，功能区就有「zotero citation in WPS」选项卡。插引文时弹出的选择窗口属于 Zotero，操作期间保持 Zotero 在运行。

如果要更新、卸载或修复，在 编辑 → 设置 → 「WPS 文字引用」里进行：

![Zotero 设置里的「WPS 文字引用」面板](docs/screenshots/05-settings-pane.png)

## 使用

1. 点功能区顶部的「zotero citation in WPS」选项卡，进入引用插件。

   ![WPS 功能区里的「zotero citation in WPS」选项卡](docs/screenshots/07-ribbon-tab.png)

2. 把光标放到要引用的位置，点「添加/编辑引文」。

   ![选项卡里的「添加/编辑引文」按钮](docs/screenshots/08-add-citation.png)

3. 首次使用会让你选择参考文献格式，选好点 OK。

   ![Zotero 文档首选项：选择参考文献样式](docs/screenshots/09-choose-style.png)

4. 在弹出的 Zotero 引文框里搜索你要引用的文献，回车插入。

   ![Zotero 引文框：搜索要引用的文献](docs/screenshots/10-search-item.png)

5. 引文插到了光标处（这里用的是 Nature 格式，所以显示为编号）。

   ![光标处插入的引文](docs/screenshots/11-citation-inserted.png)

6. 文章的结尾，我们一般都要插入参考文献列表：把光标放到列表要出现的位置，点「添加/编辑参考文献列表」。

   ![选项卡里的「添加/编辑参考文献列表」按钮](docs/screenshots/12-add-bibliography.png)

7. 参考文献列表自动生成。

   ![生成后的参考文献列表](docs/screenshots/13-bibliography-inserted.png)

8. 如果你要更改参考文献的引用格式，点「文档首选项」，选择一个你需要的，点 OK。

   ![「文档首选项」里改选 APA 格式](docs/screenshots/14-change-style.png)

9. 全文的引文和参考文献列表自动更新成新格式。

   ![改成 APA 格式后的引文和参考文献列表](docs/screenshots/15-style-updated.png)

## 常见问题

**重启 WPS 后没有「zotero citation in WPS」选项卡？** 先到 Zotero 设置 → 「WPS 文字引用」点「重新安装 / 修复」，再完全退出并重开 WPS。修复会顺带处理两种 WPS 侧的禁用：① 安装目录 `office6\cfgs\oem.ini` 里写了 `JsApiPlugin=false`（部分企业/定制包默认关）——自动改回 `true`，目录需要管理员权限写不动时会给出手动步骤；② 曾对「是否信任」弹窗点了「否」导致加载项被静默禁用（WPS 从此不再询问）——把信任记录改回启用。本插件走 WPS 官方 JS 加载项通道，个人版免费可用——不需要 WPS 会员，也不需要专业版（需要专业版或会员的是 VBA 宏，与这里无关）。

## 推广

- **[GenePad.cn](https://genepad.cn)** — 基因质粒图谱查看和编辑的程序。

## 许可

[MIT](LICENSE)。开发、发布与诊断见 [AGENTS.md](AGENTS.md)。
