// Offline tests for the WPS Zotero add-in's pure logic — no WPS, no Zotero.
//
//   1. content/scripts/wps.js : publish.xml merge (the add-in
//      registry WPS reads), and the ADDON_FILES manifest against the directory.
//   2. content/wps-addon/js/{html,document}.js : HTML → text +
//      formatting spans, wire/stored field codes, fieldType Field↔Http swap.
//
// Both files are classic scripts meant for foreign hosts (a Zotero bootstrap
// sandbox / a WPS add-in page), so they are loaded into a vm context with the
// few globals they expect. HTML parsing in tests uses a minimal DOM built here
// (html.js only needs nodeType/localName/childNodes/getAttribute/textContent).
//
// Usage: node tests/wps.test.mjs

import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const ADDON_DIR = path.join(ROOT, 'content', 'wps-addon')

let failed = 0
let total = 0
function check(name, ok, detail = '') {
	total += 1
	if (!ok) failed += 1
	console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

// ---------------------------------------------------------------- wps.js (Zotero side)

const zoteroCtx = vm.createContext({
	WPS: { Util: { log() {} } },
	ctx: { rootURI: 'chrome://wps-citation/content/', VERSION: '0.0.0-test' },
	TextDecoder, TextEncoder, // Zotero 的 chrome 沙箱也有这两个全局（decodeIni 依赖）
})
vm.runInContext(read('content/scripts/wps.js'), zoteroCtx)
const Core = zoteroCtx.WPS.Core
const { rewritePublish, findPublishEntry, addonElement, publishItems } = Core._internals

const OTHER = '<jsplugin name="other-addon" type="et" url="other-addon_1.2.3" version="1.2.3" enable="enable_dev" install="null" customDomain=""/>'
const ONLINE = '<jspluginonline name="devtool" type="wps" url="http://127.0.0.1:3889/" debug="" enable="enable_dev" install="null" customDomain=""/>'
const OURS = addonElement()

console.log('\n--- publish.xml merge ---')
const fresh = rewritePublish('', OURS)
check('empty file → only our entry', fresh === `<jsplugins>\n    ${OURS}\n</jsplugins>\n`, JSON.stringify(fresh))
const merged = rewritePublish(`<jsplugins>\n    ${OTHER}\n    <!-- keep me -->\n</jsplugins>\n`, OURS)
check('ours goes first, other add-ins and comments survive in order',
	merged === `<jsplugins>\n    ${OURS}\n    ${OTHER}\n    <!-- keep me -->\n</jsplugins>\n`, JSON.stringify(merged))
const replaced = rewritePublish(`<jsplugins><jsplugin name="zotero-in-wps" type="wps" url="zotero-in-wps_0.9.0" version="0.9.0" enable="enable_dev" install="null" customDomain=""/>${OTHER}</jsplugins>`, OURS)
check('stale own entry is replaced, never duplicated',
	publishItems(replaced).filter(item => item.includes('zotero-in-wps')).length === 1 && replaced.includes(OTHER), JSON.stringify(replaced))
const uninstalled = rewritePublish(merged, null)
check('uninstall keeps everyone else', uninstalled === `<jsplugins>\n    ${OTHER}\n    <!-- keep me -->\n</jsplugins>\n`, JSON.stringify(uninstalled))
check('uninstall with nobody left → empty table', rewritePublish(fresh, null) === '<jsplugins>\n</jsplugins>\n')
const online = rewritePublish(`<jsplugins>${ONLINE}${OTHER}</jsplugins>`, OURS)
check('debug-mode jspluginonline entries are preserved', online.includes(ONLINE) && online.includes(OTHER) && online.indexOf(OURS) < online.indexOf(ONLINE))

const entry = findPublishEntry(merged)
check('findPublishEntry reads url/version', entry?.url === 'zotero-in-wps_1.0.0' && entry?.version === '1.0.0', JSON.stringify(entry))
check('findPublishEntry → null when absent', findPublishEntry(`<jsplugins>${OTHER}</jsplugins>`) === null)
check('addonElement matches the official offline shape', /^<jsplugin name="zotero-in-wps" type="wps" url="zotero-in-wps_1\.0\.0" version="1\.0\.0" enable="enable_dev" install="null" customDomain=""\/>$/.test(OURS), OURS)

console.log('\n--- jsapi switch (oem.ini) & trust record ---')
const { entryDisabled, oemIniJsapiState, oemIniEnableJsapi, decodeIni, encodeIni, reEnableAuthEntries } = Core._internals

check('publish entry enable attr: only false/0/disable/disabled count as disabled',
	entryDisabled('<jsplugin name="zotero-in-wps" enable="false"/>')
	&& entryDisabled('<jsplugin name="zotero-in-wps" enable=" 0 "/>')
	&& entryDisabled('<jsplugin name="zotero-in-wps" enable="DISABLED"/>')
	&& !entryDisabled(OURS) && !entryDisabled('<jsplugin name="zotero-in-wps" enable="true"/>')
	&& !entryDisabled('<jsplugin name="zotero-in-wps"/>'), 'enable_dev / true / missing must stay enabled')

check('state: no file / no [Support] / commented or foreign keys → absent',
	oemIniJsapiState('').state === 'absent'
	&& oemIniJsapiState('[setup]\r\nk=1\r\n').state === 'absent'
	&& oemIniJsapiState('[Support]\r\n; JsApiPlugin = false\r\n').state === 'absent'
	&& oemIniJsapiState('[Other]\r\nJsApiPlugin = false\r\n').state === 'absent')
check('state: value tolerance — case, spaces, quotes; only true/1 enabled',
	oemIniJsapiState('[Support]\r\nJsApiPlugin = FALSE\r\n').state === 'disabled'
	&& oemIniJsapiState('[support]\r\n  jsapiplugin="1"\r\n').state === 'enabled'
	&& oemIniJsapiState('[Support]\r\nJsApiPlugin = True\r\n').state === 'enabled'
	&& oemIniJsapiState('[Support]\r\nJsApiPlugin =\r\n').state === 'disabled'
	&& oemIniJsapiState('[Support]\r\nJsApiPlugin = 0 \r\n').state === 'disabled')

const CRLF_FILE = '; setup comment\r\n[setup]\r\nk=v\r\n\r\n[Support]\r\nJsApiPlugin = false\r\n[other]\r\nx=1\r\n'
const flipped = oemIniEnableJsapi(CRLF_FILE)
check('enable: explicit false flips in place, everything else untouched, idempotent',
	flipped.changed === true
	&& flipped.text === '; setup comment\r\n[setup]\r\nk=v\r\n\r\n[Support]\r\nJsApiPlugin = true\r\n[other]\r\nx=1\r\n'
	&& oemIniEnableJsapi(flipped.text).changed === false, JSON.stringify(flipped.text))
check('enable: key missing → inserted at the end of the [Support] section, before trailing blanks',
	oemIniEnableJsapi('[Support]\r\nFirst = 1\r\nJsApiShowWebDebugger = true\r\n\r\n[Server]\r\nu=http://x\r\n').text
		=== '[Support]\r\nFirst = 1\r\nJsApiShowWebDebugger = true\r\nJsApiPlugin = true\r\n\r\n[Server]\r\nu=http://x\r\n')
check('enable: no [Support] → appended section keeps the file’s own EOL style and trailing newline',
	oemIniEnableJsapi('[setup]\r\nk=v\r\n').text === '[setup]\r\nk=v\r\n[Support]\r\nJsApiPlugin = true\r\n'
	&& oemIniEnableJsapi('[setup]\nk=v').text === '[setup]\nk=v\n[Support]\nJsApiPlugin = true\n')
check('enable: empty file → a minimal [Support] section',
	oemIniEnableJsapi('').text === '[Support]\nJsApiPlugin = true\n')

check('ini bytes: UTF-8 round trip is lossless; latin1 fallback keeps non-UTF-8 bytes exact',
	(() => {
		const utf = new TextEncoder().encode('a=1\r\n[Support]\r\nJsApiPlugin=false')
		const d = decodeIni(utf)
		return d.latin1 === false && [...encodeIni(d.text, d.latin1)].every((b, i) => b === utf[i])
	})() && (() => {
		// '; <两个 GBK 字节>\r\n[S]\r\n' — UTF-8 严格解码必须失败，退 latin1
		const gbk = new Uint8Array([0x3b, 0x20, 0xc4, 0xe3, 0x0d, 0x0a, 0x5b, 0x53, 0x5d, 0x0d, 0x0a])
		const d = decodeIni(gbk)
		const out = encodeIni(oemIniEnableJsapi(d.text).text, d.latin1)
		return d.latin1 === true && out[0] === 0x3b && out[2] === 0xc4 && out[3] === 0xe3
			&& [...gbk].every((b, i) => out[i] === b) // 追加段之前，原字节一个不动
	})())

check('authaddin: flips only our own enable=false entries back to true', (() => {
	const data = {
		wps: {
			a: { name: 'zotero-in-wps', enable: false, isload: false },
			b: { name: 'other', enable: false },
			namelist: 'ab',
		},
		et: { c: { name: 'zotero-in-wps', enable: true } },
	}
	const n = reEnableAuthEntries(data)
	return n === 1 && data.wps.a.enable === true && data.wps.a.isload === false
		&& data.wps.b.enable === false && data.et.c.enable === true
})())

console.log('\n--- http port self-heal (Zotero side) ---')
const { portCandidates } = Core._internals
const range23119 = [23119, 23120, 23121, 23122, 23123, 23124, 23125, 23126, 23127, 23128, 23129, 23130, 23131]
check('portCandidates: server never started → pref port first, then the range ascending',
  JSON.stringify(portCandidates(23119, null)) === JSON.stringify(range23119))
check('portCandidates: non-default pref port goes first, range stays ascending without dupes',
  JSON.stringify(portCandidates(23120, null)) === JSON.stringify([23120, 23119, 23121, 23122, 23123, 23124, 23125, 23126, 23127, 23128, 23129, 23130, 23131]))
check('portCandidates: the port a broken server claimed is tried before the pref, then the rest',
  JSON.stringify(portCandidates(23119, 23125)) === JSON.stringify([23125, 23119, 23120, 23121, 23122, 23123, 23124, 23126, 23127, 23128, 23129, 23130, 23131]))
check('portCandidates: out-of-range custom pref port is kept ahead of the official range',
  JSON.stringify(portCandidates(23456, null)) === JSON.stringify([23456, ...range23119]))
check('portCandidates: junk input never yields a candidate', JSON.stringify(portCandidates(null, null)).startsWith('[' + range23119[0]))

console.log('\n--- ADDON_FILES manifest ---')
const walk = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
	const rel = prefix ? `${prefix}/${entry.name}` : entry.name
	return entry.isDirectory() ? walk(path.join(dir, entry.name), rel) : [rel]
})
const onDisk = walk(ADDON_DIR).sort()
const expected = [...Core.ADDON_FILES, 'js/config.js'].sort() // config.js is generated at install time
check('ADDON_FILES + generated config.js == wps-addon/ contents', JSON.stringify(onDisk) === JSON.stringify(expected),
	`missing from manifest: ${onDisk.filter(rel => !expected.includes(rel))}; listed but absent: ${expected.filter(rel => !onDisk.includes(rel))}`)
