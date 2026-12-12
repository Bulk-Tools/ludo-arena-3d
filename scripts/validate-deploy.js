'use strict';
/**
 * validate-deploy.js — static deployment validation (Milestone 1).
 * Node, no dependencies. Checks:
 *  - database.rules.json structure: expected nodes, server-only writes,
 *    presence validation, root deny. The repo copy must keep the
 *    __SERVER_UID__ placeholder (shape validated, never a real uid).
 *  - vercel.json rewrites cover every action in api/action.js, and
 *    security headers are present (CSP, nosniff, frame deny,
 *    microphone denied).
 *  - package.json scripts (test / test:unit / test:security / test:all /
 *    validate) and version shape.
 *  - PWA manifest parses, icons exist on disk, service worker never
 *    caches /api.
 *  - No secret-looking strings in the repo (private keys, server
 *    password assignments, bearer tokens, long high-entropy assignments
 *    to secret-named variables). The public Firebase web config in
 *    js/firebase-config.js is allowlisted by design.
 *
 * Exit 0 = valid; exit 1 with one line per problem otherwise.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const problems = [];
function check(cond, label) {
  if (!cond) problems.push(label);
}
function readJson(rel) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  } catch (err) {
    problems.push(rel + ' does not parse as JSON: ' + err.message);
    return null;
  }
}

// ---------------------------------------------------------- RTDB rules
const rulesDoc = readJson('database.rules.json');
if (rulesDoc) {
  const rules = rulesDoc.rules || {};
  const serverOnly =
    "auth != null && auth.uid === '__SERVER_UID__'";
  check(rules['.read'] === false, 'rules: root .read must be false');
  check(rules['.write'] === false, 'rules: root .write must be false');
  for (const node of ['rooms', 'players', 'lobbyChat']) {
    check(rules[node] && rules[node]['.read'] === true,
      'rules: ' + node + ' must be public-read');
    check(rules[node] && rules[node]['.write'] === serverOnly,
      'rules: ' + node + ' write must be server-uid only (placeholder)');
  }
  for (const node of ['secrets', 'invites', 'dms', 'reports']) {
    check(rules[node] && rules[node]['.read'] === serverOnly,
      'rules: ' + node + ' read must be server-uid only (placeholder)');
    check(rules[node] && rules[node]['.write'] === serverOnly,
      'rules: ' + node + ' write must be server-uid only (placeholder)');
  }
  const presence = rules.presence || {};
  check(presence['.read'] === true, 'rules: presence must be public-read');
  const uidNode = presence.$uid || {};
  check(uidNode['.write'] === 'auth != null && auth.uid === $uid',
    'rules: presence write must be owner-only');
  check(typeof uidNode['.validate'] === 'string' &&
    uidNode['.validate'].includes("hasChildren(['name', 'ts'])"),
    'rules: presence must validate name+ts children');
  check(uidNode.$other && uidNode.$other['.validate'] === false,
    'rules: presence must reject extra keys');
  const raw = fs.readFileSync(path.join(root, 'database.rules.json'), 'utf8');
  check(raw.includes('__SERVER_UID__'),
    'rules: repo copy must keep the __SERVER_UID__ placeholder');
}

// ------------------------------------------------- vercel rewrites/CSP
const vercel = readJson('vercel.json');
const actionSrc = fs.readFileSync(path.join(root, 'api/action.js'), 'utf8');
const actionNames = [];
{
  const block = actionSrc.match(/const ACTIONS = \{([\s\S]*?)\n\};/);
  check(!!block, 'api/action.js: ACTIONS table not found');
  if (block) {
    for (const m of block[1].matchAll(/'([a-z][a-z-]*)':\s*\{/g)) {
      actionNames.push(m[1]);
    }
  }
}
check(actionNames.length >= 14,
  'api/action.js: expected at least 14 actions, found ' + actionNames.length);
if (vercel) {
  const rewrites = new Map(
    (vercel.rewrites || []).map((r) => [r.source, r.destination]));
  for (const name of actionNames) {
    check(rewrites.get('/api/' + name) === '/api/action?action=' + name,
      'vercel.json: missing/incorrect rewrite for /api/' + name);
  }
  const headerBlock = (vercel.headers || [])
    .find((h) => h.source === '/(.*)');
  const headers = {};
  if (headerBlock) {
    for (const h of headerBlock.headers || []) headers[h.key] = h.value;
  }
  check(!!headers['Content-Security-Policy'],
    'vercel.json: CSP header missing');
  check(headers['X-Content-Type-Options'] === 'nosniff',
    'vercel.json: X-Content-Type-Options must be nosniff');
  check(headers['X-Frame-Options'] === 'DENY',
    'vercel.json: X-Frame-Options must be DENY');
  check((headers['Permissions-Policy'] || '').includes('microphone=()'),
    'vercel.json: Permissions-Policy must deny microphone (no voice)');
  // Nastaliq/Naskh webfonts load dynamically from Google Fonts only
  // when Urdu/Arabic is selected; CSP must allow exactly those origins.
  const csp = headers['Content-Security-Policy'] || '';
  check(/style-src[^;]*https:\/\/fonts\.googleapis\.com/.test(csp),
    'vercel.json: CSP style-src must allow fonts.googleapis.com');
  check(/font-src[^;]*https:\/\/fonts\.gstatic\.com/.test(csp),
    'vercel.json: CSP font-src must allow fonts.gstatic.com');
}

// ------------------------------------------------------------ package
const pkg = readJson('package.json');
if (pkg) {
  check(/^\d+\.\d+\.\d+$/.test(pkg.version || ''),
    'package.json: version must be semver');
  var scripts = pkg.scripts || {};
  for (const name of ['test', 'test:unit', 'test:security', 'test:all',
    'validate']) {
    check(typeof scripts[name] === 'string' && scripts[name].length > 0,
      'package.json: missing script ' + name);
  }
  check((scripts.validate || '').includes('validate-deploy'),
    'package.json: validate script must run scripts/validate-deploy.js');
}

// --------------------------------------------------------- PWA assets
const manifest = readJson('manifest.webmanifest');
if (manifest) {
  check(!!manifest.name && !!manifest.short_name,
    'manifest: name/short_name required');
  check(Array.isArray(manifest.icons) && manifest.icons.length >= 2,
    'manifest: at least two icons required');
  for (const icon of manifest.icons || []) {
    check(fs.existsSync(path.join(root, icon.src)),
      'manifest: icon missing on disk: ' + icon.src);
  }
}
{
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  check(sw.includes('/api'),
    'sw.js: must explicitly exclude /api from caching');
  // Milestone 2: every local script index.html loads must be in the SW
  // shell (offline completeness), and the cache name must track the
  // package version so a deploy never strands users on a stale shell.
  const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  for (const m of indexHtml.matchAll(/<script src="(js\/[^"]+)"><\/script>/g)) {
    check(sw.includes("'./" + m[1] + "'"),
      'sw.js: shell missing ' + m[1] + ' (loaded by index.html)');
    check(fs.existsSync(path.join(root, m[1])),
      'index.html: script missing on disk: ' + m[1]);
  }
  if (pkg) {
    check(sw.includes("const CACHE = 'ludo-arena-v" + pkg.version + "'"),
      'sw.js: CACHE name must match package.json version ' + pkg.version);
    // Visible build version: one client constant, synced here against
    // package.json, shown in the footer and Settings/About so a
    // play-tester can confirm the exact build on screen.
    const versionJs = fs.readFileSync(
      path.join(root, 'js/core/version.js'), 'utf8');
    check(versionJs.includes("return '" + pkg.version + "';"),
      'js/core/version.js must return package.json version ' + pkg.version);
    check(indexHtml.includes('id="app-version"') &&
      indexHtml.includes('>v' + pkg.version + '<') &&
      indexHtml.indexOf('js/core/version.js') !== -1 &&
      indexHtml.indexOf('js/core/version.js') <
        indexHtml.indexOf('js/community.js'),
      'index.html: footer must show v' + pkg.version +
        ' and load js/core/version.js before community.js');
    const communityJs = fs.readFileSync(
      path.join(root, 'js/community.js'), 'utf8');
    check(communityJs.includes('window.LudoVersion') &&
      communityJs.includes("t('versionLabel'"),
      'js/community.js: Settings/About must show the synced version');
    const i18nJs = fs.readFileSync(path.join(root, 'js/i18n.js'), 'utf8');
    check(i18nJs.includes('Noto+Nastaliq+Urdu') &&
      i18nJs.includes('display=swap') &&
      i18nJs.includes('fonts.googleapis.com'),
      'js/i18n.js: dynamic Noto Nastaliq Urdu loader missing');
  }
  for (const doc of ['docs/CONTRACTS.md', 'docs/INSTRUCTIONS.md',
    'docs/ROADMAP-3.0.md', 'docs/BASELINE-3.0.md', 'docs/ERRORS.md']) {
    check(fs.existsSync(path.join(root, doc)), doc + ' missing');
  }
  check((scripts.test || '').includes('tests/fuzz.test.js'),
    'package.json: npm test must include the fuzz suite');
  check((scripts.test || '').includes('tests/offline.test.js'),
    'package.json: npm test must include the offline suite');
  check(sw.includes("'./js/core/offline.js'") &&
    sw.includes("event.data.type === 'SKIP_WAITING'"),
    'sw.js: offline shell + update-prompt SKIP_WAITING required');
}

// -------------------------------------------------------- secret scan
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const SKIP_FILES = new Set([
  'lib/three.module.js', // pinned third-party build
  'scripts/validate-deploy.js', // contains the patterns themselves
  'js/firebase-config.js' // public web client config by design
]);
const TEXT_EXT = /\.(js|json|html|css|md|yml|yaml|webmanifest|txt)$/;
const SECRET_PATTERNS = [
  { re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    label: 'private key block' },
  { re: /SERVER_PASSWORD\s*[:=]\s*['"][^'"]{4,}['"]/,
    label: 'SERVER_PASSWORD literal assignment' },
  { re: /(password|secret|token|api[_-]?key)\s*[:=]\s*['"][A-Za-z0-9_\-+/=]{24,}['"]/i,
    label: 'long secret-looking literal assignment' },
  { re: /Bearer\s+[A-Za-z0-9_\-.]{30,}/, label: 'bearer token literal' },
  { re: /AIza[0-9A-Za-z_\-]{35}/, label: 'Google API key outside allowlist' }
];
function scan(dir, rel) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        scan(path.join(dir, entry.name), rel + entry.name + '/');
      }
      continue;
    }
    const relPath = rel + entry.name;
    if (SKIP_FILES.has(relPath) || !TEXT_EXT.test(entry.name)) continue;
    const text = fs.readFileSync(path.join(dir, entry.name), 'utf8');
    for (const { re, label } of SECRET_PATTERNS) {
      const match = text.match(re);
      // Obvious test fixtures (fake/test/dummy/example values) are not
      // secrets; anything else secret-looking fails validation.
      if (match && !/(test|fake|dummy|example|placeholder)/i.test(match[0])) {
        problems.push('secret scan: ' + label + ' in ' + relPath);
      }
    }
  }
}
scan(root, '');

// ---------------------------------------------------------------- done
if (problems.length) {
  console.error('validate-deploy: ' + problems.length + ' problem(s):');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log('validate-deploy: OK (' + actionNames.length +
  ' actions rewritten, rules shape valid, no secrets found)');
