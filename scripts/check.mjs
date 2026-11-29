// Syntax-check every JS file in the repo (ESM for scripts/ and tests/,
// script-scope for the Zotero plugin's chrome modules) without executing.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const groups = [
	{ label: 'chrome scripts (bootstrap sandbox)', esm: false, files: [
		path.join(ROOT, 'bootstrap.js'),
		path.join(ROOT, 'content', 'scripts', 'util.js'),
		path.join(ROOT, 'content', 'scripts', 'wps.js'),
		path.join(ROOT, 'content', 'scripts', 'update.js'),
		path.join(ROOT, 'content', 'scripts', 'focus.js'),
		path.join(ROOT, 'content', 'scripts', 'index.js'),
		path.join(ROOT, 'content', 'prefsPane.js'),
	] },
	{ label: 'wps-addon page scripts (WPS Chromium)', esm: false, files: fs.readdirSync(path.join(ROOT, 'content', 'wps-addon', 'js'))
		.filter(name => name.endsWith('.js'))
		.map(name => path.join(ROOT, 'content', 'wps-addon', 'js', name)) },
	{ label: 'scripts+tests (ESM)', esm: true, files: [
		path.join(ROOT, 'scripts', 'build-xpi.mjs'),
		path.join(ROOT, 'scripts', 'check.mjs'),
		path.join(ROOT, 'tests', 'wps.test.mjs'),
	] },
]

let failed = 0
for (const group of groups) {
	for (const file of group.files) {
		try {
			if (group.esm) {
				execFileSync(process.execPath, ['--input-type=module', '--check'], {
					input: fs.readFileSync(file, 'utf8'),
					stdio: ['pipe', 'pipe', 'pipe'],
				})
			}
			else {
				// Zotero chrome scripts share one sandbox: they must parse as
				// classic scripts with WPS/ctx/Zotero pre-declared — plain
				// script-goal parse is enough.
				execFileSync(process.execPath, ['--check', file], { stdio: ['pipe', 'pipe', 'pipe'] })
			}
			console.log(`ok       ${path.relative(ROOT, file)}`)
		}
		catch (error) {
			failed += 1
			console.error(`FAIL     ${path.relative(ROOT, file)}\n${String(error.stderr)}`)
		}
	}
}
if (failed > 0) {
	console.error(`\n${failed} file(s) failed`)
	process.exit(1)
}
console.log('\nall files parse cleanly')
