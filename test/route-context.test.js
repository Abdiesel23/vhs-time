// Every route file takes what it needs from the context server.js hands it (const { ... } = ctx). A name that isn't
// in the context would only fail when that code runs, so this checks the lists against each other up front.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path');

const ROOT = path.resolve(__dirname, '..');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const start = server.indexOf('const ctx = {');
const ctxKeys = new Set(
  server
    .slice(start + 'const ctx = {'.length, server.indexOf('};', start))
    .split('\n')
    .map((l) => l.trim().replace(/,$/, '').split(':')[0].trim())
    .filter(Boolean),
);
const routeDir = path.join(ROOT, 'src', 'routes');
const asked = Object.fromEntries(
  fs
    .readdirSync(routeDir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => {
      const m = fs.readFileSync(path.join(routeDir, f), 'utf8').match(/const\s*\{([^}]*)\}\s*=\s*ctx/);
      const names = m
        ? m[1]
            .split(',')
            .map((x) => x.trim().split(':')[0].trim())
            .filter(Boolean)
        : [];
      return [f, names];
    }),
);

test('the context was found', () => {
  assert.ok(ctxKeys.size > 20, `found ${ctxKeys.size} names in the context`);
});

test('every route file takes its names from the context', () => {
  for (const [file, names] of Object.entries(asked)) assert.ok(names.length, `${file} doesn't read from ctx`);
});

test('every name a route asks for is in the context', () => {
  const missing = Object.entries(asked).flatMap(([file, names]) =>
    names.filter((n) => !ctxKeys.has(n)).map((n) => `${file}: ${n}`),
  );
  assert.deepEqual(missing, [], 'not in the context');
});

test('everything in the context is used by some route', () => {
  const used = new Set(Object.values(asked).flat());
  const unused = [...ctxKeys].filter((k) => !used.has(k));
  assert.deepEqual(unused, [], 'in the context but no route uses it');
});