/** Cheap well-formedness check: paired tags must nest, void/self-closing tags stand alone. */
function tagsBalance(xml) {
	const VOID = new Set(['meta', 'link', 'br', 'img', 'hr', 'input'])
	const stack = []
	for (const match of xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<([A-Za-z][\w:-]*)(?:"[^"]*"|'[^']*'|[^'">])*?(\/?)>|<\/([A-Za-z][\w:-]*)\s*>/g)) {
		if (match[3]) {
			if (stack.pop() !== match[3]) return false
		}
		else if (!match[2] && !VOID.has(match[1])) stack.push(match[1])
	}
	return stack.length === 0
}

check('index.html references every script that exists', ['config', 'html', 'dialog', 'document', 'protocol', 'ribbon'].every(name => read('content/wps-addon/index.html').includes(`js/${name}.js`)))
check('ribbon.xml / dialog.html markup is balanced', tagsBalance(read('content/wps-addon/ribbon.xml')) && tagsBalance(read('content/wps-addon/dialog.html').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '')))
const ribbonXml = read('content/wps-addon/ribbon.xml')
const ribbonJs = read('content/wps-addon/js/ribbon.js')
check('ribbon: 关于 is a small button, 帮助 sits below it in the same group',
	/<group id="zoteroWpsAboutGroup" label="关于与帮助">\s*<button id="btnAbout"[^>]*label="关于"(?![^>]*size="large")[^>]*\/>\s*<button id="btnHelp" label="帮助"/.test(ribbonXml))
