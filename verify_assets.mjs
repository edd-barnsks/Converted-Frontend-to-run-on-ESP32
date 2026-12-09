/** Offline verification for generated assets. Does not require ESP32 hardware. */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
const ts = fs.readFileSync(path.join(root, 'web/app.ts'), 'utf8');
const js = fs.readFileSync(path.join(root, 'web/app.js'), 'utf8');
const header = fs.readFileSync(path.join(root, 'SmartRoomController_ESP32_Hosted/web_assets.h'), 'utf8');
new vm.Script(js);

const htmlIds = new Set(Array.from(html.matchAll(/\bid="([^"]+)"/g), (match) => match[1]));
const staticReferences = Array.from(ts.matchAll(/\bel\("([^"]+)"\)/g), (match) => match[1]);
for (const id of staticReferences) assert.ok(htmlIds.has(id), `Missing HTML ID referenced by TypeScript: ${id}`);

const files = [
  ['INDEX_HTML_GZ', 'web/index.html'],
  ['STYLES_CSS_GZ', 'web/styles.css'],
  ['APP_JS_GZ', 'web/app.js'],
];
let totalGzip = 0;
for (const [variable, file] of files) {
  const regex = new RegExp(`const uint8_t ${variable}\\[\\] PROGMEM = \\{([\\s\\S]*?)\\};`);
  const match = header.match(regex);
  assert.ok(match, `Missing ${variable} from web_assets.h`);
  const bytes = Array.from(match[1].matchAll(/0x([0-9a-f]{2})/gi), (m) => Number.parseInt(m[1], 16));
  const compressed = Buffer.from(bytes);
  const actual = zlib.gunzipSync(compressed);
  const expected = fs.readFileSync(path.join(root, file));
  assert.deepEqual(actual, expected, `Gzipped header content differs from ${file}`);
  totalGzip += compressed.length;
}
assert.ok(totalGzip < 64 * 1024, `Site assets exceed intended 64 KB budget (${totalGzip})`);
assert.ok(html.includes('href="/styles.css"') && html.includes('src="/app.js"'));
const sketch = fs.readFileSync(path.join(root, 'SmartRoomController_ESP32_Hosted/SmartRoomController_ESP32_Hosted.ino'), 'utf8');
assert.ok(sketch.includes('YOUR_WIFI_SSID') && sketch.includes('YOUR_WIFI_PASSWORD'));
for (const endpoint of ['/api/status', '/api/command']) assert.ok(sketch.includes(endpoint));
console.log(`PASS: JS syntax, ${staticReferences.length} HTML references, gzip round-trip (${totalGzip} bytes), API routes and Wi-Fi placeholders.`);
