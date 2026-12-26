/** static/sw.js in a small stand-in for the browser: what the app opens with when the server is quick, slow or gone. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const SW = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'static/sw.js'), 'utf8');
const BASE = 'https://app.test';
const shell = (build: string) => new Response(`<div id="app" data-build="${build}">${build}</div>`, { headers: { 'Content-Type': 'text/html' } });

function phone() {
  const stores = new Map<string, Map<string, Response>>();
  const nameOf = (r: any) => (typeof r === 'string' ? r : new URL(r.url).pathname);
  const caches = {
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return { match: async (r: any) => store.get(nameOf(r))?.clone(), put: async (r: any, res: Response) => void store.set(nameOf(r), res) };
    },
    match: async (r: any, { cacheName }: { cacheName: string }) => stores.get(cacheName)?.get(nameOf(r))?.clone(),
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  /** The server: which build it runs (`files`: another one still answers for the files), how long it takes, whether it answers. */
  const server = { build: 'one', wait: 0, down: false, asked: [] as string[], files: '' };
  const told: any[] = [];
  const listeners: Record<string, (e: any) => void> = {};
  const fetchStub = async (r: any) => {
    const { pathname } = new URL(r.url);
    server.asked.push(pathname);
    const { build, wait } = server;
    if (wait) await new Promise((ok) => setTimeout(ok, wait));
    if (server.down) throw new TypeError('no signal');
    if (!/^\/(static|manifest)/.test(pathname)) return shell(build);
    const from = server.files || build;
    const asked = /^\/static\/b\/([^/]+)\//.exec(pathname)?.[1];
    return new Response(`${from}:${pathname.split('/').pop()}`, { headers: { 'Cache-Control': asked && asked !== from ? 'no-store' : 'no-cache' } });
  };
  class Req {
    url: string;
    method = 'GET';
    mode: string;
    constructor(u: any, init: any = {}) {
      this.url = new URL(typeof u === 'string' ? u : u.url, BASE).href;
      this.mode = init.mode ?? 'cors';
    }
  }
  const self = {
    location: { origin: BASE },
    addEventListener: (type: string, fn: (e: any) => void) => (listeners[type] = fn),
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [{ postMessage: (m: any) => told.push(m) }] },
  };
  vm.runInNewContext(SW, { self, caches, fetch: fetchStub, Request: Req, Response, URL, setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent, console });
  const fire = async (type: string, extra: object = {}) => {
    const later: Promise<unknown>[] = [];
    let answer: Promise<Response> | undefined;
    listeners[type]!({ ...extra, waitUntil: (p: Promise<unknown>) => later.push(p), respondWith: (p: Promise<Response>) => (answer = p) });
    const text = answer ? await (await answer).text() : null;
    return { text, rest: () => Promise.all(later) };
  };
  return {
    server,
    told,
    stores,
    install: async () => {
      await (await fire('install')).rest();
      await (await fire('activate')).rest();
    },
    open: (p: string) => fire('fetch', { request: new Req(p, { mode: 'navigate' }) }),
    file: async (p: string) => (await fire('fetch', { request: new Req(p) })).text,
  };
}

test('service worker: a quick server gives the page, its files come from the phone', async () => {
  const p = phone();
  await p.install();
  const page = await p.open('/');
  assert.match(page.text!, /data-build="one"/);
  await page.rest();
  p.server.asked.length = 0;
  assert.equal(await p.file('/static/b/one/js/dom.js'), 'one:dom.js');
  assert.equal(await p.file('/static/b/one/js/views/today.js?v=one'), 'one:today.js');
  assert.deepEqual(p.server.asked, [], 'nothing asked again');
});

test('service worker: a slow server or none gives the kept page, and a new build waits for the next one', async () => {
  const p = phone();
  await p.install();
  p.server.build = 'two';
  p.server.wait = 700;
  const slow = await p.open('/');
  assert.match(slow.text!, /data-build="one"/, 'not waited for');
  assert.equal(await p.file('/static/b/one/js/dom.js'), 'one:dom.js', 'with the files of the same build');
  p.server.wait = 0;
  await slow.rest();
  assert.deepEqual(p.told.map((m) => ({ ...m })), [{ type: 'new-build', build: 'two' }], 'the open page hears about it');
  assert.equal(await p.file('/static/b/one/js/views/food.js'), 'one:food.js', 'and still gets its own build');
  p.server.down = true;
  assert.match((await p.open('/food')).text!, /data-build="two"/);
  assert.equal(await p.file('/static/b/two/js/dom.js'), 'two:dom.js');
  p.server.down = false;
  p.server.build = 'three';
  await (await p.open('/')).rest();
  assert.deepEqual([...p.stores.keys()].sort(), ['recomp-v6', 'recomp-v6:three', 'recomp-v6:two'], 'older builds are removed');
});

test('service worker: a deploy halfway never leaves a mixed set of files', async () => {
  const p = phone();
  await p.install();
  // The page comes from the new server, its files from the old one that is still running.
  p.server.build = 'two';
  p.server.files = 'one';
  const page = await p.open('/');
  assert.match(page.text!, /data-build="two"/);
  await page.rest();
  assert.ok(!p.stores.has('recomp-v6:two'));
  p.server.down = true;
  assert.match((await p.open('/')).text!, /data-build="one"/, 'the last complete build stays');
});