check('ribbon: every button id maps to an icon, including the gear for 文档首选项 and help for 帮助',
	[...ribbonXml.matchAll(/<button id="(btn\w+)"/g)].every(([, id]) => new RegExp(`^\\s+${id}: 'images/`, 'm').test(ribbonJs.slice(ribbonJs.indexOf('function GetImage')))))
check('ribbon: prefs icon is a gear (no sun rays), help icon exists and is referenced',
	!read('content/wps-addon/images/prefs.svg').includes('M16 4.5v3.2') && fs.existsSync(path.join(ADDON_DIR, 'images/help.svg')) && ribbonJs.includes("btnHelp: 'images/help.svg'"))
check('ribbon: help opens the official site via the bridge openUrl op',
	ribbonJs.includes("const HELP_URL = 'https://genepad.cn/wps-citation'") && ribbonJs.includes("ZW.Protocol.openUrl(HELP_URL)")
	&& read('content/scripts/wps.js').includes("'openUrl'") && /launchURL/.test(read('content/scripts/wps.js')))
check('ribbon: help prefers the WPS-owned ShowDialog window (never behind WPS), system browser only as last resort',
	ribbonJs.includes('async function openHelp')
	&& ribbonJs.includes("wps.ShowDialog(HELP_URL, '帮助', 980, 680, false)")
	&& ribbonJs.indexOf('ShowDialog(HELP_URL') >= 0
	&& ribbonJs.indexOf('ShowDialog(HELP_URL') < ribbonJs.indexOf('ZW.Protocol.openUrl(HELP_URL)'))
check('ribbon: help probes reachability first so an offline/not-live site explains itself instead of showing a blank window',
	ribbonJs.includes("mode: 'no-cors'") && ribbonJs.includes('HELP_PROBE_MS'))

// ---------------------------------------------------------------- add-on scripts (WPS side)

