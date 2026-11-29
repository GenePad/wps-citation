// Packages this repo into wps-citation.xpi. The plugin sources live at the
// repo root (manifest.json + bootstrap.js + content/); dev tooling
// (scripts/, tests/, metadata files, the previous .xpi) is excluded.
// Also cross-checks wps.js's ADDON_FILES manifest against content/wps-addon/
// so the packaged add-in payload can never drift silently.

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const OUT = path.join(ROOT, 'wps-citation.xpi')

// Packaged files: the plugin itself. Everything else is dev tooling.
const PACK_FILES = [
	'manifest.json',
	'bootstrap.js',
	'prefs.js',
]

// Same discipline as dsh-in-zotero: wps.js (the installer) lists the files it
// copies out of content/wps-addon/. js/config.js is the one exception — it is
// generated at install time (it carries the pairing token).
const ADDON_DIR = path.join(ROOT, 'content', 'wps-addon')
const wpsSource = fs.readFileSync(path.join(ROOT, 'content', 'scripts', 'wps.js'), 'utf8')
const addonMatch = /const ADDON_FILES = \[([\s\S]*?)\];/.exec(wpsSource)
if (!addonMatch) throw new Error('cannot read ADDON_FILES from wps.js')
const addonManifest = [...addonMatch[1].matchAll(/'([^']+)'/g)].map(m => m[1])
const addonOnDisk = (() => {
	const walk = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name
		if (entry.isDirectory()) return walk(path.join(dir, entry.name), rel)
		return [rel]
	})
	return walk(ADDON_DIR).sort()
})()
const addonExpected = [...addonManifest, 'js/config.js'].sort()
if (JSON.stringify(addonOnDisk) !== JSON.stringify(addonExpected)) {
	const addonMissing = addonExpected.filter(rel => !addonOnDisk.includes(rel))
	const addonExtra = addonOnDisk.filter(rel => !addonExpected.includes(rel))
	throw new Error([
		'ADDON_FILES (wps.js) and content/wps-addon/ contents diverge:',
		...(addonMissing.length ? [`  missing from wps-addon/: ${addonMissing.join(', ')}`] : []),
		...(addonExtra.length ? [`  not in ADDON_FILES: ${addonExtra.join(', ')}`] : []),
	].join('\n'))
}

// Zip the plugin with a tiny dependency-free zip writer (stored + deflate
// entries, forward-slash names, UTF-8 flags) — PowerShell's Compress-Archive
// writes backslash entry names on some systems, which Zotero's reader rejects.
fs.rmSync(OUT, { force: true })

const CRC_TABLE = (() => {
	const table = new Uint32Array(256)
	for (let n = 0; n < 256; n++) {
		let c = n
		for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
		table[n] = c >>> 0
	}
	return table
})()

function crc32(buffer) {
	let crc = 0xFFFFFFFF
	for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xFF] ^ (crc >>> 8)
	return (crc ^ 0xFFFFFFFF) >>> 0
}

/** Write a zip archive from [name, contents] pairs (deflate when smaller). */
function writeZip(outputPath, entries) {
	const chunks = []
	const central = []
	let offset = 0
	const push = (buffer) => {
		chunks.push(buffer)
		offset += buffer.length
	}
	for (const [name, contents] of entries) {
		const nameBytes = Buffer.from(name, 'utf8')
		const data = Buffer.from(contents)
		const crc = crc32(data)
		let method = 0
		let payload = data
		try {
			const { deflateRawSync } = zlib
			const deflated = deflateRawSync(data, { level: 9 })
			if (deflated.length < data.length) {
				method = 8
				payload = deflated
			}
		}
		catch { /* stored entry */ }
		const local = Buffer.alloc(30)
		local.writeUInt32LE(0x04034b50, 0)
		local.writeUInt16LE(20, 4) // version needed
		local.writeUInt16LE(0x0800, 6) // UTF-8 names
		local.writeUInt16LE(method, 8)
		local.writeUInt16LE(0, 10) // time
		local.writeUInt16LE(0, 12) // date
		local.writeUInt32LE(crc, 14)
		local.writeUInt32LE(payload.length, 18)
		local.writeUInt32LE(data.length, 22)
		local.writeUInt16LE(nameBytes.length, 26)
		local.writeUInt16LE(0, 28)
		const entryOffset = offset
		push(local)
		push(nameBytes)
		push(payload)
		const dir = Buffer.alloc(46)
		dir.writeUInt32LE(0x02014b50, 0)
		dir.writeUInt16LE(20, 4)
		dir.writeUInt16LE(20, 6)
		dir.writeUInt16LE(0x0800, 8)
		dir.writeUInt16LE(method, 10)
		dir.writeUInt16LE(0, 12)
		dir.writeUInt16LE(0, 14)
		dir.writeUInt32LE(crc, 16)
		dir.writeUInt32LE(payload.length, 20)
		dir.writeUInt32LE(data.length, 24)
		dir.writeUInt16LE(nameBytes.length, 28)
		dir.writeUInt16LE(0, 30)
		dir.writeUInt16LE(0, 32)
		dir.writeUInt16LE(0, 34)
		dir.writeUInt16LE(0, 36)
		dir.writeUInt32LE(0, 38)
		dir.writeUInt32LE(entryOffset, 42)
		central.push(Buffer.concat([dir, nameBytes]))
	}
	const centralStart = offset
	for (const dir of central) push(dir)
	const end = Buffer.alloc(22)
	end.writeUInt32LE(0x06054b50, 0)
	end.writeUInt16LE(0, 4)
	end.writeUInt16LE(0, 6)
	end.writeUInt16LE(central.length, 8)
	end.writeUInt16LE(central.length, 10)
	end.writeUInt32LE(offset - centralStart, 12)
	end.writeUInt32LE(centralStart, 16)
	end.writeUInt16LE(0, 20)
	push(end)
	fs.writeFileSync(outputPath, Buffer.concat(chunks))
}

const entries = []

// Top-level packaged files (present-or-error: prefs.js is optional).
for (const rel of PACK_FILES) {
	const full = path.join(ROOT, rel)
	if (!fs.existsSync(full)) {
		if (rel === 'prefs.js') continue // defaults file is optional
		throw new Error(`missing packaged file: ${rel}`)
	}
	entries.push([rel, fs.readFileSync(full)])
}

// content/ recursively (scripts, prefsPane, wps-addon payload, icons).
const walk = (dir, prefix = '') => {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name
		if (entry.isDirectory()) walk(path.join(dir, entry.name), rel)
		else entries.push([`content/${rel}`, fs.readFileSync(path.join(dir, entry.name))])
	}
}
walk(path.join(ROOT, 'content'))

writeZip(OUT, entries)
console.log(`built ${OUT} (${fs.statSync(OUT).size} bytes, ${entries.length} files)`)
