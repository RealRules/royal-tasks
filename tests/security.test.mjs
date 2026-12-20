// Security fixes from the December 2026 review, against a running server:
//   php -S 127.0.0.1:8080 -t . router.php
//   RK_ADMIN_PASS=... npm run test:security
// Covers: sign-in names that only look like an account, "Keep me signed in",
// the board key's compare-and-swap, files left behind by refused uploads,
// and a write sent again by an account that must change its password.
import { execFileSync } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = (process.env.RK_BASE || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const BASE = `${ORIGIN}/api/index.php`;
const ADMIN_USER = process.env.RK_ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.RK_ADMIN_PASS;
if (!ADMIN_PASS) { console.error('Set RK_ADMIN_PASS to the admin password.'); process.exit(2); }

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, extra); }
};

class Client {
  constructor() { this.jar = new Map(); this.csrf = ''; }
  cookieHeader() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(action, body = null) {
    const opts = { method: body ? 'POST' : 'GET', headers: { Origin: ORIGIN } };
    if (this.jar.size) opts.headers.Cookie = this.cookieHeader();
    if (body) {
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['X-CSRF-Token'] = this.csrf;
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(`${BASE}?action=${action}`, opts);
    this.take(r);
    let j; try { j = await r.json(); } catch { j = {}; }
    j._status = r.status;
    if (j.csrfToken) this.csrf = j.csrfToken;
    return j;
  }
  take(r) {
    for (const c of r.headers.getSetCookie?.() || []) {
      const [kv, ...attrs] = c.split(';');
      const i = kv.indexOf('=');
      const name = kv.slice(0, i).trim(), value = kv.slice(i + 1).trim();
      const expired = attrs.some((a) => /^\s*expires=/i.test(a) && Date.parse(a.split('=')[1]) < Date.now())
        || attrs.some((a) => /^\s*max-age=0/i.test(a)) || value === '' || value === 'deleted';
      if (expired) this.jar.delete(name); else this.jar.set(name, value);
    }
  }
  get(a) { return this.req(a); }
  post(a, b) { return this.req(a, b); }
  async login(u, p, extra = {}) { await this.get('me'); return this.post('login', { username: u, password: p, ...extra }); }
  async upload(action, fields, files) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    for (const [name, type, bytes] of files) fd.append('files[]', new Blob([bytes], { type }), name);
    const r = await fetch(`${BASE}?action=${action}`, {
      method: 'POST', body: fd,
      headers: { Origin: ORIGIN, Cookie: this.cookieHeader(), 'X-CSRF-Token': this.csrf },
    });
    let j; try { j = await r.json(); } catch { j = {}; }
    j._status = r.status;
    return j;
  }
}

const filesIn = (boardId) => {
  const dir = join(ROOT, 'uploads', boardId);
  return existsSync(dir) ? readdirSync(dir).filter((f) => !f.startsWith('.')) : [];
};

