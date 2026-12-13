// The Unraid template (templates/vhs-time.xml) and Community Apps profile (ca_profile.xml): every setting in it is one the app reads, every folder is one it uses, and
// the app starts with the template's defaults, including the blank ones (Unraid passes those as empty values).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const xml = fs.readFileSync(path.join(ROOT, 'templates', 'vhs-time.xml'), 'utf8');
const unescape = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
const fields = [...xml.matchAll(/<Config ([^>]*)>([^<]*)<\/Config>/g)].map(([, attrs, value]) => {
  const f = { value: unescape(value) };
  for (const [, k, v] of attrs.matchAll(/(\w+)="([^"]*)"/g)) f[k] = unescape(v);
  return f;
});
const code = ['server.js', 'entry.js', ...fs.readdirSync(path.join(ROOT, 'src')).map((f) => path.join('src', f))]
  .filter((f) => f.endsWith('.js'))
  .map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'))
  .join('\n');

test('the template is complete: image, icon, and one entry per setting', () => {
  assert.match(
    xml,
    /<Repository>ghcr\.io\/abdiesel23\/vhs-time:latest<\/Repository>/,
    'lower case, as registries need',
  );
  assert.match(xml, /<Icon>https:\/\/raw\.githubusercontent\.com\/.+\/public\/icons\/icon-512\.png<\/Icon>/);
  assert.ok(fs.existsSync(path.join(ROOT, 'public', 'icons', 'icon-512.png')));
  assert.equal(xml.match(/<Config /g).length, fields.length, 'every field read');
  const targets = fields.map((f) => f.Target);
  assert.equal(new Set(targets).size, targets.length, 'no setting twice');
});

test('every setting in it is one the app reads', () => {
  const readByDocker = ['NVIDIA_VISIBLE_DEVICES']; // read by NVIDIA's container runtime, not the app
  for (const f of fields.filter((x) => x.Type === 'Variable' && !readByDocker.includes(x.Target))) {
    assert.ok(
      new RegExp(`(process\\.env|env)\\.${f.Target}\\b|['"]${f.Target}['"]`).test(code),
      `${f.Target} isn't read anywhere`,
    );
  }
});

test('every folder is one the app uses, matching the image', () => {
  const docker = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
  const paths = Object.fromEntries(fields.filter((x) => x.Type === 'Path').map((f) => [f.Target, f]));
  assert.deepEqual(Object.keys(paths).sort(), ['/data', '/data/backups', '/library', '/media']);
  assert.match(docker, /DATA_DIR=\/data/);
  assert.match(docker, /MEDIA_DIR=\/media/);
  assert.match(docker, /LIBRARY_DIR=\/library/);
  assert.equal(paths['/library'].Mode, 'ro', 'the library is read-only');
  assert.equal(paths['/data'].Required, 'true');
  assert.equal(paths['/data/backups'].value, '', 'optional: left empty, Unraid skips it');
  for (const secret of [
    'OIDC_CLIENT_SECRET',
    'SMTP_PASSWORD',
    'SETTINGS_KEY',
    'RADARR_API_KEY',
    'TMDB_API_KEY',
    'DISCORD_WEBHOOK_URL',
  ])
    assert.equal(fields.find((f) => f.Target === secret).Mask, 'true', `${secret} is hidden on screen`);
});

test("the app starts with the template's defaults, blanks included", () => {
  const env = { PATH: process.env.PATH };
  for (const f of fields.filter((x) => x.Type === 'Variable')) env[f.Target] = f.value; // as Unraid passes them
  Object.assign(env, {
    PUBLIC_URL: 'https://movies.example.com',
    OIDC_ISSUER: 'https://auth.example.com/application/o/vhs-time/',
    OIDC_CLIENT_ID: 'x',
    OIDC_CLIENT_SECRET: 'y',
    OIDC_ADMIN_GROUP: 'vhstime-admins',
  });
  const r = spawnSync(
    process.execPath,
    [
      '-e',
      `const c = require(${JSON.stringify(path.join(ROOT, 'src', 'config.js'))}); console.log(JSON.stringify({ k: c.KEEP_ROUNDS, b: c.BACKUP_MAX_COUNT, mb: c.BACKUP_MAX_TOTAL_MB, m: c.BACKUP_EMAIL_ADMINS }))`,
    ],
    { env, encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
  // the backup limits are on out of the box: 20 backups, 500 MB (emptying a field turns that limit off)
  assert.deepEqual(JSON.parse(r.stdout), { k: 2, b: 20, mb: 500, m: true });
});

test('Community Apps can read it: the profile, and where the template says it lives', () => {
  assert.match(
    xml,
    /<TemplateURL>https:\/\/raw\.githubusercontent\.com\/Abdiesel23\/vhs-time\/main\/templates\/vhs-time\.xml<\/TemplateURL>/,
  );
  const profile = fs.readFileSync(path.join(ROOT, 'ca_profile.xml'), 'utf8');
  assert.match(profile, /^<\?xml [^>]*\?>\s*<CommunityApplications>[\s\S]*<\/CommunityApplications>\s*$/);
  assert.match(profile, /<Profile>[^<]{40,}<\/Profile>/, 'a real description (Community Apps refuses an empty one)');
  assert.match(
    profile,
    /<Icon>https:\/\/raw\.githubusercontent\.com\/Abdiesel23\/vhs-time\/main\/public\/icons\/icon-512\.png<\/Icon>/,
  );
  assert.ok(fs.existsSync(path.join(ROOT, 'LICENSE')), 'Community Apps needs an open-source licence');
  // one template only: a second copy would be listed as a second app
  const xmls = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.git'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.xml')) xmls.push(path.relative(ROOT, p));
    }
  };
  walk(ROOT);
  assert.deepEqual(xmls.sort(), ['ca_profile.xml', path.join('templates', 'vhs-time.xml')]);
});
