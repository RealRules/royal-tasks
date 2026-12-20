// Card face, card dialog, header and start-up behaviour (headless Chrome).
//   RK_ADMIN_PASS=... npm run test:cards
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = (process.env.RK_BASE || 'http://127.0.0.1:8080').replace(/\/+$/, '') + '/';
const ADMIN_USER = process.env.RK_ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.RK_ADMIN_PASS;
if (!ADMIN_PASS) { console.error('Set RK_ADMIN_PASS to the admin password.'); process.exit(2); }

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, extra); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Records, from the very first paint, whether the login form was ever shown.
const WATCH_LOGIN = () => {
  window.__loginShown = false;
  window.__firstPaint = null;
  const check = () => {
    const el = document.getElementById('login-screen');
    if (el && !el.classList.contains('hidden')) window.__loginShown = true;
  };
  document.addEventListener('DOMContentLoaded', () => {
    window.__firstPaint = {
      loading: !document.getElementById('loading-screen')?.classList.contains('hidden'),
      login: !document.getElementById('login-screen')?.classList.contains('hidden'),
    };
    check();
    const el = document.getElementById('login-screen');
    if (el) new MutationObserver(check).observe(el, { attributes: true, attributeFilter: ['class'] });
  });
};

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
  const errors = [];
  const newPage = async (ctx) => {
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) errors.push('CSP: ' + m.text()); });
    await p.evaluateOnNewDocument(WATCH_LOGIN);
    await p.setViewport({ width: 1300, height: 900 });
    return p;
  };

  console.log('Start-up');
  const ctx = await browser.createBrowserContext();
  const p = await newPage(ctx);
  await p.goto(BASE, { waitUntil: 'domcontentloaded' });
  const first = await p.evaluate(() => window.__firstPaint);
  ok(first && first.loading && !first.login, 'first paint says "Loading Royal Kanban", not the login form', JSON.stringify(first));
  await p.waitForSelector('#login-screen:not(.hidden)');
  ok(await p.$eval('#loading-screen', (el) => el.classList.contains('hidden')), 'signed out: loading gives way to the login form');
  await p.type('#login-user', ADMIN_USER);
  await p.type('#login-pass', ADMIN_PASS);
  await p.click('#login-form button[type=submit]');
  await p.waitForSelector('#app:not(.hidden)');
  await p.reload({ waitUntil: 'networkidle0' });
  await p.waitForSelector('#app:not(.hidden)');
  ok(!(await p.evaluate(() => window.__loginShown)), 'signed in: a reload goes straight to the boards, no login flash');

  // A browser whose session is gone but which kept the remember cookie.
  const remember = (await ctx.cookies()).find((c) => c.name === 'rk_remember');
  ok(!!remember, 'sign-in leaves a long-lived remember cookie', '');
  ok(remember && remember.expires * 1000 > Date.now() + 300 * 86400000 && remember.httpOnly, 'remember cookie lasts ~400 days and is HttpOnly');
  const ctx2 = await browser.createBrowserContext();
  await ctx2.setCookie({ ...remember });
  const p2 = await newPage(ctx2);
  await p2.goto(BASE, { waitUntil: 'networkidle0' });
  await p2.waitForSelector('#app:not(.hidden)', { timeout: 10000 });
  ok(!(await p2.evaluate(() => window.__loginShown)), 'a new session is signed in from the remember cookie alone');
  await p2.close();
  await ctx2.close();

  console.log('Header');
  ok(await p.$eval('#user-menu', (el) => el.hidden), 'user menu starts closed');
  await p.click('#btn-user');
  const menu = await p.$eval('#user-menu', (el) => ({ hidden: el.hidden, items: [...el.querySelectorAll('.menu-item')].map((b) => b.textContent.trim()) }));
  ok(!menu.hidden && menu.items.join('|') === '👤Profile|⚙Preferences|🔑Password|⎋Logout', `user name opens Profile / Preferences / Password / Logout (${menu.items.join(', ')})`);
  ok(await p.$eval('#mi-credit', (a) => a.href === 'https://github.com/RealRules/royal-tasks' && /noopener/.test(a.rel) && /Jesper Juul/.test(a.textContent) && /© 2026/.test(a.textContent)),
    'the user menu ends with the credit, linking to the GitHub repository');
  await p.keyboard.press('Escape');
  ok(await p.$eval('#user-menu', (el) => el.hidden), 'Esc closes the user menu');
  ok(!(await p.$('header #btn-logout:not(.menu-item)')) && !(await p.$('header > div > #btn-password')), 'no separate Password / Logout buttons');
  ok(!(await p.$('header [data-build-stamp]')), 'the header does not show the build time (the boards list does)');

  console.log('Card face');
  const setup = await p.evaluate(async () => {
    const app = window.app;
    const d = await app.api.call('create_board', { title: 'Cards test ' + Date.now() });
    app.store.updateBoardInPlace(d.board);
    app.store.selectBoard(d.board.id);
    const b = app.store.activeBoard;
    const day = (n) => {
      const t = new Date(); t.setDate(t.getDate() + n);
      return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    };
    const specs = [['Overdue', -1], ['Today', 0], ['In 2 days', 2], ['In 5 days', 5], ['In 12 days', 12], ['Done today', 0], ['No date', null]];
    const ids = {};
    let last;
    for (const [title, n] of specs) {
      const c = await app.api.call('create_card', { boardId: b.id, listId: b.lists[0].id, title });
      ids[title] = c.card.id;
      last = c;
      if (n !== null) last = await app.api.call('update_card', { boardId: b.id, cardId: c.card.id, dueDate: day(n) });
    }
    last = await app.api.call('complete_card', { boardId: b.id, cardId: ids['Done today'], completed: true });
    app.store.updateBoardInPlace(last.board);
    app.render();
    return { boardId: b.id, ids, today: day(0) };
  });
  try {
  await p.waitForSelector('#lists .card [data-card-due]');
  const chip = (title) => p.evaluate((id) => {
    const el = document.querySelector(`#lists .card[data-card-id="${id}"] [data-card-due]`);
    return { hidden: el.hidden, text: el.textContent, cls: el.className };
  }, setup.ids[title]);
  const expect = { 'Overdue': 'due-red', 'Today': 'due-red', 'In 2 days': 'due-yellow', 'In 5 days': 'due-green', 'In 12 days': '' };
  for (const [title, cls] of Object.entries(expect)) {
    const c = await chip(title);
    const has = ['due-red', 'due-yellow', 'due-green'].filter((k) => c.cls.includes(k)).join('');
    ok(!c.hidden && has === cls, `${title}: date shown${cls ? ' on ' + cls.slice(4) : ', uncoloured'} (${c.text} ${has || 'none'})`);
  }
  const doneChip = await chip('Done today');
  ok(!doneChip.hidden && doneChip.text === setup.today && !/due-/.test(doneChip.cls), 'a completed card shows its date without colour');
  ok((await chip('No date')).hidden, 'no date, no chip');
  ok(await p.evaluate((id) => document.querySelector(`#lists .card[data-card-id="${id}"] [data-card-check]`).getAttribute('aria-checked') === 'true',
    setup.ids['Done today']), 'completed card shows a ticked box');

  // Tick "Today" on the card face: it completes, loses its colour, does not open.
  const todaySel = `#lists .card[data-card-id="${setup.ids['Today']}"]`;
  const tickBox = await p.$eval(`${todaySel} [data-card-check]`, (el) => {
    const r = el.getBoundingClientRect(), card = el.closest('.card').getBoundingClientRect();
    return { left: r.left - card.left, top: r.top - card.top };
  });
  ok(tickBox.left < 20 && tickBox.top < 20, 'the tick sits at the top left of the card');
  await p.click(`${todaySel} [data-card-check]`);
  await sleep(600);
  const ticked = await p.evaluate((sel, bid, id) => ({
    aria: document.querySelector(`${sel} [data-card-check]`).getAttribute('aria-checked'),
    cls: document.querySelector(`${sel} [data-card-due]`).className,
    open: !!window.app.modal.cardId,
  }), todaySel, setup.boardId, setup.ids['Today']);
  const serverDone = await p.evaluate(async (bid, id) => (await window.app.api.call('list_boards')).boards
    .find((b) => b.id === bid).cards.find((c) => c.id === id).completed, setup.boardId, setup.ids['Today']);
  ok(ticked.aria === 'true' && !/due-/.test(ticked.cls) && serverDone === true, 'ticking marks it complete and drops the colour');
  ok(!ticked.open, 'ticking does not open the card');

  console.log('Card dialog');
  await p.evaluate(() => { try { localStorage.removeItem('rk.showHistory'); } catch {} });
  await p.click(`#lists .card[data-card-id="${setup.ids['In 2 days']}"] .card-title`);
  await p.waitForSelector('#card-modal .modal-card');
  const dlg = await p.evaluate(() => {
    const root = document.getElementById('card-modal');
    const title = root.querySelector('#cm-title').getBoundingClientRect();
    const due = root.querySelector('#cm-due').getBoundingClientRect();
    const att = [...root.querySelectorAll('.micro')].find((e) => e.textContent.trim() === 'Attachments');
    const up = root.querySelector('#cm-upload');
    return {
      listSelect: !!root.querySelector('#cm-list, select'),
      dateBelow: due.top > root.querySelector('#cm-title').getBoundingClientRect().bottom && due.bottom < root.querySelector('#cm-desc-view').getBoundingClientRect().top
        && root.querySelector('#cm-due-btn')?.hidden === true,
      titleBorder: getComputedStyle(root.querySelector('#cm-title')).borderTopColor,
      noComments: /No comments yet/.test(root.textContent),
      dueCls: root.querySelector('#cm-due').className,
      historyHidden: root.querySelector('#cm-history').hidden,
      emptyTexts: /No checklists yet|No attachments yet/.test(root.textContent),
      typeHint: /images, PDFs|max 12 MB/.test(root.textContent) || root.querySelector('#cm-file').hasAttribute('accept'),
      // No files yet: Attach is a button in the row under the title, and
      // the Attachments section (below the comments) is not shown.
      uploadSameRow: !!root.querySelector('#cm-actions #cm-upload') && att.closest('[hidden]') !== null,
      uploadHeight: up.getBoundingClientRect().height,
      saveButton: !!root.querySelector('#cm-save') || /Save details/.test(root.textContent),
      tickLeft: root.querySelector('#cm-complete').getBoundingClientRect().left < title.left,
      tickOffset: (() => { const t = root.querySelector('#cm-complete').getBoundingClientRect();
        return Math.abs((t.top + t.height / 2) - (title.top + title.height / 2)); })(),
      bottomButtons: !!root.querySelector('button.btn#cm-archive, button.btn#cm-delete'),
    };
  });
  ok(!dlg.listSelect, 'no list dropdown in the card dialog');
  ok(dlg.dateBelow, 'a card with a date shows it on its own line under the title (its Date button gone from the row)');
  ok(/rgba\(0, 0, 0, 0\)|transparent/.test(dlg.titleBorder), `no border around the title (${dlg.titleBorder})`);
  ok(!dlg.noComments, 'no "No comments yet."');
  ok(/due-yellow/.test(dlg.dueCls), 'the dialog colours the date too (2 days: yellow)');
  ok(dlg.tickLeft, 'the dialog has the Mark complete tick at the left');
  ok(dlg.tickOffset < 2, `the tick and the title are aligned (${dlg.tickOffset.toFixed(1)}px apart)`);
  ok(!dlg.emptyTexts, 'no "No checklists yet" / "No attachments yet"');
  ok(dlg.uploadSameRow, 'a card without files: Attach is in the row of buttons, the Attachments section not shown');
  ok(dlg.uploadHeight < 36, `Attach files is less tall than a standard button (${dlg.uploadHeight}px)`);
  ok(!dlg.saveButton, 'no "Save details" button');
  ok(!dlg.typeHint, 'no attachment types listed or enforced by the picker');
  ok(!dlg.bottomButtons, 'Archive / Delete moved out of the button row');
  ok(dlg.historyHidden, 'history is hidden by default');
  // Checklist title and items read as plain text: no box around them.
  await p.evaluate(async (bid, cid) => {
    const app = window.app;
    let d = await app.api.call('add_checklist', { boardId: bid, cardId: cid, title: 'Steps' });
    const kid = d.board.cards.find((c) => c.id === cid).checklists[0].id;
    d = await app.api.call('add_item', { boardId: bid, cardId: cid, checklistId: kid, text: 'First step' });
    app.store.updateBoardInPlace(d.board, true);
    app.modal.refreshChecklists();
  }, setup.boardId, setup.ids['In 2 days']);
  await p.waitForSelector('#card-modal .check-item');
  const boxes = await p.evaluate(() => {
    const root = document.getElementById('card-modal');
    const visible = (el) => {
      const cs = getComputedStyle(el);
      const seen = (w, c) => parseFloat(w) > 0 && !/rgba\(0, 0, 0, 0\)|transparent/.test(c);
      return seen(cs.borderTopWidth, cs.borderTopColor) || seen(cs.borderLeftWidth, cs.borderLeftColor);
    };
    return { title: visible(root.querySelector('[data-checklist-title]')), item: visible(root.querySelector('.check-item')) };
  });
  ok(!boxes.title && !boxes.item, `no box around the checklist title or its items (${JSON.stringify(boxes)})`);
  await p.click('#cm-menu-btn');
  const items = await p.$$eval('#cm-menu .menu-item', (els) => els.filter((e) => !e.hidden).map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  ok(items.length === 5 && /Archive/.test(items[0]) && /Move to another board/.test(items[1]) && /Delete card/.test(items[2])
    && /Set title image/.test(items[3]) && /Show history/.test(items[4]),
    `⋯ menu: ${items.join(' | ')}`);
  await p.click('#cm-history-toggle');
  ok(!(await p.$eval('#cm-history', (el) => el.hidden)), 'Show history reveals the activity');
  await p.evaluate(() => window.app.modal.close());
  await p.click(`#lists .card[data-card-id="${setup.ids['In 5 days']}"] .card-title`);
  await p.waitForSelector('#card-modal #cm-history');
  ok(!(await p.$eval('#cm-history', (el) => el.hidden)), 'the history choice is remembered');
  await p.click('#cm-menu-btn');
  await p.click('#cm-history-toggle');
  ok(await p.$eval('#cm-history', (el) => el.hidden), 'and can be turned off again');
  await p.click('#cm-complete');
  await sleep(600);
  ok(await p.evaluate((bid, id) => window.app.store.boards.find((b) => b.id === bid).cards.find((c) => c.id === id).completed === true
    && !/due-/.test(document.getElementById('cm-due').className), setup.boardId, setup.ids['In 5 days']),
    'ticking in the dialog completes the card and drops the colour');
  await p.evaluate(() => window.app.modal.close());

  console.log('Saving as you go');
  const cardOf = (id) => p.evaluate(async (bid, id) => (await window.app.api.call('list_boards')).boards
    .find((b) => b.id === bid).cards.find((c) => c.id === id), setup.boardId, id);
  const faceOf = (id) => p.evaluate((id) => {
    const el = document.querySelector(`#lists .card[data-card-id="${id}"]`);
    return { title: el.querySelector('.card-title').textContent, due: el.querySelector('[data-card-due]').textContent,
      cls: el.querySelector('[data-card-due]').className };
  }, id);
  const nid = setup.ids['In 12 days'];
  await p.click(`#lists .card[data-card-id="${nid}"] .card-title`);
  await p.waitForSelector('#card-modal #cm-due');
  // A new finish date: saved at once and shown on the board behind the dialog.
  const tomorrow = await p.evaluate(() => {
    const t = new Date(); t.setDate(t.getDate() + 1);
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  });
  await p.$eval('#cm-due', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, tomorrow);
  await sleep(700);
  ok(await p.evaluate(() => !!window.app.modal.cardId), 'the dialog stays open while the date is changed');
  let face = await faceOf(nid);
  ok(face.due === tomorrow && /due-yellow/.test(face.cls), `the board card shows the new date at once (${face.due}, ${face.cls})`);
  ok((await cardOf(nid)).dueDate?.startsWith(tomorrow), 'the new date is saved without a Save button');
  // The title saves when the field is left; Enter in it saves and closes.
  await p.focus('#cm-title');
  await p.$eval('#cm-title', (el) => el.select());
  await p.keyboard.type('Renamed in place');
  await p.keyboard.press('Enter');
  await sleep(700);
  ok(!(await p.evaluate(() => window.app.modal.cardId)), 'Enter in the title closes the card');
  ok((await cardOf(nid)).title === 'Renamed in place' && (await faceOf(nid)).title === 'Renamed in place', 'and the new title is saved and shown');
  // Enter anywhere else in the open card closes it too.
  await p.click(`#lists .card[data-card-id="${nid}"] .card-title`);
  await p.waitForSelector('#card-modal .modal-card');
  await p.keyboard.press('Enter');
  await sleep(300);
  ok(!(await p.evaluate(() => window.app.modal.cardId)), 'Enter in the open card closes it');
  // The description saves when the editor is left (here: by closing with Esc).
  await p.click(`#lists .card[data-card-id="${nid}"] .card-title`);
  await p.waitForSelector('#card-modal #cm-desc-view');
  await p.click('#cm-desc-view');
  await p.waitForSelector('#cm-desc-edit:focus');
  await p.keyboard.type('Written, not saved by hand');
  await p.keyboard.press('Enter'); // a new line in the description, not a close
  ok(await p.evaluate(() => !!window.app.modal.cardId), 'Enter in the description makes a new line');
  await p.keyboard.type('second line');
  await p.click('#cm-title'); // leaving the editor saves it
  await sleep(700);
  const saved = (await cardOf(nid)).description || '';
  ok(/Written, not saved by hand/.test(saved) && /second line/.test(saved), 'the description saves when the editor is left');
  // Enter in a checklist's new-item field still adds an item.
  await p.click('#cm-add-list');
  await p.waitForSelector('#card-modal [data-new-item]');
  await p.type('#card-modal [data-new-item]', 'Item by Enter');
  await p.keyboard.press('Enter');
  await sleep(700);
  ok(await p.evaluate(() => !!window.app.modal.cardId) && /Item by Enter/.test(await p.$eval('#cm-checklists', (el) => el.textContent)),
    'Enter in a checklist item field adds the item, the card stays open');
  await p.evaluate(() => window.app.modal.close());

  console.log('Board header, sidebar, card face');
  ok(await p.evaluate(() => document.title.startsWith('Royal Tasks') && /ROYAL\s*TASKS/.test(document.querySelector('.app-header').textContent)),
    'the app is called Royal Tasks');
  ok(await p.evaluate(() => /build \d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(document.querySelector('#sidebar [data-build-stamp]').textContent)),
    'the boards menu shows the build time at the bottom');
  ok(!(await p.$('#lists [data-card-archive], #lists [data-card-delete], #lists .card-actions')), 'cards on the board have no archive / delete buttons');
  ok(await p.evaluate(() => !/technical dashboard/i.test(document.title + document.body.textContent)), 'it says "Technical Dashboard" nowhere');
  ok(await p.evaluate(() => !/scheme/i.test(document.getElementById('board-meta').textContent)), 'the board status does not name the scheme');
  ok(await p.evaluate(() => /^\d+ lists? · \d+ cards?$/.test(document.getElementById('board-counts').textContent)
    && !/\d+ lists?/.test(document.getElementById('board-meta').textContent)),
    'the number of lists and cards is at the top right, not beside the title');
  ok(!(await p.$('#ba-rename')) && !!(await p.$('#ba-menu #mi-rename')), 'Rename is in the Manage menu');
  const schemeBefore = await p.evaluate(() => document.body.dataset.scheme);
  await p.click('#ba-scheme');
  const offered = await p.$$eval('#ba-scheme-menu [data-scheme]', (els) => els.map((e) => e.dataset.scheme));
  const target = offered.find((s) => s !== schemeBefore);
  await p.click(`#ba-scheme-menu [data-scheme="${target}"]`);
  await p.waitForFunction((b) => document.body.dataset.scheme !== b, { timeout: 5000 }, schemeBefore).catch(() => {});
  const schemeAfter = await p.evaluate(() => document.body.dataset.scheme);
  ok(offered.length > 2 && schemeAfter === target && (await cardOf(setup.ids['No date'])) !== undefined,
    `the colour scheme dropdown offers ${offered.length} schemes and sets the one chosen (${schemeBefore} → ${schemeAfter})`);
  // A title that is a web address gets a globe that opens it.
  const urlCard = await p.evaluate(async (bid) => {
    const app = window.app, b = app.store.activeBoard;
    const d = await app.api.call('create_card', { boardId: bid, listId: b.lists[0].id, title: 'https://example.com/some/page' });
    app.store.updateBoardInPlace(d.board);
    return d.card.id;
  }, setup.boardId);
  await p.waitForSelector(`#lists .card[data-card-id="${urlCard}"] [data-card-link]:not([hidden])`, { timeout: 5000 });
  const globe = await p.evaluate((id, other) => ({
    href: document.querySelector(`#lists .card[data-card-id="${id}"] [data-card-link]`).href,
    target: document.querySelector(`#lists .card[data-card-id="${id}"] [data-card-link]`).target,
    plainHidden: document.querySelector(`#lists .card[data-card-id="${other}"] [data-card-link]`).hidden,
  }), urlCard, setup.ids['No date']);
  ok(globe.href === 'https://example.com/some/page' && globe.target === '_blank' && globe.plainHidden,
    'a web-address title gets an open-link globe; an ordinary title does not');

  console.log('Card dialog: comments and archive shortcut');
  await p.click(`#lists .card[data-card-id="${setup.ids['No date']}"] .card-title`);
  await p.waitForSelector('#card-modal #cm-comment');
  await sleep(500); // let the dialog's own opening animation start and finish
  await p.evaluate(() => { window.__dialogCard = document.querySelector('#card-modal .modal-card'); window.__pops = 0;
    document.querySelector('#card-modal').addEventListener('animationstart', (e) => { if (e.animationName === 'pop') window.__pops++; }, true); });
  await p.type('#cm-comment', 'A fresh comment');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => /A fresh comment/.test(document.getElementById('cm-comments').textContent), { timeout: 5000 });
  const posted = await p.evaluate(() => {
    const el = [...document.querySelectorAll('#cm-comments [data-comment]')].find((c) => /A fresh comment/.test(c.textContent));
    const box = document.querySelector('#card-modal .modal-card').getBoundingClientRect(), r = el.getBoundingClientRect();
    return { same: document.querySelector('#card-modal .modal-card') === window.__dialogCard, pops: window.__pops,
      visible: r.top >= box.top - 1 && r.bottom <= box.bottom + 1, cleared: document.getElementById('cm-comment').value === '' };
  });
  ok(posted.same && posted.pops === 0, 'posting a comment does not redraw the card (no flash)');
  await sleep(500);
  ok((await p.evaluate(() => { const el = [...document.querySelectorAll('#cm-comments [data-comment]')].find((c) => /A fresh comment/.test(c.textContent));
    const box = document.querySelector('#card-modal .modal-card').getBoundingClientRect(), r = el.getBoundingClientRect();
    return r.top >= box.top - 1 && r.bottom <= box.bottom + 1; })) && posted.cleared, 'the new comment is scrolled into view');
  // Ctrl+E archives the open card (after the usual confirmation).
  await p.keyboard.down('Control'); await p.keyboard.press('KeyE'); await p.keyboard.up('Control');
  await p.waitForSelector('#confirm-modal:not(.hidden) [data-confirm-ok]', { timeout: 3000 });
  await p.keyboard.press('Enter');
  await sleep(700);
  const arch1 = await cardOf(setup.ids['No date']);
  ok(arch1.archived === true && !(await p.evaluate(() => window.app.modal.cardId)), 'Ctrl+E archives the open card');
  // Alt+Shift+E does the same.
  await p.click(`#lists .card[data-card-id="${setup.ids['Overdue']}"] .card-title`);
  await p.waitForSelector('#card-modal #cm-comment');
  await p.keyboard.down('Alt'); await p.keyboard.down('Shift'); await p.keyboard.press('KeyE');
  await p.keyboard.up('Shift'); await p.keyboard.up('Alt');
  await p.waitForSelector('#confirm-modal:not(.hidden) [data-confirm-ok]', { timeout: 3000 });
  await p.keyboard.press('Enter');
  await sleep(700);
  ok((await cardOf(setup.ids['Overdue'])).archived === true, 'Alt+Shift+E archives the open card');

  console.log('Viewers: PDF, DOCX, HEIC');
  const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n)).toString('base64');
  const vcard = await p.evaluate(async (bid, files) => {
    const app = window.app, b = app.store.activeBoard;
    const c = await app.api.call('create_card', { boardId: bid, listId: b.lists[0].id, title: 'Documents' });
    app.store.updateBoardInPlace(c.board);
    const toFile = ([name, type, b64]) => new File([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], name, { type });
    await app.uploadAttachments(bid, c.card.id, files.map(toFile));
    return c.card.id;
  }, setup.boardId, [['sample.pdf', 'application/pdf', fx('sample.pdf')],
    ['sample.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', fx('sample.docx')],
    ['photo.heic', 'image/heic', fx('sample.heic')]]);
  await p.evaluate((id) => window.app.modal.open(window.app.store.activeBoard, id), vcard);
  await p.waitForSelector('#card-modal [data-att-open]');
  const openAtt = async (name) => {
    await p.evaluate((n) => [...document.querySelectorAll('#card-modal button.flex-1[data-att-open]')].find((b) => b.textContent.includes(n)).click(), name);
    await p.waitForSelector('#viewer-modal:not(.hidden)');
  };
  await openAtt('sample.pdf');
  await p.waitForFunction(() => {
    const c = document.querySelector('#viewer-stage .viewer-pdf canvas');
    if (!c || !c.width) return false;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4 * 97) if (d[i] < 200) return true; // some dark (text) pixels
    return false;
  }, { timeout: 20000 });
  ok(await p.evaluate(() => document.querySelectorAll('#viewer-stage .viewer-pdf-page').length === 2), 'a PDF renders in the viewer, one slot per page');
  ok(await p.evaluate(() => {
    const st = document.getElementById('viewer-stage'), pg = st.querySelector('.viewer-pdf-page');
    return st.scrollTop === 0 && pg.getBoundingClientRect().top >= st.getBoundingClientRect().top;
  }), 'the PDF opens at the top of page 1');
  // Opened by name: files uploaded in the same millisecond have no fixed order.
  await p.keyboard.press('Escape');
  await openAtt('sample.docx');
  await p.waitForSelector('#viewer-stage .viewer-doc', { timeout: 15000 });
  const doc = await p.evaluate(() => {
    const d = document.querySelector('#viewer-stage .viewer-doc');
    return { h1: d.querySelector('h1')?.textContent, bold: d.querySelector('strong')?.textContent, cell: d.querySelector('td')?.textContent,
      script: !!d.querySelector('script'), scriptText: /<script>alert\(1\)<\/script> stays text/.test(d.textContent) };
  });
  ok(doc.h1 === 'Royal Tasks DOCX sample' && doc.bold === 'bold text' && doc.cell === 'Cell A1', `a DOCX renders as a document (${JSON.stringify(doc)})`);
  ok(!doc.script && doc.scriptText, 'document markup is rebuilt from an allowlist: script text stays text');
  await p.keyboard.press('Escape');
  await openAtt('photo.heic');
  await p.waitForFunction(() => {
    const m = document.querySelector('#viewer-stage canvas.viewer-media, #viewer-stage img.viewer-media');
    return m && ((m.width === 96 && m.height === 64) || m.naturalWidth === 96);
  }, { timeout: 20000 });
  ok(true, 'a HEIC photo is decoded and shown (96×64)');
  await p.keyboard.press('Escape');
  await p.evaluate(() => window.app.modal.close());
  console.log('Title image');
  const pic = await p.evaluate(async (bid, b64) => {
    const app = window.app, b = app.store.activeBoard;
    const c = await app.api.call('create_card', { boardId: bid, listId: b.lists[0].id, title: 'Pictured' });
    app.store.updateBoardInPlace(c.board);
    await app.uploadAttachments(bid, c.card.id, [new File([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], 'pic.png', { type: 'image/png' })]);
    const u = await app.api.call('create_card', { boardId: bid, listId: b.lists[0].id, title: 'http://127.0.0.1/page' });
    app.store.updateBoardInPlace(u.board);
    return { card: c.card.id, url: u.card.id };
  }, setup.boardId, 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
  await p.evaluate((id) => window.app.modal.open(window.app.store.activeBoard, id), pic.card);
  await p.waitForSelector('#card-modal #cm-cover-set');
  const menuItems = await p.evaluate(() => ({ set: !document.getElementById('cm-cover-set').hidden,
    fetch: !document.getElementById('cm-cover-fetch').hidden, remove: !document.getElementById('cm-cover-remove').hidden }));
  ok(menuItems.set && !menuItems.fetch && !menuItems.remove, 'the menu offers "Set title image…" (no fetch for a plain title, nothing to remove yet)');
  await p.click('#cm-menu-btn');
  await p.click('#cm-cover-set');
  await p.waitForSelector('#cover-modal:not(.hidden) .cover-choice');
  await p.click('#cover-modal .cover-choice');
  await p.waitForFunction(() => { const i = document.querySelector('#cm-cover:not([hidden]) img'); return i && i.complete && i.naturalWidth > 0; }, { timeout: 8000 });
  await p.waitForFunction((id) => { const i = document.querySelector(`#lists .card[data-card-id="${id}"] [data-card-cover]:not([hidden]) img`); return i && i.complete && i.naturalWidth > 0; }, { timeout: 8000 }, pic.card);
  ok(await p.evaluate((id) => !!window.app.store.activeBoard.cards.find((c) => c.id === id).cover, pic.card),
    'choosing a picture makes it the title image, shown on the card and in the dialog');
  ok(await p.evaluate(() => document.getElementById('cover-modal').classList.contains('hidden') && !document.getElementById('cm-cover-remove').hidden),
    'the picker closes and "Remove title image" appears');
  await p.click('#cm-menu-btn');
  await p.click('#cm-cover-remove');
  await p.waitForFunction((id) => document.getElementById('cm-cover').hidden
    && document.querySelector(`#lists .card[data-card-id="${id}"] [data-card-cover]`).hidden, { timeout: 5000 }, pic.card);
  ok(true, '"Remove title image" takes it off the card and the dialog');
  await p.evaluate(() => window.app.modal.close());
  await p.evaluate((id) => window.app.modal.open(window.app.store.activeBoard, id), pic.url);
  await p.waitForSelector('#card-modal #cm-cover-fetch');
  ok(await p.evaluate(() => !document.getElementById('cm-cover-fetch').hidden), 'a web-address title offers "Fetch card image from URL"');
  await p.click('#cm-menu-btn');
  await p.click('#cm-cover-fetch');
  await p.waitForFunction(() => /public internet/.test(document.body.textContent), { timeout: 8000 }).catch(() => {});
  ok(await p.evaluate(() => /public internet/.test(document.body.textContent)), 'fetching from a private address is refused, and says so');
  await p.evaluate(() => window.app.modal.close());

  console.log('Large import into an existing board');
  const big = await p.evaluate(async (bid) => {
    const lists = [{ id: 'L1', name: 'To do', pos: 1 }, { id: 'L2', name: 'Big import', pos: 2 }];
    const cards = [], checklists = [];
    for (let i = 0; i < 500; i++) {
      cards.push({ id: 'C' + i, idList: i % 2 ? 'L1' : 'L2', name: 'Imported ' + i, desc: 'Card number ' + i, pos: i, due: i % 7 ? null : '2027-03-04T09:00:00.000Z' });
      if (i % 10 === 0) checklists.push({ id: 'K' + i, idCard: 'C' + i, name: 'List ' + i, pos: 1, checkItems: [{ name: 'x', state: 'complete', pos: 1 }, { name: 'y', state: 'incomplete', pos: 2 }] });
    }
    let calls = 0;
    const orig = window.app.api.call.bind(window.app.api);
    window.app.api.call = (...a) => { calls++; return orig(...a); };
    const t0 = performance.now();
    const res = await window.app.importIntoBoard(window.app.store.boards.find((b) => b.id === bid), { lists, cards, checklists, actions: [] });
    const ms = performance.now() - t0;
    window.app.api.call = orig;
    const b = window.app.store.boards.find((x) => x.id === bid);
    return { ms, calls, imported: res.cards, onBoard: b.cards.filter((c) => /^Imported /.test(c.title)).length,
      reusedList: b.lists.filter((l) => l.title === 'To do').length, withItems: b.cards.filter((c) => /^Imported /.test(c.title) && c.checklists.length).length };
  }, setup.boardId);
  ok(big.imported === 500 && big.onBoard === 500 && big.withItems === 50, `500 cards imported (${big.onBoard}, ${big.withItems} with checklists)`);
  ok(big.calls <= 2 && big.ms < 20000, `a 500-card import is one request and finishes (${big.calls} request(s), ${Math.round(big.ms)} ms)`);
  ok(big.reusedList === 1, 'an existing list with the same name is reused, not duplicated');

  ok(await p.evaluate(() => typeof window.rkViewers.register === 'function' && window.rkViewers.renderers.map((r) => r.id).join()
    === 'image,heic,video,audio,pdf,docx,text'), 'renderers come from one registry (image, heic, video, audio, pdf, docx, text)');

  console.log('Drag placeholder');
  const dragProbe = () => p.evaluate(async (id) => {
    const src = document.querySelector(`#lists .card[data-card-id="${id}"]`);
    const h = src.getBoundingClientRect().height;
    const dt = new DataTransfer();
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 5, clientY: 5 }));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const m = document.querySelector('.card-drop-marker');
    const mh = m ? m.getBoundingClientRect().height : 0;
    const anim = m ? getComputedStyle(m).animationName : '';
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    return { h, mh, anim };
  }, setup.ids['In 2 days']); // 'No date' was archived above
  const marker = await dragProbe();
  ok(Math.abs(marker.mh - marker.h) <= 1, `placeholder is the card's height at once (${marker.mh} of ${marker.h}px)`);
  ok(marker.anim === 'none', 'placeholder does not bounce');

  // Across lists: the cards make room by sliding; let go, the card glides in.
  const glide = await p.evaluate(async (id) => {
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const src = document.querySelector(`#lists .card[data-card-id="${id}"]`);
    const lists = [...document.querySelectorAll('#lists .list')];
    const target = lists.find((l) => !l.contains(src) && l.querySelectorAll('[data-list-body] .card').length >= 1);
    if (!target) return { skipped: true };
    const body = target.querySelector('[data-list-body]');
    const first = body.querySelector('.card');
    const r = src.getBoundingClientRect(), f = first.getBoundingClientRect();
    const dt = new DataTransfer();
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.x + 10, clientY: r.y + 10 }));
    await frame(); await frame();
    // Over the top half of the target list's first card: the marker goes above it.
    const x = f.x + f.width / 2, y = f.y + 4;
    body.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    const sliding = [...body.querySelectorAll('.card')].some((c) => c.getAnimations().length > 0);
    body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    await frame();
    const layer = document.querySelector('.drag-layer');
    const during = { layer: !!layer, landing: !!layer?.classList.contains('landing'), hidden: src.style.visibility === 'hidden', inTarget: body.contains(src) };
    await new Promise((res) => setTimeout(res, 600));
    return { sliding, during, after: { layer: !!document.querySelector('.drag-layer'), visible: src.style.visibility === '' } };
  }, setup.ids['In 2 days']);
  if (!glide.skipped) {
    ok(glide.sliding, 'dragged over another list, its cards slide to make room');
    ok(glide.during.layer && glide.during.landing && glide.during.hidden && glide.during.inTarget,
      'let go, the card in the hand glides into its place (the card waits there unseen)', JSON.stringify(glide.during));
    ok(!glide.after.layer && glide.after.visible, 'and once there, the follower goes and the card shows', JSON.stringify(glide.after));
  }

  console.log('Several clients at once');
  // A second browser, signed in on its own, works on the same board.
  const ctxB = await browser.createBrowserContext();
  const q2 = await newPage(ctxB);
  await q2.goto(BASE, { waitUntil: 'domcontentloaded' });
  await q2.waitForSelector('#login-screen:not(.hidden)');
  await q2.type('#login-user', ADMIN_USER);
  await q2.type('#login-pass', ADMIN_PASS);
  await q2.click('#login-form button[type=submit]');
  await q2.waitForSelector('#app:not(.hidden)');
  await q2.waitForFunction((bid) => window.app.store.boards?.some?.((b) => b.id === bid), { timeout: 10000 }, setup.boardId);

  const openId = setup.ids['In 2 days'];
  await p.click(`#lists .card[data-card-id="${openId}"] .card-title`);
  await p.waitForSelector('#card-modal #cm-comment');
  const shell = await p.evaluate(() => ({
    appTouch: getComputedStyle(document.getElementById('app')).pointerEvents,
    htmlTouch: getComputedStyle(document.documentElement).touchAction,
    meta: document.querySelector('meta[name=viewport]').content,
    post: !!document.getElementById('cm-send-comment'),
    titleTag: document.getElementById('cm-title').tagName,
    input: document.getElementById('cm-comment').getBoundingClientRect().height,
  }));
  ok(shell.appTouch === 'none', 'with a dialog open, the board under it takes no pointer or touch', shell.appTouch);
  ok(shell.htmlTouch === 'manipulation', 'a double tap never zooms', shell.htmlTouch);
  ok(/interactive-widget=resizes-content/.test(shell.meta), 'the keyboard resizes the layout (Android)', shell.meta);
  ok(!shell.post, 'there is no Post button (Enter or the ✓ in the box posts)');
  ok(shell.titleTag === 'TEXTAREA', 'the title is a box that can wrap onto several lines');

  // Someone else comments: it shows in the open card on the next poll.
  await q2.evaluate((bid, cid) => window.app.api.call('add_comment', { boardId: bid, cardId: cid, text: 'Written elsewhere' }), setup.boardId, openId);
  await p.evaluate(() => window.app.store.pollNow());
  const live = await p.waitForFunction(() => /Written elsewhere/.test(document.getElementById('cm-comments')?.textContent || ''), { timeout: 8000 })
    .then(() => true, () => false);
  ok(live, "another client's comment appears in the open card without reopening it");

  // A conflict hands back the live board: the open card follows it in
  // place, and a comment being written stays in its box.
  await q2.evaluate((bid, cid) => window.app.api.call('add_comment', { boardId: bid, cardId: cid, text: 'During a conflict' }), setup.boardId, openId);
  await p.type('#cm-comment', 'Half a thought');
  const kept = await p.evaluate(async (bid) => {
    const dialog = document.querySelector('#card-modal .modal-card');
    const live = (await window.app.api.call('list_boards')).boards.find((b) => b.id === bid);
    window.app.api.onConflict(live);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { draft: document.getElementById('cm-comment')?.value, same: document.querySelector('#card-modal .modal-card') === dialog,
      shown: /During a conflict/.test(document.getElementById('cm-comments')?.textContent || '') };
  }, setup.boardId);
  ok(kept.draft === 'Half a thought' && kept.same, 'a conflict does not redraw the card: the comment being written stays', JSON.stringify(kept));
  ok(kept.shown, "and the live board's new comment shows");
  await p.evaluate(() => { document.getElementById('cm-comment').value = ''; });

  // A new checklist shows at once, with the cursor in its first item's
  // field; an item typed before the server has answered lands in it.
  const before = await p.evaluate(() => document.querySelectorAll('#cm-checklists .cm-checklist').length);
  await p.click('#cm-add-list');
  const atOnce = await p.evaluate((n) => {
    const k = [...document.querySelectorAll('#cm-checklists .cm-checklist')];
    const last = k[k.length - 1];
    return { count: k.length === n + 1, pending: !!last?.classList.contains('pending'),
      focus: document.activeElement?.matches?.('[data-new-item]') && last.contains(document.activeElement) };
  }, before);
  ok(atOnce.count && atOnce.pending && atOnce.focus, 'adding a checklist shows it at once, the cursor in its item field', JSON.stringify(atOnce));
  await p.keyboard.type('Typed before saved');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => !document.querySelector('#cm-checklists .cm-checklist.pending') && !window.app.modal.itemOps.length, { timeout: 10000 }).catch(() => {});
  const savedList = await p.evaluate(async (bid, cid) => {
    const c = (await window.app.api.call('list_boards')).boards.find((b) => b.id === bid).cards.find((x) => x.id === cid);
    const k = c.checklists[c.checklists.length - 1];
    return { real: !String(k.id).startsWith('tmp'), items: k.items.map((t) => t.text), focus: document.activeElement?.matches?.('[data-new-item]') };
  }, setup.boardId, openId);
  ok(savedList.real && savedList.items.join() === 'Typed before saved' && savedList.focus,
    'then it is saved, the item typed meanwhile in it, and the cursor stays for the next item', JSON.stringify(savedList));
  await p.keyboard.press('Escape');
  await sleep(300);

  // Both add a card at the same moment, each from the version it last saw.
  const listId = await p.evaluate((bid) => window.app.store.boards.find((b) => b.id === bid).lists[0].id, setup.boardId);
  const add = (pg, title) => pg.evaluate((bid, lid, t) => window.app.api.call('create_card', { boardId: bid, listId: lid, title: t })
    .then(() => 'ok', (e) => e.message), setup.boardId, listId, title);
  const both = await Promise.all([add(p, 'From the first'), add(q2, 'From the second'), add(p, 'First again'), add(q2, 'Second again')]);
  ok(both.every((r) => r === 'ok'), 'cards added at once on two clients are all saved', both.join(' | '));
  const titles = await p.evaluate(async (bid) => (await window.app.api.call('list_boards')).boards.find((b) => b.id === bid).cards.map((c) => c.title), setup.boardId);
  ok(['From the first', 'From the second', 'First again', 'Second again'].every((t) => titles.includes(t)), 'and all four are on the board');

  // Someone else's change just before one of ours still arrives on the poll
  // (the reply to our write must not move the "seen up to" mark past it).
  const otherId = setup.ids['In 2 days'];
  await p.evaluate(() => window.app.store.pollNow());
  await sleep(300);
  await q2.evaluate((bid, cid) => window.app.api.call('update_card', { boardId: bid, cardId: cid, title: 'Renamed elsewhere' }), setup.boardId, otherId);
  await p.evaluate((bid, lid) => window.app.api.call('create_card', { boardId: bid, listId: lid, title: 'Mine after theirs' })
    .then((d) => { window.app.store.updateBoardInPlace(d.board, true); window.app.store.noteWrite(d.version); }), setup.boardId, listId);
  await p.evaluate(() => window.app.store.pollNow());
  await sleep(300);
  ok(await p.evaluate((bid, cid) => window.app.store.boards.find((b) => b.id === bid).cards.find((c) => c.id === cid)?.title === 'Renamed elsewhere',
    setup.boardId, otherId), "a change made elsewhere just before one of ours still shows after the next poll");

  // Deleting items: each row slides out, a quick run goes in one request,
  // and all are gone on the server.
  const delItems = await p.evaluate(async (bid, cid) => {
    let d = await window.app.api.call('add_checklist', { boardId: bid, cardId: cid, title: 'Many' });
    const kid = d.board.cards.find((c) => c.id === cid).checklists.at(-1).id;
    for (let i = 1; i <= 7; i++) d = await window.app.api.call('add_item', { boardId: bid, cardId: cid, checklistId: kid, text: `del ${i}` });
    window.app.store.updateBoardInPlace(d.board);
    return { kid, ids: d.board.cards.find((c) => c.id === cid).checklists.find((k) => k.id === kid).items.map((t) => t.id) };
  }, setup.boardId, otherId);
  await p.click(`#lists .card[data-card-id="${otherId}"] .card-title`);
  await p.waitForSelector('#card-modal #cm-comment');
  const reqs = [];
  const onReq = (r) => { const m = /action=(delete_items?)\b/.exec(r.url()); if (m) reqs.push(m[1]); };
  p.on('request', onReq);
  const slid = await p.evaluate((ids) => {
    const del = (id) => document.querySelector(`#cm-checklists [data-del-item="${id}"]`)?.click();
    del(ids[0]);
    const leaving = !!document.querySelector(`#cm-checklists .check-item.item-leaving[data-item-row="${ids[0]}"]`);
    ids.slice(1, 6).forEach(del);
    return leaving;
  }, delItems.ids);
  ok(slid, 'a deleted item slides out (non-modal) before it goes');
  await p.waitForFunction((ids) => ids.slice(0, 6).every((id) => !document.querySelector(`#cm-checklists [data-item-row="${id}"]`)), { timeout: 5000 }, delItems.ids).catch(() => {});
  await p.waitForFunction(() => !window.app.modal.itemOps.length, { timeout: 10000 }).catch(() => {});
  p.off('request', onReq);
  const left = await p.evaluate(async (bid, cid, kid) => (await window.app.api.call('list_boards')).boards.find((b) => b.id === bid)
    .cards.find((c) => c.id === cid).checklists.find((k) => k.id === kid).items.map((t) => t.text), setup.boardId, otherId, delItems.kid);
  ok(left.length === 1 && left[0] === 'del 7', 'six quick deletes: all six gone on the server', left.join());
  ok(reqs.length < 6 && reqs.includes('delete_items'), `a run of deletes goes in fewer requests (${reqs.join(', ')})`);
  // What is still waiting when the page goes is sent as a keepalive request.
  await p.evaluate((bid, cid, id) => window.app.api.beacon('delete_items', { boardId: bid, cardId: cid, itemIds: [id] }), setup.boardId, otherId, delItems.ids[6]);
  await sleep(800);
  ok(await p.evaluate(async (bid, cid, kid) => (await window.app.api.call('list_boards')).boards.find((b) => b.id === bid)
    .cards.find((c) => c.id === cid).checklists.find((k) => k.id === kid).items.length === 0, setup.boardId, otherId, delItems.kid),
  'a delete sent as the page goes (keepalive) reaches the server');

  // A long title wraps in the dialog.
  const heights = await p.evaluate(() => {
    const t = document.getElementById('cm-title');
    const one = t.getBoundingClientRect().height;
    t.value = 'A very long title that will certainly not fit on one line of the card dialog, however wide the window is';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    const many = t.getBoundingClientRect().height;
    t.value = 'Line one\nline two';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    const joined = t.value;
    return { one, many, joined };
  });
  ok(heights.many > heights.one * 1.6, `a long title shows on several lines (${Math.round(heights.one)} → ${Math.round(heights.many)}px)`);
  ok(heights.joined === 'Line one line two', 'a line break in the title becomes a space', heights.joined);
  await p.evaluate(() => { const t = document.getElementById('cm-title'); t.value = window.app.modal.card.title; t.dispatchEvent(new Event('input', { bubbles: true })); });

  // Move the open card to another board, from its ⋯ menu.
  const other = await p.evaluate(async () => {
    let d = await window.app.api.call('create_board', { title: 'Move target' });
    window.app.store.updateBoardInPlace(d.board, true);
    const bid = d.board.id;
    d = await window.app.api.call('create_list', { boardId: bid, title: 'Inbox' });
    window.app.store.updateBoardInPlace(d.board, true);
    return { bid, lid: d.board.lists.at(-1).id };
  });
  await p.evaluate((cid) => window.app.api.call('add_comment', { boardId: window.app.modal.board.id, cardId: cid, text: 'Comes along' }), otherId);
  await p.click('#cm-menu-btn');
  await p.click('#cm-move-board');
  await p.waitForSelector('#confirm-modal:not(.hidden) #mv-board');
  await p.select('#mv-board', other.bid);
  await p.select('#mv-list', other.lid);
  await p.evaluate((cid) => {
    window.__moveSeen = { toast: false, faint: false };
    const look = () => {
      if ([...document.querySelectorAll('#toasts .toast-progress')].some((t) => /Moving the card/.test(t.textContent))) window.__moveSeen.toast = true;
      if (document.querySelector(`#lists .card.card-moving[data-card-id="${cid}"]`)) window.__moveSeen.faint = true;
    };
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  }, otherId);
  await p.click('#mv-ok');
  await p.waitForFunction(() => !window.app.modal.cardId, { timeout: 8000 }).catch(() => {});
  const movedState = await p.evaluate(async (from, to, cid) => {
    const all = (await window.app.api.call('list_boards')).boards;
    const src = all.find((b) => b.id === from), dst = all.find((b) => b.id === to);
    const c = dst.cards.find((x) => x.title === 'Renamed elsewhere');
    return { gone: !src.cards.some((x) => x.id === cid), there: !!c, list: c?.listId, comments: (c?.comments || []).map((m) => m.text),
      checklists: (c?.checklists || []).length };
  }, setup.boardId, other.bid, otherId);
  ok(movedState.gone && movedState.there && movedState.list === other.lid, 'the card moves to the chosen board and list', JSON.stringify(movedState));
  ok(movedState.comments.includes('Comes along') && movedState.checklists >= 1, 'with its comments and checklists');
  const seen = await p.evaluate(() => window.__moveSeen);
  ok(seen.toast && seen.faint, 'while it moves, a progress toast shows and the card is faint with a spinner', JSON.stringify(seen));
  await p.evaluate((bid) => window.app.api.call('delete_board', { boardId: bid }), other.bid).catch(() => {});

  // Signed out on the server while the page is open: the page says so and
  // starts over at the sign-in form, rather than going quietly stale.
  await q2.evaluate(() => fetch('api/index.php?action=logout', { method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.app.api.csrfToken }, body: '{}' }));
  await q2.evaluate(() => window.app.store.pollNow());
  const relogin = await q2.waitForFunction(() => !document.getElementById('login-screen')?.classList.contains('hidden')
    && /signed out/i.test(document.getElementById('login-error')?.textContent || ''), { timeout: 10000 }).then(() => true, () => false);
  ok(relogin, 'signed out on the server: the sign-in form says so');
  await q2.close();

  // The server not answering at start-up is not being signed out.
  const q3 = await newPage(ctxB);
  await q3.setRequestInterception(true);
  let refused = 0;
  q3.on('request', (r) => {
    if (/action=me\b/.test(r.url()) && refused < 2) { refused++; r.abort(); } else r.continue();
  });
  await q3.goto(BASE, { waitUntil: 'domcontentloaded' });
  const trouble = await q3.waitForFunction(() => !document.getElementById('loading-trouble')?.hidden, { timeout: 8000 }).then(() => true, () => false);
  ok(trouble && await q3.evaluate(() => document.getElementById('login-screen').classList.contains('hidden')),
    'no answer at start-up: the loading screen says so, not the sign-in form');
  await q3.click('#loading-retry').catch(() => {});
  await q3.click('#loading-retry').catch(() => {});
  ok(await q3.waitForFunction(() => !document.getElementById('login-screen').classList.contains('hidden')
    || !document.getElementById('app').classList.contains('hidden'), { timeout: 15000 }).then(() => true, () => false),
  'once the server answers, start-up goes on');
  await q3.close();
  await ctxB.close();

  console.log('Card dialog: header and the row of buttons');
  // A bare card: its list's name on the first line, and a button each for
  // what it does not use yet.
  const bare = await p.evaluate(async (bid) => {
    const app = window.app, b = app.store.boards.find((x) => x.id === bid);
    const d = await app.api.call('create_card', { boardId: bid, listId: b.lists[0].id, title: 'Bare card' });
    app.store.updateBoardInPlace(d.board);
    return { cid: d.card.id, list: `${b.title}: ${b.lists[0].title}` };
  }, setup.boardId);
  await p.keyboard.press('Escape').catch(() => {});
  await sleep(300);
  await p.click(`#lists .card[data-card-id="${bare.cid}"] .card-title`);
  await p.waitForSelector('#card-modal #cm-comment');
  const rowOf = () => p.evaluate(() => [...document.querySelectorAll('#cm-actions > *')].filter((e) => !e.hidden)
    .map((e) => (e.matches('.menu') ? e.querySelector('button') : e).textContent.replace(/[^A-Za-z]/g, '')));
  const head = await p.evaluate(() => ({
    list: document.getElementById('cm-listname').textContent,
    order: ['#cm-listname', '#cm-title', '#cm-actions'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().top)),
    hidden: ['#cm-labels', '#cm-people', '#cm-due-row', '#cm-checklist-head'].map((s) => document.querySelector(s).hidden),
  }));
  ok(head.list === bare.list, `the first line names the card's board and list (${head.list})`);
  const headLook = await p.evaluate(() => ({
    bold: Number(getComputedStyle(document.querySelector('#cm-listname .cm-boardname')).fontWeight),
    gap: Math.round(document.getElementById('cm-title').getBoundingClientRect().top - document.querySelector('.cm-head').getBoundingClientRect().bottom),
  }));
  ok(headLook.bold >= 700, `the board's name is bold (${headLook.bold})`);
  ok(headLook.gap >= 3, `the title box keeps clear of the line above it (${headLook.gap}px), so its focus ring shows whole`);
  ok(head.order[0] < head.order[1] && head.order[1] < head.order[2], 'list name, then tick and title, then the buttons');
  ok(JSON.stringify(await rowOf()) === JSON.stringify(['Labels', 'People', 'Date', 'Checklist', 'Attach']) && head.hidden.every(Boolean),
    'a bare card: Labels, People, Date, Checklist and Attach as buttons, none of their lines shown', JSON.stringify(await rowOf()));
  // Date: its line opens, its button goes.
  await p.click('#cm-due-btn');
  ok(await p.evaluate(() => !document.getElementById('cm-due-row').hidden && document.getElementById('cm-due-btn').hidden),
    'Date opens the date line in place of its button');
  // A label: once chosen (and the menu closed) Labels moves to the labels line.
  await p.evaluate(async (bid) => {
    const d = await window.app.api.call('save_labels', { boardId: bid, labels: [{ name: 'Urgent', color: '#d1242f' }] });
    window.app.store.updateBoardInPlace(d.board);
  }, setup.boardId);
  await sleep(200);
  await p.click('#cm-labels-btn');
  await p.click('#cm-labels-menu [data-label-id]');
  await p.keyboard.press('Escape');
  await sleep(400);
  const lab = await p.evaluate(() => ({
    line: !document.getElementById('cm-labels').hidden,
    btnThere: !!document.querySelector('#cm-labels #cm-labels-btn'),
    chips: document.querySelectorAll('#cm-label-chips .cm-label').length,
  }));
  ok(lab.line && lab.btnThere && lab.chips === 1, 'a label chosen: the labels get their own line, with the Labels button', JSON.stringify(lab));
  // Checklist: the button makes one, and moves to the checklists' header.
  await p.click('#cm-add-list');
  await p.waitForFunction(() => document.querySelectorAll('#cm-checklists .cm-checklist').length === 1, { timeout: 5000 }).catch(() => {});
  ok(await p.evaluate(() => !document.getElementById('cm-checklist-head').hidden && !!document.querySelector('#cm-add-list-slot #cm-add-list')
    && /\+ Checklist/.test(document.getElementById('cm-add-list').textContent)),
  'a checklist added: the checklists get their header, with "+ Checklist" on it');
  ok(JSON.stringify(await rowOf()) === JSON.stringify(['People', 'Attach']), `what is left in the row: ${JSON.stringify(await rowOf())}`);
  // A file: Attach moves to the Attachments section, which sits below the comments.
  await p.evaluate(async (bid, cid) => {
    await window.app.uploadAttachments(bid, cid, [new File(['notes'], 'notes.txt', { type: 'text/plain' })]);
    window.app.modal.refreshAttachments();
  }, setup.boardId, bare.cid);
  await sleep(300);
  const att = await p.evaluate(() => ({
    head: !document.getElementById('cm-attach-head').hidden,
    btn: !!document.querySelector('#cm-upload-slot #cm-upload') && /Attach files/.test(document.getElementById('cm-upload').textContent),
    below: document.getElementById('cm-attach-head').getBoundingClientRect().top > document.getElementById('cm-comment').getBoundingClientRect().bottom,
  }));
  ok(att.head && att.btn && att.below, 'a file attached: the Attachments section shows below the comments, with "Attach files"', JSON.stringify(att));
  ok(JSON.stringify(await rowOf()) === JSON.stringify(['People']), `and the row holds only what is unused: ${JSON.stringify(await rowOf())}`);

  // A comment being deleted is faint with a spinner until it is gone.
  await p.evaluate((bid, cid) => window.app.api.call('add_comment', { boardId: bid, cardId: cid, text: 'Short lived' })
    .then((d) => { window.app.store.updateBoardInPlace(d.board, true); window.app.modal.refreshComments(); }), setup.boardId, bare.cid);
  await p.waitForSelector('#cm-comments [data-del-comment]');
  await p.evaluate(() => {
    window.__delSeen = false;
    new MutationObserver(() => { if (document.querySelector('#cm-comments .comment-deleting')) window.__delSeen = true; })
      .observe(document.getElementById('card-modal'), { subtree: true, attributes: true, attributeFilter: ['class'] });
  });
  await p.click('#cm-comments [data-del-comment]');
  await p.waitForSelector('#confirm-modal:not(.hidden) [data-confirm-ok]', { timeout: 3000 });
  await p.click('#confirm-modal [data-confirm-ok]');
  await p.waitForFunction(() => !document.querySelector('#cm-comments [data-comment]'), { timeout: 5000 }).catch(() => {});
  ok(await p.evaluate(() => window.__delSeen && !document.querySelector('#cm-comments [data-comment]')),
    'deleting a comment shows it faint with a spinner, then it goes');

  // Long addresses wrap inside the dialog, on a phone too.
  await p.setViewport({ width: 390, height: 800 });
  const longUrl = 'https://www.example.com/a/very/long/path/without/any/spaces/at/all?query=parameter&utm_source=newsletter&utm_campaign=x';
  await p.evaluate(async (bid, cid, url) => {
    const app = window.app;
    const k = app.store.boards.find((b) => b.id === bid).cards.find((c) => c.id === cid).checklists[0];
    await app.api.call('update_card', { boardId: bid, cardId: cid, description: `<p>${url}</p>` });
    await app.api.call('add_item', { boardId: bid, cardId: cid, checklistId: k.id, text: `Read ${url}` });
    const d = await app.api.call('add_comment', { boardId: bid, cardId: cid, text: url });
    app.store.updateBoardInPlace(d.board, true);
    app.modal.followBoard();
    app.modal.refreshChecklists();
  }, setup.boardId, bare.cid, longUrl);
  await sleep(500);
  const fit = await p.evaluate(() => { const b = document.querySelector('#card-modal .modal-card'); return { s: b.scrollWidth, c: b.clientWidth }; });
  ok(fit.s <= fit.c, `long addresses in the description, an item and a comment stay inside the dialog (${fit.s} ≤ ${fit.c})`);
  await p.setViewport({ width: 1300, height: 900 });
  await p.keyboard.press('Escape');
  await sleep(300);

  console.log('Offline: changes wait and are sent once when back');
  const off = await p.evaluate(async (bid) => {
    const app = window.app, b = app.store.boards.find((x) => x.id === bid);
    const d = await app.api.call('create_card', { boardId: bid, listId: b.lists[0].id, title: 'Rename me offline' });
    app.store.updateBoardInPlace(d.board);
    return { cid: d.card.id, listId: b.lists[0].id };
  }, setup.boardId);
  await sleep(300);
  // The title changed in the card shows on the board at once (also online).
  await p.click(`#lists .card[data-card-id="${off.cid}"] .card-title`);
  await p.waitForSelector('#card-modal #cm-title');
  await p.setOfflineMode(true);
  const renamed = await p.evaluate((cid) => {
    const t = document.getElementById('cm-title');
    t.value = 'Renamed offline';
    t.dispatchEvent(new Event('change', { bubbles: true }));
    return document.querySelector(`#lists .card[data-card-id="${cid}"] .card-title`)?.textContent;
  }, off.cid);
  ok(renamed === 'Renamed offline', `a changed title shows on the board at once (${renamed})`);
  await p.keyboard.press('Escape');
  await sleep(200);
  // A card added offline shows at once and waits.
  await p.evaluate((lid) => {
    const inp = document.getElementById(`new-card-${lid}`);
    inp.value = 'Added offline';
    window.app.addCard(window.app.store.activeBoardId, lid);
  }, off.listId);
  await p.waitForFunction(() => /waiting/.test(document.getElementById('conn-text')?.textContent || ''), { timeout: 15000 }).catch(() => {});
  const waitState = await p.evaluate(() => ({
    bar: document.getElementById('conn-text')?.textContent || '',
    barH: Math.round(document.getElementById('conn-banner').getBoundingClientRect().height),
    shown: [...document.querySelectorAll('#lists .card')].some((c) => /Added offline/.test(c.textContent)),
    title: [...document.querySelectorAll('#lists .card')].some((c) => /Renamed offline/.test(c.textContent)),
    unsent: window.app.api.unsent,
  }));
  ok(waitState.shown && waitState.title && waitState.unsent >= 2, 'offline: the new card and the new title stay on screen, the writes wait', JSON.stringify(waitState));
  ok(/2 changes waiting/.test(waitState.bar) && waitState.barH <= 30, `the red bar says how many wait, on one thin line (${waitState.bar}, ${waitState.barH}px)`);
  await p.setOfflineMode(false);
  await p.evaluate(() => window.app.store.pollNow());
  await p.waitForFunction(() => window.app.api.unsent === 0, { timeout: 40000 }).catch(() => {});
  const sent = await p.evaluate(async (bid, cid) => {
    const b = (await window.app.api.call('list_boards')).boards.find((x) => x.id === bid);
    return { unsent: window.app.api.unsent, title: b.cards.find((c) => c.id === cid)?.title,
      added: b.cards.filter((c) => c.title === 'Added offline').length,
      faint: !!document.querySelector('#lists .card.card-saving') };
  }, setup.boardId, off.cid);
  ok(sent.unsent === 0 && sent.title === 'Renamed offline' && sent.added === 1 && !sent.faint,
    'back online: both are sent, each once, and the new card is a real card', JSON.stringify(sent));

  // Dialogs are sized to the part of the screen one can see (iOS keyboard).
  const vv = await p.evaluate(() => {
    const m = document.getElementById('card-modal');
    m.classList.remove('hidden');
    const r = { vh: getComputedStyle(document.documentElement).getPropertyValue('--vv-height').trim(), h: Math.round(m.getBoundingClientRect().height), inner: window.innerHeight };
    m.classList.add('hidden');
    return r;
  });
  ok(vv.vh === `${vv.inner}px` && vv.h === vv.inner, 'dialogs take the height of the visible part of the screen', JSON.stringify(vv));

  console.log('News arriving mid-drag');
  // A board update (a poll) while a card is in the hand: the board is not
  // drawn again (that flashed it, and put the dragged card back in its list
  // under the copy in the hand); it comes in once the card is down.
  const midDrag = await p.evaluate(async (bid) => {
    const app = window.app, store = app.store, frame = () => new Promise((r) => requestAnimationFrame(r));
    const src = document.querySelector('#lists .card[data-card-id]:not([data-card-id^="tmp_"])');
    const id = src.dataset.cardId;
    const listsEl = document.getElementById('lists');
    const firstList = listsEl.querySelector('.list');
    const r = src.getBoundingClientRect();
    const dt = new DataTransfer();
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.x + 5, clientY: r.y + 5 }));
    await frame(); await frame();
    // Someone else renames another card meanwhile; the poll brings it.
    const other = store.boards.find((b) => b.id === bid).cards.find((c) => c.id !== id && !c.archived && !String(c.id).startsWith('tmp_'));
    const copy = JSON.parse(JSON.stringify(store.boards.find((b) => b.id === bid)));
    copy.version += 1;
    copy.cards.find((c) => c.id === other.id).title = 'Renamed while dragging';
    store.setBoards(store.boards.map((b) => (b.id === bid ? copy : b)), store.version);
    await frame();
    const during = {
      sameLists: listsEl.querySelector('.list') === firstList,
      shownOnce: document.querySelectorAll(`#lists .card[data-card-id="${id}"]:not(.drag-source)`).length === 0,
      notYet: ![...document.querySelectorAll('#lists .card')].some((c) => /Renamed while dragging/.test(c.textContent)),
    };
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    await frame();
    const after = [...document.querySelectorAll('#lists .card')].some((c) => /Renamed while dragging/.test(c.textContent));
    return { during, after };
  }, setup.boardId);
  ok(midDrag.during.sameLists && midDrag.during.shownOnce && midDrag.during.notYet,
    'mid-drag the board is not drawn again: no flash, the dragged card not shown twice', JSON.stringify(midDrag.during));
  ok(midDrag.after, 'the news shows once the drag has ended');

  // Checklist items slide aside as one is dragged past them.
  const slideCard = await p.evaluate(async (bid) => {
    const app = window.app, b = app.store.boards.find((x) => x.id === bid);
    let d = await app.api.call('create_card', { boardId: bid, listId: b.lists[0].id, title: 'Sliding items' });
    const cid = d.card.id;
    d = await app.api.call('add_checklist', { boardId: bid, cardId: cid, title: 'Order' });
    const kid = d.board.cards.find((c) => c.id === cid).checklists[0].id;
    for (const t of ['one', 'two', 'three', 'four']) d = await app.api.call('add_item', { boardId: bid, cardId: cid, checklistId: kid, text: t });
    app.store.updateBoardInPlace(d.board);
    return cid;
  }, setup.boardId);
  await sleep(300);
  await p.click(`#lists .card[data-card-id="${slideCard}"] .card-title`);
  await p.waitForSelector('#card-modal [data-drag-item]');
  await sleep(400);
  const grips = await p.$$('#cm-checklists [data-drag-item]');
  const g0 = await grips[0].boundingBox();
  const rows = await p.$$eval('#cm-checklists .check-item', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return { y: r.y, h: r.height }; }));
  await p.mouse.move(g0.x + g0.width / 2, g0.y + g0.height / 2);
  await p.mouse.down();
  await p.mouse.move(g0.x + g0.width / 2, rows[2].y + rows[2].h * 0.75, { steps: 6 });
  const itemsSliding = await p.evaluate(() => [...document.querySelectorAll('#cm-checklists .check-item')].some((r) => r.getAnimations().length > 0));
  await p.mouse.up();
  await sleep(500);
  ok(itemsSliding, 'checklist items slide aside as one is dragged past them');
  const order = await p.$$eval('#cm-checklists .check-item', (els) => els.map((e) => (e.querySelector('.rk-linkify')?.textContent || '').trim()));
  ok(order[0] !== 'one', `and the dragged item lands lower down (${order.join(', ')})`);
  await p.keyboard.press('Escape');
  await sleep(300);

  console.log('A card opened while it was being saved, deleted from its dialog');
  // The dialog's buttons were wired with the stand-in: once saved, Delete
  // looked for the tmp_ id and quietly did nothing.
  const delEarly = await p.evaluate(async (bid) => {
    const app = window.app, store = app.store;
    const board = store.boards.find((b) => b.id === bid);
    const L1 = [...board.lists].sort((a, b) => a.order - b.order)[0].id;
    const orig = window.fetch;
    window.fetch = async (...a) => {
      const r = await orig(...a);
      if (/action=create_card/.test(String(a[0]?.url || a[0]))) await new Promise((res) => setTimeout(res, 800));
      return r;
    };
    try {
      const inp = document.getElementById(`new-card-${L1}`);
      inp.value = 'Short-lived';
      const adding = app.addCard(bid, L1);
      await new Promise((r) => requestAnimationFrame(r));
      const tmpId = document.querySelector('#lists .card.card-saving')?.dataset.cardId || '';
      app.modal.open(store.boards.find((b) => b.id === bid), tmpId);
      await adding;
      await new Promise((r) => setTimeout(r, 200));
      const realId = app.modal.cardId;
      document.getElementById('cm-delete')?.click();
      await new Promise((r) => setTimeout(r, 150));
      document.querySelector('#confirm-modal [data-confirm-ok]')?.click();
      await new Promise((r) => setTimeout(r, 900));
      const srv = await orig('api/index.php?action=list_boards', { credentials: 'same-origin' }).then((x) => x.json());
      return {
        tmp: tmpId.startsWith('tmp_'), saved: !!realId && !realId.startsWith('tmp_'),
        closed: document.getElementById('card-modal').classList.contains('hidden'),
        inStore: store.boards.find((b) => b.id === bid).cards.some((c) => c.title === 'Short-lived'),
        onServer: srv.boards.find((b) => b.id === bid).cards.some((c) => c.title === 'Short-lived'),
      };
    } finally { window.fetch = orig; }
  }, setup.boardId);
  ok(delEarly.tmp && delEarly.saved && delEarly.closed && !delEarly.inStore && !delEarly.onServer,
    'Delete in the dialog works on a card opened before it was saved', JSON.stringify(delEarly));

  console.log('A checklist item dragged before the server has it');
  const freshCard = await p.evaluate(async (bid) => {
    const app = window.app, b = app.store.boards.find((x) => x.id === bid);
    let d = await app.api.call('create_card', { boardId: bid, listId: b.lists[0].id, title: 'Fresh item' });
    const cid = d.card.id;
    d = await app.api.call('add_checklist', { boardId: bid, cardId: cid, title: 'Steps' });
    const kid = d.board.cards.find((c) => c.id === cid).checklists[0].id;
    for (const t of ['alpha', 'beta']) d = await app.api.call('add_item', { boardId: bid, cardId: cid, checklistId: kid, text: t });
    app.store.updateBoardInPlace(d.board);
    return { cid, kid };
  }, setup.boardId);
  await sleep(300);
  await p.click(`#lists .card[data-card-id="${freshCard.cid}"] .card-title`);
  await p.waitForSelector('#card-modal [data-drag-item]');
  await sleep(300);
  // The server is slow to answer add_item: the new row is still faint.
  await p.evaluate((kid) => {
    const app = window.app;
    window.__origFetch = window.fetch;
    window.fetch = async (...a) => {
      const r = await window.__origFetch(...a);
      if (/action=add_item/.test(String(a[0]?.url || a[0]))) await new Promise((res) => setTimeout(res, 1500));
      return r;
    };
    app.modal.queueItemOp({ kind: 'add', checklistId: kid, text: 'gamma', tempId: 'tmp_' + Math.random().toString(36).slice(2, 10) });
  }, freshCard.kid);
  await sleep(100);
  const pendRows = await p.$$eval('#cm-checklists .check-item', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return { y: r.y, h: r.height, pending: e.classList.contains('pending') }; }));
  const pGrip = await (await p.$$('#cm-checklists [data-drag-item]'))[2].boundingBox();
  await p.mouse.move(pGrip.x + pGrip.width / 2, pGrip.y + pGrip.height / 2);
  await p.mouse.down();
  await p.mouse.move(pGrip.x + pGrip.width / 2, pendRows[0].y + 2, { steps: 8 });
  const lifted = await p.evaluate(() => !!document.querySelector('.item-drag-layer'));
  await p.mouse.up();
  await sleep(300);
  const shown = await p.$$eval('#cm-checklists .check-item', (els) => els.map((e) => (e.querySelector('.rk-linkify')?.textContent || '').trim()));
  const freshSrv = await p.evaluate(async (bid, cid) => {
    await window.app.modal.itemChain;
    window.fetch = window.__origFetch;
    const srv = await fetch('api/index.php?action=list_boards', { credentials: 'same-origin' }).then((x) => x.json());
    return srv.boards.find((b) => b.id === bid).cards.find((c) => c.id === cid).checklists[0].items.map((i) => i.text);
  }, setup.boardId, freshCard.cid);
  ok(pendRows[2]?.pending && lifted, 'a new item still being saved can be picked up', JSON.stringify({ pendRows, lifted }));
  ok(shown[0] === 'gamma', `it lands where it is dropped (${shown.join(', ')})`);
  ok(freshSrv.join(',') === 'gamma,alpha,beta', `and the server has it there, once (${freshSrv.join(', ')})`);
  await p.keyboard.press('Escape');
  await sleep(300);

  console.log('Files: added and removed without a flash');
  const fileCard = await p.evaluate(async (bid) => {
    const app = window.app, b = app.store.boards.find((x) => x.id === bid);
    const d = await app.api.call('create_card', { boardId: bid, listId: b.lists[0].id, title: 'File card' });
    app.store.updateBoardInPlace(d.board);
    return d.card.id;
  }, setup.boardId);
  await sleep(300);
  await p.click(`#lists .card[data-card-id="${fileCard}"] .card-title`);
  await p.waitForSelector('#card-modal #cm-comment');
  const added = await p.evaluate(async (bid, cid) => {
    const app = window.app;
    const listsEl = document.getElementById('lists').firstElementChild;
    await app.uploadAttachments(bid, cid, [new File(['first'], 'first.txt', { type: 'text/plain' })]);
    const row = document.querySelector('#cm-attachments [data-att-row]');
    return { sameBoard: document.getElementById('lists').firstElementChild === listsEl,
      sliding: !!row && row.getAnimations().length > 0,
      face: /📎|1/.test(document.querySelector(`#lists .card[data-card-id="${cid}"]`)?.textContent || '') };
  }, setup.boardId, fileCard);
  ok(added.sameBoard && added.sliding, 'a file added: it slides into the list, the board behind is not redrawn', JSON.stringify(added));
  await sleep(500);
  await p.click('#cm-attachments [data-del-attachment]');
  await p.waitForSelector('#confirm-modal:not(.hidden) [data-confirm-ok]', { timeout: 3000 });
  const removed = await p.evaluate(async (bid, cid) => {
    const app = window.app;
    const listsEl = document.getElementById('lists').firstElementChild;
    document.querySelector('#confirm-modal [data-confirm-ok]').click();
    await new Promise((r) => requestAnimationFrame(r));
    const row = document.querySelector('#cm-attachments [data-att-row]');
    const atOnce = { sliding: !!row && row.getAnimations().length > 0,
      gone: !(app.store.boards.find((b) => b.id === bid).cards.find((c) => c.id === cid).attachments || []).length };
    await new Promise((r) => setTimeout(r, 700));
    const srv = (await app.api.call('list_boards')).boards.find((b) => b.id === bid).cards.find((c) => c.id === cid);
    return { ...atOnce, sameBoard: document.getElementById('lists').firstElementChild === listsEl,
      rowsLeft: document.querySelectorAll('#cm-attachments [data-att-row]').length, server: srv.attachments.length };
  }, setup.boardId, fileCard);
  ok(removed.sliding && removed.gone, 'a file removed: at once, sliding out, before the server answers', JSON.stringify(removed));
  ok(removed.sameBoard && removed.rowsLeft === 0 && removed.server === 0, 'then it is gone on the server too, the board not redrawn', JSON.stringify(removed));
  await p.keyboard.press('Escape');
  await sleep(300);

  console.log('A deleted card stays gone');
  // A poll sent just before the delete, answered just after it, carries the
  // board with the card still on it: it must not bring the card back.
  const late = await p.evaluate(async (bid, cid) => {
    const app = window.app, store = app.store;
    const stale = JSON.parse(JSON.stringify(store.boards.find((b) => b.id === bid)));
    const sel = `#lists .card[data-card-id="${cid}"]`;
    const del = app.deleteCard(bid, cid);
    store.setBoards(store.boards.map((b) => (b.id === bid ? JSON.parse(JSON.stringify(stale)) : b)), store.version);
    await new Promise((r) => requestAnimationFrame(r));
    const during = !!document.querySelector(sel);
    await del;
    await new Promise((r) => requestAnimationFrame(r));
    return { during, after: !!document.querySelector(sel), inStore: store.boards.find((b) => b.id === bid).cards.some((c) => c.id === cid) };
  }, setup.boardId, bare.cid);
  ok(!late.during && !late.after && !late.inStore, 'a late poll does not show a deleted card again', JSON.stringify(late));

  console.log('A card used before the server has it');
  // The server is slow to answer create_card: the new card can be opened,
  // renamed and moved meanwhile; each change waits for its real id.
  const early = await p.evaluate(async (bid) => {
    const app = window.app, store = app.store;
    const board = store.boards.find((b) => b.id === bid);
    const [L1, L2] = [...board.lists].sort((a, b) => a.order - b.order).map((l) => l.id);
    const orig = window.fetch;
    window.fetch = async (...a) => {
      const r = await orig(...a);
      if (/action=create_card/.test(String(a[0]?.url || a[0]))) await new Promise((res) => setTimeout(res, 1500));
      return r;
    };
    const toasts = [];
    const toast = app.toast.bind(app);
    app.toast = (m, bad) => { toasts.push(m); return toast(m, bad); };
    try {
      const inp = document.getElementById(`new-card-${L1}`);
      inp.value = 'Early bird';
      const adding = app.addCard(bid, L1);
      await new Promise((r) => requestAnimationFrame(r));
      const el = document.querySelector('#lists .card.card-saving');
      const tmpId = el?.dataset.cardId || '';
      el?.querySelector('.card-title')?.click();
      await new Promise((r) => setTimeout(r, 150));
      const opened = app.modal.cardId === tmpId && !document.getElementById('card-modal').classList.contains('hidden');
      const title = document.getElementById('cm-title');
      if (title) { title.value = 'Early bird, renamed'; title.dispatchEvent(new Event('input', { bubbles: true })); }
      app.modal.close();
      const onBoard = document.querySelector(`#lists .card[data-card-id="${tmpId}"] .card-title`)?.textContent;
      const moving = app.moveCard(bid, tmpId, L2, 0);
      await adding; await moving;
      await new Promise((r) => setTimeout(r, 400));
      const srv = await orig('api/index.php?action=list_boards', { credentials: 'same-origin' }).then((x) => x.json());
      const sb = srv.boards.find((b) => b.id === bid);
      const made = sb.cards.filter((c) => /^Early bird/.test(c.title));
      return {
        tmp: tmpId.startsWith('tmp_'), opened, onBoard, toasts,
        count: made.length, title: made[0]?.title, inL2: made[0]?.listId === L2,
        stale: store.boards.find((b) => b.id === bid).cards.some((c) => String(c.id).startsWith('tmp_')),
        domTmp: !!document.querySelector('#lists .card[data-card-id^="tmp_"]'),
      };
    } finally { window.fetch = orig; app.toast = toast; }
  }, setup.boardId);
  ok(early.tmp && early.opened && !early.toasts.some((t) => /still being saved/.test(t)), 'a card still being saved opens at once', JSON.stringify(early));
  ok(early.onBoard === 'Early bird, renamed', 'renaming it shows on the board at once', early.onBoard);
  ok(early.count === 1 && early.title === 'Early bird, renamed' && early.inL2, 'the rename and the move reach the server, once, after the card is made', JSON.stringify(early));
  ok(!early.stale && !early.domTmp, 'no stand-in is left behind', JSON.stringify(early));

  console.log('Dragging over the gaps');
  const gap = await p.evaluate(async (bid) => {
    const app = window.app, store = app.store;
    const board = store.boards.find((b) => b.id === bid);
    const [L1, L2] = [...board.lists].sort((a, b) => a.order - b.order).map((l) => l.id);
    const src = document.querySelector(`.list[data-list-id="${L1}"] .card`);
    const id = src.dataset.cardId;
    const body = document.querySelector(`.list[data-list-id="${L2}"] [data-list-body]`);
    const dt = new DataTransfer();
    const ev = (type, el, y) => { const e = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 300, clientY: y }); el.dispatchEvent(e); return e; };
    ev('dragstart', src, 0);
    await new Promise((r) => requestAnimationFrame(r));
    const r = body.getBoundingClientRect();
    ev('dragover', body, r.top + 2);
    // Over the strip between the lists, then the top bar: the drag is taken
    // there too (no "no drop" sign), and the marker stays where it was.
    const overGap = ev('dragover', document.getElementById('lists'), r.top + 2);
    const overBar = ev('dragover', document.querySelector('header') || document.body, 5);
    const markerIn = document.querySelector('.card-drop-marker')?.closest('.list')?.dataset.listId;
    ev('drop', document.getElementById('lists'), r.top + 2);
    ev('dragend', src, 0);
    await new Promise((res) => setTimeout(res, 900));
    const card = store.boards.find((b) => b.id === bid).cards.find((c) => c.id === id);
    return { gapTaken: overGap.defaultPrevented, barTaken: overBar.defaultPrevented, effect: dt.dropEffect, markerIn, L2, landed: card?.listId === L2,
      inDom: !!document.querySelector(`.list[data-list-id="${L2}"] .card[data-card-id="${id}"]`) };
  }, setup.boardId);
  ok(gap.gapTaken && gap.barTaken, 'a card dragged over a gap or the top bar is taken (no "no drop" sign)', JSON.stringify(gap));
  ok(gap.landed && gap.inDom, 'let go over a gap, it lands where the marker shows', JSON.stringify(gap));

  console.log('Comments, oldest first');
  const cOrder = await p.evaluate(async (bid) => {
    const app = window.app;
    const card = app.store.boards.find((b) => b.id === bid).cards.find((c) => !c.archived && !String(c.id).startsWith('tmp_'));
    for (const t of ['First said', 'Then this']) {
      const d = await app.api.call('add_comment', { boardId: bid, cardId: card.id, text: t });
      app.store.updateBoardInPlace(d.board, true);
    }
    app.modal.open(app.store.boards.find((b) => b.id === bid), card.id);
    await new Promise((r) => setTimeout(r, 200));
    const texts = [...document.querySelectorAll('#cm-comments .cm-comment-text')].map((x) => x.textContent);
    const box = document.getElementById('cm-comment');
    const last = [...document.querySelectorAll('#cm-comments [data-comment]')].pop();
    const below = last && box ? last.getBoundingClientRect().bottom <= box.getBoundingClientRect().top + 1 : false;
    app.modal.close();
    return { texts, below };
  }, setup.boardId);
  const fi = cOrder.texts.indexOf("First said"), th = cOrder.texts.indexOf("Then this");
  ok(fi >= 0 && th > fi && th === cOrder.texts.length - 1 && cOrder.below, 'the newest comment is last, just above the box', JSON.stringify(cOrder));

  console.log('A long shared link on a phone');
  const vp = p.viewport();
  await p.setViewport({ width: 375, height: 760 });
  const wide = await p.evaluate(async () => {
    const app = window.app;
    const url = 'https://example.com/' + 'a-very-long-path-segment-without-any-spaces'.repeat(6) + '?utm_source=share&id=1234567890';
    app.openInbox({ id: 's_layout', title: '', text: '', url, files: [{ name: 'x'.repeat(120) + '.pdf', mime: 'application/pdf', bytes: new ArrayBuffer(1) }] }, true);
    await new Promise((r) => setTimeout(r, 200));
    const dialog = document.querySelector('#inbox-modal .modal-card');
    const boxes = [...document.querySelectorAll('#inbox-content .panel')];
    const res = {
      fits: boxes.length > 0 && boxes.every((b) => b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().right <= dialog.getBoundingClientRect().right + 1),
      dialog: dialog.scrollWidth <= dialog.clientWidth + 1,
    };
    document.querySelector('#inbox-modal [data-close-inbox]')?.click();
    return res;
  });
  await p.setViewport(vp);
  ok(wide.fits && wide.dialog, 'a long link and file name wrap inside the share dialog', JSON.stringify(wide));

  // A new card is faint while it saves, without a spinner; a dragged card
  // has a clear outline.
  const looks = await p.evaluate(() => {
    const a = document.createElement('div');
    a.className = 'card card-saving';
    const b = document.createElement('div');
    b.className = 'card drag-layer';
    document.getElementById('lists').append(a, b);
    const r = {
      spinner: getComputedStyle(a, '::after').content,
      ring: getComputedStyle(b).boxShadow,
      border: getComputedStyle(b).borderTopWidth,
    };
    a.remove(); b.remove();
    return r;
  });
  ok(looks.spinner === 'none' || looks.spinner === 'normal', `no spinner on a card being made (${looks.spinner})`);
  ok(/0px 0px 0px 4px/.test(looks.ring) && looks.border === '2px', 'a dragged card has a 2px accent border and a ring around it', JSON.stringify(looks));

  } finally {
    await p.evaluate((bid) => window.app.api.call('delete_board', { boardId: bid }), setup.boardId).catch(() => {});
  }
  ok(errors.length === 0, 'no JS errors', errors.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