/** Minimal DOM for html.js: tags, attributes, text, entities. Good enough for citeproc output. */
function parseHtml(html) {
	const VOID = new Set(['br', 'img', 'hr', 'meta', 'link', 'input'])
	const decode = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|#39);/gi, (whole, entity) => {
		if (entity[0] === '#') {
			const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)
			return String.fromCodePoint(code)
		}
		return { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[entity.toLowerCase()]
	})
	const make = (localName) => ({
		nodeType: 1,
		localName,
		attrs: {},
		childNodes: [],
		getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null },
		get textContent() { return this.childNodes.map(child => child.nodeType === 3 ? child.nodeValue : child.textContent).join('') },
		querySelector(selector) {
			for (const child of this.childNodes) {
				if (child.nodeType !== 1) continue
				if (child.localName === selector) return child
				const nested = child.querySelector(selector)
				if (nested) return nested
			}
			return null
		},
	})
	const body = make('body')
	const stack = [body]
	const tokenRe = /<!--[\s\S]*?-->|<![^>]*>|<([A-Za-z][-A-Za-z0-9:._]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|<\/([A-Za-z][-A-Za-z0-9:._]*)\s*>/g
	let last = 0
	let match
	const text = (value) => { if (value) stack.at(-1).childNodes.push({ nodeType: 3, nodeValue: decode(value) }) }
	while ((match = tokenRe.exec(html))) {
		if (match.index > last) text(html.slice(last, match.index))
		if (match[1]) {
			const node = make(match[1].toLowerCase())
			const attrRe = /([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
			let attr
			while ((attr = attrRe.exec(match[2] || ''))) node.attrs[attr[1].toLowerCase()] = attr[2] ?? attr[3] ?? attr[4] ?? ''
			stack.at(-1).childNodes.push(node)
			if (!match[3] && !VOID.has(node.localName)) stack.push(node)
		}
		else if (match[4]) {
			const name = match[4].trim().toLowerCase()
			for (let i = stack.length - 1; i > 0; i--) {
				if (stack[i].localName === name) { stack.length = i; break }
			}
		}
		last = tokenRe.lastIndex
	}
	if (last < html.length) text(html.slice(last))
	return { body, textContent: body.textContent }
}

const page = vm.createContext({
	window: {},
	DOMParser: class { parseFromString(html) { return parseHtml(html) } },
	console,
})
page.window = page // scripts do `window.ZW = …` and read `window.ZOTERO_WPS_CONFIG`
for (const file of ['js/html.js', 'js/dialog.js', 'js/document.js', 'js/protocol.js', 'js/ribbon.js']) {
	vm.runInContext(fs.readFileSync(path.join(ADDON_DIR, file), 'utf8'), page, { filename: file })
}
const { Html, Doc } = page.ZW

const spans = (compiled) => compiled.spans.map(span => `${span.start}-${span.end}:${JSON.stringify(span.fmt)}`)
const ITALIC = { italic: true }

console.log('\n--- HTML → text + spans ---')
const citation = Html.compile('(Zhang, <i>et al.</i>, 2020, p.&#160;5<sup>1</sup>)')
check('inline citation: text equals textContent', citation.text === '(Zhang, et al., 2020, p.\u00a051)', JSON.stringify(citation.text))
check('inline citation: italic + superscript spans at UTF-16 offsets',
	spans(citation).join(' | ') === '8-14:{"italic":true} | 26-27:{"sup":true}', spans(citation).join(' | '))

const nested = Html.compile('<i><b>AB</b>C<sup>D</sup></i>')
check('nested formats inherit', nested.text === 'ABCD'
	&& spans(nested).join(' | ') === '0-2:{"italic":true,"bold":true} | 2-3:{"italic":true} | 3-4:{"italic":true,"sup":true}', spans(nested).join(' | '))

const styled = Html.compile('<span style="font-style:italic; font-variant:small-caps">x</span><a href="https://doi.org/10.1/x">y</a><span style="text-decoration: line-through">z</span>')
check('span styles and links map to formats', styled.text === 'xyz'
	&& spans(styled).join(' | ') === '0-1:{"italic":true} | 1-2:{"href":"https://doi.org/10.1/x"} | 2-3:{"strike":true}', spans(styled).join(' | '))

const bib = Html.compile('<div class="csl-bib-body"><div class="csl-entry">A<i>1</i></div><div class="csl-entry">B</div><div class="csl-entry">C</div></div>')
check('bibliography: one paragraph per entry, no stray breaks at the ends', bib.text === 'A1\rB\rC' && spans(bib).join() === '1-2:{"italic":true}', JSON.stringify(bib.text) + ' ' + spans(bib).join())

const flush = Html.compile('<div class="csl-bib-body"><div class="csl-entry"><div class="csl-left-margin">[1]</div><div class="csl-right-inline">Author, <i>Title</i></div></div></div>', { tabCount: 2 })
check('second-field-align: left/right stay in one paragraph joined by tabs', flush.text === '[1]\t\tAuthor, Title'
	&& spans(flush).join(' | ') === '13-18:{"italic":true}', JSON.stringify(flush.text) + ' ' + spans(flush).join(' | '))

const delayed = Html.compile("<div class='delayed-zotero-citation-updates'>(X, 2020)</div>")
check('delayed-update wrapper div adds no paragraph breaks', delayed.text === '(X, 2020)', JSON.stringify(delayed.text))

const cjk = Html.compile('（张 <i>等</i>，2020）')
check('CJK text offsets are exact', cjk.text === '（张 等，2020）' && spans(cjk).join() === '3-4:{"italic":true}', spans(cjk).join())

const breaks = Html.compile('line one<br/>line two<p>para</p>')
check('<br> is dropped for field text (Zotero compares against textContent)', breaks.text === 'line oneline two\rpara', JSON.stringify(breaks.text))
const breaksKept = Html.compile('line one<br/>line two<p>para</p>', { keepBreaks: true })
check('<br> becomes a manual line break for inserted notes', breaksKept.text === 'line one\x0bline two\rpara', JSON.stringify(breaksKept.text))

const note = Html.compile('<html><body><p>See <a href="https://www.zotero.org/?abc123">(X, 2020)</a> and <b>bold</b>.</p><p>Second 段</p></body></html>', { keepBreaks: true })
check('note HTML: paragraphs separated, placeholder link kept as a span',
	note.text === 'See (X, 2020) and bold.\rSecond 段'
	&& note.spans.some(span => span.fmt.href === 'https://www.zotero.org/?abc123' && note.text.slice(span.start, span.end) === '(X, 2020)'),
	JSON.stringify(note.text))
check('colorInt: #rrggbb → BGR integer (red in the low byte)', Html.colorInt('#2ea8e5') === (0x2e + 0xa8 * 256 + 0xe5 * 65536) && Html.colorInt('#f00') === 255)

console.log('\n--- field codes and document data ---')
const { toWire, toStored, swapFieldType } = Doc._internals
check('toWire strips the ADDIN ZOTERO_ prefix', toWire(' ADDIN ZOTERO_ITEM CSL_CITATION {} ') === 'ITEM CSL_CITATION {}' && toWire(' ADDIN ZOTERO_TEMP ') === 'TEMP')
check('toWire rejects foreign fields', toWire(' PAGE ') === null && toWire(' ADDIN ZOTEROX ') === null && toWire('') === null)
check('toStored restores the Word form (leading/trailing space)', toStored('ITEM CSL_CITATION {}') === ' ADDIN ZOTERO_ITEM CSL_CITATION {} ')

const WORD_XML = '<data data-version="3" zotero-version="7.0"><session id="ABCD"/><style id="http://www.zotero.org/styles/apa" hasBibliography="1" bibliographyStyleHasBeenSet="0" /><prefs><pref name="fieldType" value="Field"/><pref name="noteType" value="0"/></prefs></data>'
const wireXml = swapFieldType(WORD_XML, 'Field', 'Http')
check('XML doc data: Field → Http on the wire', wireXml.includes('<pref name="fieldType" value="Http"/>') && wireXml.includes('noteType" value="0"'))
check('XML doc data: round trip restores the Word form', swapFieldType(wireXml, 'Http', 'Field') === WORD_XML)
const wordJson = JSON.stringify({ style: { styleID: 'http://www.zotero.org/styles/apa' }, prefs: { fieldType: 'Field', noteType: 0 }, sessionID: 'ABCD', dataVersion: 4 })
const wireJson = swapFieldType(wordJson, 'Field', 'Http')
check('JSON doc data: Field → Http, round trip is lossless', JSON.parse(wireJson).prefs.fieldType === 'Http' && swapFieldType(wireJson, 'Http', 'Field') === wordJson)
check('Bookmark-mode documents are left untouched (Zotero raises its own mismatch alert)',
	swapFieldType(WORD_XML.replace('"Field"', '"Bookmark"'), 'Field', 'Http').includes('value="Bookmark"'))

console.log('\n--- alert dialog (main page side) ---')
const Dialog = page.ZW.Dialog
const { dialogGone, dialogUnloaded, VALUES: BTN_VALUES, CLOSED: BTN_CLOSED, OPEN_GRACE_MS, GONE_AFTER_MS, UNLOAD_AFTER_MS, SETTLE_MS } = Dialog._internals
// Zotero 10 的 integration.js 是这样用 displayAlert 的返回值的：OK_CANCEL → `if (result)` 才继续
// （removeCodes / addField / upgradeWarning）；YES_NO_CANCEL → 0 取消 / 1 否 / 其余是（resolveCorrupt）
check('button values follow Zotero 10 (OK=1, Cancel=0; No=1, Yes=2)', JSON.stringify(BTN_VALUES) === '{"0":[1],"1":[1,0],"2":[1,0],"3":[2,1,0]}', JSON.stringify(BTN_VALUES))
check('closing the window counts as cancel (single-OK box: as OK)', JSON.stringify(BTN_CLOSED) === '{"0":1,"1":0,"2":0,"3":0}', JSON.stringify(BTN_CLOSED))
check('dialog gone: a dialog that never reported alive is given up after the grace period',
	dialogGone(OPEN_GRACE_MS, 0, 0) === false && dialogGone(OPEN_GRACE_MS + 1, 0, 0) === true)
check('dialog gone: a fresh heartbeat keeps waiting, a stale one means the window is gone',
	dialogGone(10_000, 0, 9_000) === false && dialogGone(9_000 + GONE_AFTER_MS, 0, 9_000) === false && dialogGone(9_000 + GONE_AFTER_MS + 1, 0, 9_000) === true)

// 用假时钟 + 内存版 PluginStorage 驱动真实的 alert()；「对话框页」由测试扮演
const store = new Map()
const shown = []
page.location = { href: 'file:///C:/Users/x/AppData/Roaming/Kingsoft/wps/jsaddons/zotero-in-wps_1.0.0/index.html' }
page.URL = URL
page.wps = {
	PluginStorage: {
		setItem: (k, v) => store.set(k, String(v)),
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		removeItem: (k) => store.delete(k),
	},
	ShowDialog: (url) => { shown.push(url) },
}
// 假时钟与假计时器只定义一次：vm 上下文里「先缺失、后补上」的全局，V8 的内联缓存不会察觉
const clock = { now: 1_000_000, seq: 0, tasks: [] }
const schedule = (cb, delay, period) => { clock.tasks.push({ id: ++clock.seq, cb, at: clock.now + delay, period }); return clock.seq }
page.setInterval = (cb, ms) => schedule(cb, ms, ms)
page.setTimeout = (cb, ms) => schedule(cb, ms, 0)
page.clearInterval = (id) => { const t = clock.tasks.find((x) => x.id === id); if (t) t.dead = true }
page.Date = class extends Date { static now() { return clock.now } }
const resetClock = () => { clock.now = 1_000_000; clock.tasks.length = 0; store.clear(); shown.length = 0 } // seq 不清零：计时器 id 必须保持唯一，否则 clearInterval 会命中上个用例的旧任务
const tick = (ms) => {
	clock.now += ms
	for (const t of [...clock.tasks].sort((x, y) => x.at - y.at)) {
		if (t.dead || t.at > clock.now) continue
		if (t.period) t.at = clock.now + t.period
		else t.dead = true
		t.cb()
	}
}
const drain = () => new Promise((resolve) => setImmediate(resolve))
const PREFIX = 'zotero-wps-dialog.'
const SUFFIX = /\.(result|alive|closed)$/
const specKey = () => [...store.keys()].find((k) => k.startsWith(PREFIX) && !SUFFIX.test(k))
/** 扮演对话框页：报 n 次活（每次都是新心跳值） */
const beat = (key, n) => { for (let i = 0; i < n; i++) { store.set(key + '.alive', `beat-${Math.random()}`); tick(150) } }
/** 把上一个用例遗留的对话框收尾跑完（答复 → 卸载判定 → 清键 → 兑现「下一条可以弹」），否则下一条 alert 会一直排队 */
const settle = async () => { for (let i = 0; i < 60 && (specKey() || clock.tasks.some((t) => !t.dead)); i++) tick(150); tick(SETTLE_MS); await drain() }
check('dialog unloaded: pagehide flag, or no fresh heartbeat for UNLOAD_AFTER_MS',
	dialogUnloaded(9_000, 8_500, '1') === true && dialogUnloaded(9_000, 8_500, null) === false
	&& dialogUnloaded(8_500 + UNLOAD_AFTER_MS, 8_500, null) === false && dialogUnloaded(8_500 + UNLOAD_AFTER_MS + 1, 8_500, null) === true)
check('alert: stores the spec under a fresh id and opens dialog.html with it', await (async () => {
	await settle(); resetClock()
	const pending = Dialog.alert('删除所有域代码？', 2, 3)
	await drain() // alert 先等上一个对话框的「已关闭」承诺（首条即刻兑现）
	tick(0)
	const key = specKey()
	const spec = JSON.parse(store.get(key))
	const ok = shown.at(-1) === `file:///C:/Users/x/AppData/Roaming/Kingsoft/wps/jsaddons/zotero-in-wps_1.0.0/dialog.html?id=${key.slice(PREFIX.length)}`
		&& spec.labels.join() === '是,否,取消' && spec.values.join() === '2,1,0' && spec.cancel === 0 && spec.icon === 2
		&& store.get(key + '.result') === ''
	store.set(key + '.alive', 'a1'); tick(150) // 对话框页报活
	store.set(key + '.result', '2'); tick(150) // 用户点了「是」→ 立刻兑现给 Zotero
	const value = await pending
	return ok && value === 2
})())
check('alert: the answered dialog is watched until its page unloads, then its keys are removed', await (async () => {
	const key = specKey()
	beat(key, 2) // 窗口还在拆：心跳继续，键保留
	const keptWhileClosing = specKey() === key
	store.set(key + '.closed', '1'); tick(150) // pagehide
	const removedAfterUnload = specKey() === undefined
	tick(SETTLE_MS); await drain() // 兑现「下一条提示可以弹了」
	return keptWhileClosing && removedAfterUnload
})())
check('alert: back to back — the next dialog waits for the previous window to unload (+ settle time)', await (async () => {
	await settle(); resetClock()
	const first = Dialog.alert('第一条', 1, 1)
	await drain()
	tick(0)
	const k1 = specKey()
	beat(k1, 1)
	store.set(k1 + '.result', '1'); tick(150) // 用户点「确定」→ 第一条立刻兑现（Zotero 那边不等）
	const v1 = await first
	const second = Dialog.alert('第二条', 1, 1) // Zotero 紧接着弹第二条
	await drain()
	const notShownWhileOpen = shown.length === 1
	beat(k1, 2) // 上一个窗口还在拆：心跳继续，第二个对话框仍然不能弹
	await drain()
	const stillNotShown = shown.length === 1
	store.set(k1 + '.closed', '1'); tick(150) // pagehide
	await drain()
	const notShownBeforeSettle = shown.length === 1
	tick(SETTLE_MS); await drain()
	const shownAfterSettle = shown.length === 2
	const k2 = specKey()
	beat(k2, 1)
	store.set(k2 + '.result', '0'); tick(150)
	const v2 = await second
	return v1 === 1 && notShownWhileOpen && stillNotShown && notShownBeforeSettle && shownAfterSettle && k2 !== k1 && v2 === 0
})())
check('alert: back to back — a silent heartbeat (no pagehide flag) also releases the next dialog', await (async () => {
	await settle(); resetClock()
	const first = Dialog.alert('第一条', 1, 1)
	await drain()
	tick(0)
	const k1 = specKey()
	beat(k1, 1)
	store.set(k1 + '.result', '1'); tick(150)
	await first
	const second = Dialog.alert('第二条', 1, 1)
	await drain()
	let ticks = 0
	while (shown.length === 1 && ticks < 30) { tick(150); await drain(); ticks++ } // 页面不再报活，也没有 pagehide 标记
	const released = shown.length === 2 && ticks * 150 >= UNLOAD_AFTER_MS + SETTLE_MS
	const k2 = specKey()
	if (k2) { beat(k2, 1); store.set(k2 + '.result', '0'); tick(150) }
	return released && await second === 0
})())
check('alert: window closed by the host without a result → cancelled once the heartbeat stops', await (async () => {
	await settle(); resetClock()
	const pending = Dialog.alert('继续吗？', 1, 1)
	await drain()
	tick(0)
	const key = specKey()
	beat(key, 2)
	let settled = false
	pending.then(() => { settled = true })
	tick(GONE_AFTER_MS - 150)
	await Promise.resolve()
	const stillWaiting = !settled
	tick(300) // 超过 GONE_AFTER_MS
	return stillWaiting && await pending === 0 && specKey() === undefined
})())
check('alert: dialog that never shows → cancelled after OPEN_GRACE_MS', await (async () => {
	await settle(); resetClock()
	const pending = Dialog.alert('x', 0, 0)
	await drain()
	tick(0); tick(OPEN_GRACE_MS)
	let settled = false
	pending.then(() => { settled = true })
	await Promise.resolve()
	const stillWaiting = !settled
	tick(150)
	return stillWaiting && await pending === BTN_CLOSED[0]
})())

console.log('\n--- port scan & error classification (add-on side) ---')
const Proto = page.ZW.Protocol
const { classify, candidateOrigins, portOf, MESSAGES: BRIDGE_MESSAGES } = Proto._internals

check('candidateOrigins: last base first, config hint second, range deduped',
  JSON.stringify(candidateOrigins('http://127.0.0.1:23120', 23500, [23119, 23120, 23121]))
    === JSON.stringify(['http://127.0.0.1:23120', 'http://127.0.0.1:23500', 'http://127.0.0.1:23119', 'http://127.0.0.1:23121'])
  && JSON.stringify(candidateOrigins(null, null, [23119])) === JSON.stringify(['http://127.0.0.1:23119'])
  && JSON.stringify(candidateOrigins(null, 23119, [23119, 23120])) === JSON.stringify(['http://127.0.0.1:23119', 'http://127.0.0.1:23120']))
check('portOf reads the port out of an origin', portOf('http://127.0.0.1:23119') === '23119' && portOf('http://127.0.0.1:') === '?' && portOf(null) === '?')

check('classify: all silent → offline, fast refusals are not reported as timeouts',
  classify([{ origin: 'http://127.0.0.1:23119', status: 0, ms: 3 }, { origin: 'http://127.0.0.1:23120', status: 0, ms: 5 }]).verdict === 'offline'
  && !classify([{ origin: 'http://127.0.0.1:23119', status: 0, ms: 3 }]).detail.includes('超时'))
check('classify: silent but slow → offline with the timeout hint for proxies/firewalls',
  classify([{ origin: 'http://127.0.0.1:23119', status: 0, ms: 1500 }, { origin: 'http://127.0.0.1:23120', status: 0, ms: 4 }]).detail.includes('1 个等待到超时'))
check('classify: an answered port without our bridge → foreign, with the port in the detail',
  classify([{ origin: 'http://127.0.0.1:23119', status: 0, ms: 2 }, { origin: 'http://127.0.0.1:23120', status: 404, ms: 8 }]).verdict === 'foreign'
  && classify([{ origin: 'http://127.0.0.1:23119', status: 0, ms: 2 }, { origin: 'http://127.0.0.1:23120', status: 404, ms: 8 }]).detail.includes('23120'))
check('classify: 403 outranks 404 — pairing failure is the more specific diagnosis',
  classify([{ origin: 'http://127.0.0.1:23119', status: 404, ms: 5 }, { origin: 'http://127.0.0.1:23120', status: 403, ms: 5 }]).verdict === 'expired')
check('classify: defensive — a 200 anywhere is ok', classify([{ origin: 'http://127.0.0.1:23119', status: 200, ms: 5 }]).verdict === 'ok')
check('bridge messages: every verdict has actionable 中文文案', ['unpaired', 'expired', 'offline', 'foreign']
  .every(key => typeof BRIDGE_MESSAGES[key] === 'string' && BRIDGE_MESSAGES[key].length > 10))

// discover() 用 stub 的 fetch 驱动：验证 config 端口提示先行、成功即记住、失败给分类
const fetchCalls = []
let fetchResponses = []
page.fetch = (url) => {
  fetchCalls.push(String(url))
  const r = fetchResponses.length ? fetchResponses.shift() : { status: 0, text: '' }
  return Promise.resolve({ ok: r.status === 200, status: r.status, text: () => Promise.resolve(r.text) })
}
page.ZOTERO_WPS_CONFIG = { token: 'tk', port: 23500 }
check('discover: config-hint port is probed first and success sticks', await (async () => {
  fetchCalls.length = 0; fetchResponses = [{ status: 200, text: '{"ok":true}' }]
  const found = await Proto.discover()
  return found.verdict === 'ok'
    && fetchCalls[0].startsWith('http://127.0.0.1:23500/wps-citation/ping') && fetchCalls[0].includes('t=tk')
    && fetchCalls.length === 1
})())
check('discover: everything refused → offline with the tried count in the detail', await (async () => {
  fetchCalls.length = 0; fetchResponses = []
  const found = await Proto.discover()
  return found.verdict === 'offline' && found.detail.includes('14 个地址') && fetchCalls.length === 14
})())
check('discover: a 403 in the range → pairing-failure verdict', await (async () => {
  fetchCalls.length = 0
  fetchResponses = Array.from({ length: 14 }, () => ({ status: 0, text: '' }))
  fetchResponses[5] = { status: 403, text: '{"ok":false}' }
  const found = await Proto.discover()
  return found.verdict === 'expired' && found.detail.includes('23123')
})())
check('discover: a 404 in the range → foreign verdict naming the port', await (async () => {
  fetchCalls.length = 0
  fetchResponses = Array.from({ length: 14 }, () => ({ status: 0, text: '' }))
  fetchResponses[2] = { status: 404, text: 'No endpoint found' }
  const found = await Proto.discover()
  return found.verdict === 'foreign' && found.detail.includes('23120')
})())

console.log('\n--- dialog foreground (Zotero side) ---')
const focusCtx = vm.createContext({
	WPS: { Util: { log() {} } },
	ctx: { rootURI: 'chrome://wps-citation/content/', VERSION: '0.0.0-test' },
})
vm.runInContext(read('content/scripts/focus.js'), focusCtx)
const Focus = focusCtx.WPS.Focus
const { normalizeHandle, raisePlan } = Focus._internals
// nativeHandle（'0x…'）、ctypes 指针 toString、十进制地址串都要归一成同一种比较形态
check('normalizeHandle: hex / decimal / padding unify to lowercase 0x form',
	normalizeHandle('0x1A2b') === '0x1a2b' && normalizeHandle('40518') === '0x9e46'
	&& normalizeHandle(' 0x10 ') === '0x10' && normalizeHandle('0x00000000dead') === '0xdead')
check('normalizeHandle: junk / zero / oversized / null give empty string',
	normalizeHandle('zz') === '' && normalizeHandle('0x') === '' && normalizeHandle('0') === ''
	&& normalizeHandle('0x0') === '' && normalizeHandle('0xFFFFFFFFFFFFFFFF') === '' && normalizeHandle(null) === '')
check('raisePlan: no target window → skip', raisePlan({ myTid: 5, foreTid: 9, targetHandle: '', foregroundHandle: '' }).skip === 'no-window')
check('raisePlan: dialog already foreground → skip', raisePlan({ myTid: 5, foreTid: 5, targetHandle: '0xa', foregroundHandle: '0xa' }).skip === 'already-front')
check('raisePlan: foreground belongs to another process (user is in WPS) → borrow its input thread',
	raisePlan({ myTid: 5, foreTid: 9, targetHandle: '0xa', foregroundHandle: '' }).attach === true)
check('raisePlan: foreground is our own thread or none → plain SetForegroundWindow, no attach',
	raisePlan({ myTid: 5, foreTid: 5, targetHandle: '0xa', foregroundHandle: '' }).attach === false
	&& raisePlan({ myTid: 5, foreTid: 0, targetHandle: '0xa', foregroundHandle: '' }).attach === false)
check('raisePlan: ctypes scalars (valueOf objects) coerce like numbers',
	raisePlan({ myTid: { valueOf: () => 5 }, foreTid: { valueOf: () => 9 }, targetHandle: '0xa', foregroundHandle: '' }).attach === true)

console.log(`\n${total - failed}/${total} checks passed`)
if (failed) {
	console.error(`${failed} check(s) FAILED`)
	process.exit(1)
}
