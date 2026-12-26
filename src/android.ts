/**
 * The Android app (android/, a Trusted Web Activity for this site): its APK downloads and the Digital Asset Links
 * file that lets it open the site full screen, without a browser bar.
 *
 * APKs are offered from two folders, newest version first: downloads/ in the image (scripts/build-apk.sh puts
 * them there) and <RECOMP_DATA_DIR>/apk on the volume (to publish a build without a new image).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { config } from './config.ts';
import { SECURITY_HEADERS } from './http.ts';

export const DEFAULT_ANDROID_PACKAGE = 'com.openrecomp.app';

/** The latest APK always answers here; versioned files at /download/recomp-<version>.apk. */
export const LATEST_APK_PATH = '/download/recomp.apk';

const APK_NAME = /^recomp-(\d{1,4})\.(\d{1,4})\.(\d{1,4})\.apk$/;
const BUNDLED_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'downloads');

export function apkDirs(): string[] {
  return [path.join(config.dataDir, 'apk'), BUNDLED_DIR];
}

export type Apk = { name: string; version: string; bytes: number; updatedAt: string; file: string; url: string; latestUrl: string };

const parts = (name: string) => (APK_NAME.exec(name) ?? []).slice(1).map(Number);

/** Newer versions first, numerically (0.10.0 before 0.9.0). */
export function compareApkNames(a: string, b: string): number {
  const va = parts(a);
  const vb = parts(b);
  for (let i = 0; i < 3; i++) if (va[i] !== vb[i]) return (vb[i] ?? 0) - (va[i] ?? 0);
  return 0;
}

/** A published APK by file name (only names like recomp-1.2.3.apk; the volume wins over the image). */
export function findApk(name: string, dirs = apkDirs()): Apk | null {
  if (!APK_NAME.test(name)) return null;
  for (const dir of dirs) {
    const file = path.join(dir, name);
    try {
      const info = fs.statSync(file);
      if (!info.isFile()) continue;
      return {
        name,
        version: parts(name).join('.'),
        bytes: info.size,
        updatedAt: info.mtime.toISOString(),
        file,
        url: `${config.url}/download/${name}`,
        latestUrl: `${config.url}${LATEST_APK_PATH}`,
      };
    } catch {
      /* not in this folder */
    }
  }
  return null;
}

export function latestApk(dirs = apkDirs()): Apk | null {
  const names = new Set<string>();
  for (const dir of dirs) {
    try {
      for (const n of fs.readdirSync(dir)) if (APK_NAME.test(n)) names.add(n);
    } catch {
      /* folder missing */
    }
  }
  for (const n of [...names].sort(compareApkNames)) {
    const apk = findApk(n, dirs);
    if (apk) return apk;
  }
  return null;
}

/** What the web app shows ("Get the Android app"), without server paths. */
export function apkInfo(): { version: string; bytes: number; updatedAt: string; url: string; latestUrl: string } | null {
  const a = latestApk();
  return a ? { version: a.version, bytes: a.bytes, updatedAt: a.updatedAt, url: a.url, latestUrl: a.latestUrl } : null;
}

/** /.well-known/assetlinks.json: this site trusts the app signed with these keys. */
export function assetLinks(fingerprints = config.androidCertSha256) {
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: config.androidPackage || DEFAULT_ANDROID_PACKAGE, sha256_cert_fingerprints: fingerprints },
    },
  ];
}

/** GET /download/recomp.apk (newest) or /download/recomp-1.2.3.apk. The caller checks the session; never cached by proxies. */
export function serveApk(req: IncomingMessage, res: ServerResponse, name: string): boolean {
  const latest = name === 'recomp.apk';
  const apk = latest ? latestApk() : findApk(name);
  if (!apk) return false;
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Length': String(apk.bytes),
    'Content-Disposition': `attachment; filename="${apk.name}"`,
    // Signed-in only: Cloudflare and other shared caches must never keep a copy.
    'Cache-Control': 'private, no-store',
  });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  fs.createReadStream(apk.file)
    .on('error', () => res.destroy())
    .pipe(res);
  return true;
}