(async () => {
  const stamp = Date.now().toString(36);
  const admin = new Client();
  const lr = await admin.login(ADMIN_USER, ADMIN_PASS);
  ok(lr.ok, 'admin signs in', JSON.stringify(lr));
  if (!lr.ok) process.exit(1);

  const pw = 'Temp-Pass-' + stamp + '-ok';
  const newPw = 'Real-Pass-' + stamp + '-ok';
  const name = 'tsec' + stamp;
  const cr = await admin.post('create_user', { username: name, password: pw, displayName: name });
  ok(cr.ok, 'admin creates a test user', JSON.stringify(cr));
  const uid = cr.user?.id;
  const cleanup = async () => { if (uid) await admin.post('delete_user', { userId: uid, policy: 'delete', viewerPolicy: 'delete' }).catch(() => {}); };
  try {
    const A = new Client();
    await A.login(name, pw);
    ok((await A.post('change_password', { currentPassword: pw, newPassword: newPw })).ok, 'the user sets a password of their own');

    console.log('Sign-in names');
    // A spelling the database would match (accents, full width) is not an
    // account name: it finds nothing, even with the right password.
    for (const v of ['ä' + name.slice(1), name.toUpperCase().replace('T', 'Ｔ'), name.slice(0, -1) + 'ñ']) {
      const r = await new Client().login(v, newPw);
      ok(!r.ok && r._status === 401, `"${v}" does not sign in as ${name}`, JSON.stringify(r));
    }
    const upper = await new Client().login(name.toUpperCase(), newPw);
    ok(upper.ok, 'the name in capitals still signs in (names are not case sensitive)');

    console.log('Keep me signed in');
    const keep = new Client();
    const k1 = await keep.login(name, newPw, { remember: true });
    ok(k1.ok && k1.remembered === true && keep.jar.has('rk_remember'), 'ticked: a remembered device', JSON.stringify(k1));
    const once = new Client();
    const k2 = await once.login(name, newPw, { remember: false });
    ok(k2.ok && k2.remembered === false && !once.jar.has('rk_remember'), 'unticked: no remember cookie', JSON.stringify(k2));
    const me2 = await once.get('me');
    ok(me2.user && me2.remembered === false, '`me` says the sign-in is not remembered');
    // A password changed later in that session does not remember the device.
    const ch = await once.post('change_password', { currentPassword: newPw, newPassword: newPw + 'x' });
    ok(ch.ok && !once.jar.has('rk_remember'), 'changing the password in it does not remember the device either', JSON.stringify(ch));
    const back = await A.login(name, newPw + 'x');
    ok(back.ok && back.remembered === true, 'leaving the choice out keeps the old behaviour (remembered)');

    console.log('Board key compare-and-swap');
    const b = await A.post('create_board', { title: 'Sec ' + stamp });
    const bid = b.board?.id;
    ok(!!bid, 'a board to encrypt');
    const key = (salt, expectSalt) => ({ alg: 'argon2id13', salt, opslimit: 2, memlimit: 67108864, wrappedKey: 'w' + salt, recoveryWrappedKey: 'r' + salt, ...(expectSalt === undefined ? {} : { expectSalt }) });
    let r = await A.post('save_board_key', { boardId: bid, key: key('saltA') });
    ok(!r.ok && r._status === 409, 'a key without saying what it replaces is refused');
    r = await A.post('save_board_key', { boardId: bid, key: key('saltA', '') });
    ok(r.ok, 'the first setup is stored', JSON.stringify(r));
    r = await A.post('save_board_key', { boardId: bid, key: key('saltB', '') });
    ok(!r.ok && r._status === 409, 'a second "first setup" (another tab) is refused');
    r = await A.post('save_board_key', { boardId: bid, key: key('saltC', 'saltZ') });
    ok(!r.ok && r._status === 409, 'a new password for a key that is no longer there is refused');
    r = await A.post('save_board_key', { boardId: bid, key: key('saltD', 'saltA') });
    ok(r.ok, 'a new password for the key as it is now is stored', JSON.stringify(r));
    const gk = await A.get(`get_board_key&boardId=${encodeURIComponent(bid)}`);
    ok(gk.key?.salt === 'saltD', 'the stored key is the last accepted one', JSON.stringify(gk.key));

    console.log('Refused uploads leave nothing on disk');
    const b2 = await A.post('create_board', { title: 'Files ' + stamp });
    const bid2 = b2.board?.id;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const before = filesIn(bid2).length;
    const bg = await A.upload('upload_board_background', { boardId: bid2 }, [['a.png', 'image/png', png], ['b.png', 'image/png', png], ['c.png', 'image/png', png]]);
    ok(bg.ok && bg.board?.backgroundImage, 'a background from three files', JSON.stringify(bg).slice(0, 200));
    ok(filesIn(bid2).length === before + 1, 'only the picture used is kept', `${before} -> ${filesIn(bid2).length}`);
    const n1 = filesIn(bid2).length;
    const bad = await A.upload('upload_attachment', { boardId: bid2, cardId: 'c_doesnotexist' }, [['n.txt', 'text/plain', Buffer.from('x')]]);
    ok(!bad.ok, 'an attachment for a card that is not there is refused');
    ok(filesIn(bid2).length === n1, 'and its file is deleted', `${n1} -> ${filesIn(bid2).length}`);
    const svg = await A.upload('upload_board_background', { boardId: bid2 }, [['x.gif', 'image/gif', Buffer.from('not a gif')]]);
    ok(!svg.ok && filesIn(bid2).length === n1, 'a background that is not a picture leaves nothing', JSON.stringify(svg));

    console.log('A write sent again, after an administrator reset the password');
    const opId = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const first = await A.post('create_card', { boardId: bid2, listId: b2.board.lists[0].id, title: 'Once', opId });
    ok(first.ok, 'a write with an op id');
    const tmpPw = 'Admin-Set-' + stamp + '-ok';
    ok((await admin.post('update_user', { userId: uid, password: tmpPw })).ok, 'the administrator sets a temporary password');
    const R = new Client();
    await R.login(name, tmpPw);
    const again = await R.post('create_card', { boardId: bid2, listId: b2.board.lists[0].id, title: 'Once', opId });
    ok(!again.ok && again.mustChangePassword && !again.board, 'sending it again is refused until the password is changed', JSON.stringify(again).slice(0, 200));

    console.log('Leaving a board');
    const P = R; // signed in with the temporary password: sets a new one first
    ok((await P.post('change_password', { currentPassword: tmpPw, newPassword: newPw + 'y' })).ok, 'the user sets a new password');
    const adminId = lr.user?.id;
    const before2 = (await P.get('list_boards')).boards?.find((x) => x.id === bid2)?.version;
    const sneak = await admin.post('unshare_board', { boardId: bid2, userId: adminId });
    ok(!sneak.ok && sneak._status === 404 && !sneak.board, 'someone not on the board cannot "leave" it (and is not sent it)', JSON.stringify(sneak).slice(0, 200));
    const after2 = (await P.get('list_boards')).boards?.find((x) => x.id === bid2)?.version;
    ok(before2 === after2, 'and its version does not move', `${before2} -> ${after2}`);
    ok((await P.post('share_board', { boardId: bid2, username: ADMIN_USER, access: 'view' })).ok, 'the board shared with the administrator');
    const leave = await admin.post('unshare_board', { boardId: bid2, userId: adminId });
    ok(leave.ok && leave.board?.left === true && !leave.board?.lists && !leave.board?.cards, 'a member leaves, and is not sent the board', JSON.stringify(leave).slice(0, 200));
    ok(!(await admin.get('list_boards')).boards?.some((x) => x.id === bid2), 'and no longer has it');

    console.log('Private files on the development server (router.php)');
    for (const p of ['/CONFIG.PHP', '/config.php.', '/config.php%20', '/Config.Php', '/assets%5C..%5Cconfig.php',
      '/assets%5C..%5C.git%5Cconfig', '/x%5C.git%5Cconfig', '/uploads%5Cindex.html', '/UPLOADS/index.html',
      '/AGENTS.MD', '/package.json', '/composer.json', '/SRC/Helpers.php', '/tests/security.test.mjs', '/%2egit/config']) {
      const res = await fetch(ORIGIN + p, { redirect: 'manual' });
      const body = await res.text();
      ok(res.status === 404 && !/master_key|repositoryformatversion|<\?php/.test(body), `${p} is not served`, `${res.status}`);
    }
    for (const p of ['/', '/index.html', '/assets/js/app.js', '/manifest.json', '/sw.js', '/assets/vendor/libheif/libheif.wasm']) {
      ok((await fetch(ORIGIN + p)).status === 200, `${p} still is`);
    }
  } finally {
    await cleanup();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
