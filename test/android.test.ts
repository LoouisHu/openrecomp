import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { client, login, startServer, testEnv, TEST_ORIGIN, type Server } from './helpers.ts';

const TEST_SHA256 = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
const dataDir = testEnv({ RECOMP_ANDROID_CERT_SHA256: TEST_SHA256 });
const android = await import('../src/android.ts');

const FIXTURE_APK = 'recomp-1.0.1.apk';
const FIXTURE_BYTES = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(120_000, 1)]);

let srv: Server;
before(async () => {
  const apkDir = path.join(dataDir, 'apk');
  fs.mkdirSync(apkDir, { recursive: true });
  fs.writeFileSync(path.join(apkDir, FIXTURE_APK), FIXTURE_BYTES);
  srv = await startServer();
});
after(() => srv.close());

test('a published APK on the data volume is discovered and looks like a zip', () => {
  const latest = android.latestApk();
  assert.ok(latest);
  assert.equal(latest.name, FIXTURE_APK);
  const head = fs.readFileSync(latest.file).subarray(0, 2).toString('latin1');
  assert.equal(head, 'PK');
});

test('the Android manifest declares every androidbrowserhelper component the launcher touches', () => {
  const manifest = fs.readFileSync(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  // LauncherActivity flips ManageDataLauncherActivity on/off with setComponentEnabledSetting() on every launch; if it
  // isn't declared that throws inside onCreate and the app crashes on start (the 1.0.0 bug).
  for (const cls of ['LauncherActivity', 'ManageDataLauncherActivity', 'WebViewFallbackActivity', 'FocusActivity']) {
    assert.match(manifest, new RegExp(`android:name="com\\.google\\.androidbrowserhelper\\.trusted\\.${cls}"`), cls);
  }
  assert.match(manifest, /android:manageSpaceActivity="com\.google\.androidbrowserhelper\.trusted\.ManageDataLauncherActivity"/);
});

test('version ordering and names', () => {
  assert.deepEqual(['recomp-0.9.0.apk', 'recomp-0.10.0.apk', 'recomp-1.0.0.apk'].sort(android.compareApkNames), ['recomp-1.0.0.apk', 'recomp-0.10.0.apk', 'recomp-0.9.0.apk']);
  assert.equal(android.findApk('../package.json'), null);
  assert.equal(android.findApk('recomp-1.0.0.apk.bak'), null);
  assert.equal(android.findApk('recomp-1.0.apk'), null);
});

test('assetlinks.json names the app and the release key (public, no cookie)', async () => {
  const r = await fetch(srv.base + '/.well-known/assetlinks.json');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type')!, /^application\/json/);
  const j = (await r.json()) as any;
  assert.deepEqual(j[0].relation, ['delegate_permission/common.handle_all_urls']);
  assert.equal(j[0].target.namespace, 'android_app');
  assert.equal(j[0].target.package_name, 'com.openrecomp.app');
  assert.deepEqual(j[0].target.sha256_cert_fingerprints, [TEST_SHA256]);
});

test('download: signed out, every APK URL redirects to /login and never serves the APK', async () => {
  const cases: [string, string][] = [
    ['GET', '/download'],
    ['GET', '/android'],
    ['GET', '/download/recomp.apk'],
    ['HEAD', '/download/recomp.apk'],
    ['GET', `/download/${FIXTURE_APK}`],
    ['GET', '/download/recomp-99.0.0.apk'],
  ];
  for (const [method, p] of cases) {
    const r = await fetch(srv.base + p, { method, redirect: 'manual' });
    assert.equal(r.status, 302, `${method} ${p}`);
    assert.equal(r.headers.get('location'), `/login?next=${encodeURIComponent(p)}`, `${method} ${p}`);
    assert.notEqual(r.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.equal(r.headers.get('content-disposition'), null);
    assert.match(r.headers.get('cache-control')!, /private/);
    assert.equal((await r.arrayBuffer()).byteLength, 0);
  }
  // After signing in, the login form sends the user back to the APK.
  const back = await fetch(srv.base + '/login', {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: TEST_ORIGIN },
    body: new URLSearchParams({ password: 'dev', next: '/download/recomp.apk' }).toString(),
  });
  assert.equal(back.status, 303);
  assert.equal(back.headers.get('location'), '/download/recomp.apk');
  // A bad cookie is the same as none.
  const forged = await fetch(srv.base + '/download/recomp.apk', { redirect: 'manual', headers: { Cookie: 'recomp_session=forged' } });
  assert.equal(forged.status, 302);
});

test('download: signed in, latest and versioned APK with private, no-store caching', async () => {
  const cookie = await login(srv.base, 'dev');
  const latestName = FIXTURE_APK;
  const bytes = FIXTURE_BYTES;
  const r = await fetch(srv.base + '/download/recomp.apk', { headers: { Cookie: cookie } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(r.headers.get('content-length'), String(bytes.length));
  assert.equal(r.headers.get('content-disposition'), `attachment; filename="${latestName}"`);
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), bytes);

  const head = await fetch(srv.base + '/download/recomp.apk', { method: 'HEAD', headers: { Cookie: cookie } });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(bytes.length));
  assert.equal(head.headers.get('cache-control'), 'private, no-store');

  const v = await fetch(`${srv.base}/download/${latestName}`, { method: 'HEAD', headers: { Cookie: cookie } });
  assert.equal(v.status, 200);
  assert.equal(v.headers.get('cache-control'), 'private, no-store');

  const short = await fetch(srv.base + '/download', { redirect: 'manual', headers: { Cookie: cookie } });
  assert.equal(short.status, 302);
  assert.equal(short.headers.get('location'), '/download/recomp.apk');
  const get = (p: string) => fetch(srv.base + p, { headers: { Cookie: cookie } });
  assert.equal((await get('/download/recomp-99.0.0.apk')).status, 404);
  assert.equal((await get('/download/..%2Fpackage.json')).status, 404);
  assert.equal((await get('/download/secret.txt')).status, 404);
});

test('a newer APK on the data volume takes over "latest"', async () => {
  const cookie = await login(srv.base, 'dev');
  const dir = path.join(dataDir, 'apk');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'recomp-99.1.0.apk'), Buffer.from('PK fake'));
  try {
    const r = await fetch(srv.base + '/download/recomp.apk', { headers: { Cookie: cookie } });
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="recomp-99.1.0.apk"');
    assert.equal(await r.text(), 'PK fake');
    assert.equal(android.apkInfo()!.version, '99.1.0');
  } finally {
    fs.rmSync(path.join(dir, 'recomp-99.1.0.apk'));
  }
});

test('the login page has no APK link; only the signed-in /api/app offers it', async () => {
  const html = await (await fetch(srv.base + '/login')).text();
  assert.doesNotMatch(html, /\/download\/recomp\.apk/);
  assert.doesNotMatch(html, /\/download/);
  assert.doesNotMatch(html, /Android app/i);
  assert.doesNotMatch(html, /\.apk/);
  const call = client(srv.base, await login(srv.base, 'dev'));
  const app = (await call('GET', '/api/app')).data;
  assert.equal(app.android.latestUrl, 'https://recomp.example.test/download/recomp.apk');
  assert.match(app.android.url, /^https:\/\/recomp\.example\.test\/download\/recomp-\d+\.\d+\.\d+\.apk$/);
  assert.ok(app.android.bytes > 100_000);
  assert.equal((await fetch(srv.base + '/api/app')).status, 401, 'the API itself still needs a session');
});
