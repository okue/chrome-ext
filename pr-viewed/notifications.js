// GitHub notifications page (/notifications):
//  - a "Merged/Closed を Done (N)" button next to "Select all" that marks every
//    listed notification of a merged or closed (unmerged) pull request as Done
//  - a Done button on the left of each row, next to its checkbox; GitHub's own
//    Done (a hover action on the right) is hidden on rows that got one
//  - version-up PRs ("Update X to v1.2", "Bump X from 1 to 2") moved into a
//    second table right below GitHub's list
// The Done buttons just click GitHub's own Done button of the row, so GitHub
// does the work.
//
// DOM (the same selectors refined-github relies on):
//   list        .js-notifications-list (Box) > ul > row
//   row         li.notifications-list-item
//   title       p.markdown-title (inside the row)
//   checkbox    input.js-notification-bulk-action-check-item (left of the row)
//   merged PR   .octicon-git-merge (the row's state icon)
//   closed PR   .octicon-git-pull-request-closed (unmerged; state icon)
//   Done        [title="Done"] button inside the row (hover action, right)
//   header      input.js-notifications-mark-all-prompt ("Select all" checkbox)
(function () {
  'use strict';
  const ID = 'prv-done-merged';
  const ROW = '.notifications-list-item';
  const CHECK = 'input.js-notification-bulk-action-check-item';
  const DONE = '[title="Done"], button[aria-label="Done"]'; // GitHub's (ours never match)
  const ROW_BTN = 'prv-row-done';
  const LEFT = 'prv-left-done'; // row class: hides GitHub's Done (notifications.css)
  const FINISHED = '.octicon-git-merge, .octicon-git-pull-request-closed'; // row state icons

  const isNotifications = () => /^\/notifications(?:\/|$)/.test(location.pathname);

  // Octicons (16px). Our icons carry no `octicon-git-*` class, so they are
  // never mistaken for a row's state icon.
  const MERGE_PATH =
    'M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .001Z';
  const CHECK_PATH =
    'M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z';

  function octicon(d) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'octicon');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
    return svg;
  }

  /** Mark a row Done by clicking GitHub's own Done button. */
  function markDone(row) {
    const native = row.querySelector(DONE);
    if (!native || row.dataset.prvDone) return;
    row.dataset.prvDone = '1';
    const own = row.querySelector(`.${ROW_BTN}`);
    if (own) own.disabled = true;
    native.click();
  }

  // ------------------------------------------------- per-row Done (left)

  function createRowButton(row) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = ROW_BTN;
    btn.title = 'Done にする';
    btn.setAttribute('aria-label', 'Done にする');
    btn.append(octicon(CHECK_PATH));
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation(); // keep the click away from the row's own handlers
      markDone(row);
      schedule();
    });
    return btn;
  }

  function ensureRowButtons() {
    for (const row of document.querySelectorAll(ROW)) {
      const check = row.querySelector(CHECK);
      let btn = row.querySelector(`.${ROW_BTN}`);
      if (!check || !row.querySelector(DONE)) {
        // Nothing to proxy (e.g. the Done view): leave GitHub's UI alone.
        btn?.remove();
        if (row.classList.contains(LEFT)) row.classList.remove(LEFT);
        continue;
      }
      if (!btn) {
        // After the checkbox's <label> (a click inside it would toggle the
        // checkbox), unless that label also wraps the row's link.
        const label = check.closest('label');
        const anchor = label && row.contains(label) && !label.querySelector('a') ? label : check;
        anchor.after(createRowButton(row));
      }
      if (!row.classList.contains(LEFT)) row.classList.add(LEFT);
    }
  }

  // ------------------------------------ "Merged/Closed を Done" (header)

  /** Rows of merged / closed PRs that still have a Done button (not yet handled). */
  function finishedRows() {
    return [...document.querySelectorAll(ROW)].filter(
      (row) => !row.dataset.prvDone && row.querySelector(FINISHED) && row.querySelector(DONE),
    );
  }

  /** Put the button right after "Select all" (fallback: end of the list header). */
  function mount(btn) {
    const label = document.querySelector('input.js-notifications-mark-all-prompt')?.closest('label');
    const header = document.querySelector('.js-check-all-container .Box-header');
    if (label) label.after(btn);
    else if (header) header.append(btn);
    return btn.isConnected;
  }

  function createMergedButton() {
    const svg = octicon(MERGE_PATH);
    svg.style.cssText = 'fill: var(--fgColor-done, #8250df); margin-right: 4px; vertical-align: text-bottom';
    const btn = document.createElement('button');
    btn.id = ID;
    btn.type = 'button';
    btn.className = 'btn btn-sm';
    btn.style.marginLeft = '8px';
    btn.title = 'このページに表示中の通知のうち、マージ済み / クローズ済みの PR の通知をまとめて Done にする';
    btn.append(svg, document.createElement('span'));
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      // Click every Done button synchronously, before GitHub re-renders the list.
      finishedRows().forEach(markDone);
      schedule();
    });
    return btn;
  }

  function ensureMergedButton() {
    let btn = document.getElementById(ID);
    if (!btn) {
      btn = createMergedButton();
      if (!mount(btn)) return;
    }
    const n = finishedRows().length;
    const label = btn.querySelector('span');
    const text = `Merged/Closed を Done (${n})`;
    if (label.textContent !== text) label.textContent = text;
    if (btn.disabled !== (n === 0)) btn.disabled = n === 0;
  }

  // ------------------------------------------- version-up table (below)
  // The rows themselves are moved, not copied, so their checkbox, link and Done
  // form keep working: GitHub handles those with listeners on the document.
  // Their checkboxes lose `data-check-all-item`, so GitHub's "Select all" (and
  // its bulk actions) cover only GitHub's own list; this table has its own
  // "Select all" and "Done" for the checked rows.

  const UPDATES = 'prv-updates';
  const PR_ICON = '[class*="octicon-git-pull-request"], .octicon-git-merge';
  // Renovate: "Update dependency foo to v1.2", "Update foo digest to 1a2b3c4"
  // Dependabot: "Bump foo from 1.0 to 1.1"
  const VERSION_UP = /\b(?:update|bump)\b.*\bto\s+v?\d|\bupdate\b.*\bdigest to\s+[0-9a-f]{7,}/i;

  const isVersionUp = (row) =>
    !!row.querySelector(PR_ICON) && VERSION_UP.test(row.querySelector('.markdown-title')?.textContent || '');

  /** Checkboxes of the table's rows that are not being marked Done. */
  const updateChecks = (own) =>
    [...own.querySelectorAll(`${ROW} ${CHECK}`)].filter((c) => !c.closest(ROW).dataset.prvDone);

  function createUpdatesBox() {
    const box = document.createElement('div');
    box.id = UPDATES;
    box.className = 'Box mx-0 mt-0 tmp-mb-3 overflow-hidden';

    // Same markup as GitHub's header, so the checkbox lines up with the rows'.
    const header = document.createElement('div');
    header.className = 'Box-header d-flex flex-items-center py-2 tmp-pl-md-0 tmp-pl-3';
    const label = document.createElement('label');
    label.className = 'h6 pl-0 tmp-pl-md-4';
    const all = document.createElement('input');
    all.type = 'checkbox';
    all.className = 'mr-1 prv-updates-all';
    all.autocomplete = 'off';
    label.append(all, 'Select all');
    const title = document.createElement('span');
    title.className = 'prv-updates-title text-bold ml-3';
    title.title = 'タイトルが「Update … to …」「Bump … from … to …」の PR (このページに表示中のもののみ)';
    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'btn btn-sm ml-3 prv-updates-done';
    done.title = 'この表でチェックした通知を Done にする';
    const svg = octicon(CHECK_PATH);
    svg.style.cssText = 'margin-right: 4px; vertical-align: text-bottom';
    done.append(svg, document.createElement('span'));
    header.append(label, title, done);

    const body = document.createElement('div');
    body.className = 'Box-body p-0';
    const ul = document.createElement('ul');
    ul.className = 'list-style-none color-bg-subtle';
    body.append(ul);
    box.append(header, body);

    all.addEventListener('change', () => {
      for (const c of updateChecks(box)) c.checked = all.checked;
      syncUpdatesHeader(box);
    });
    ul.addEventListener('change', (e) => {
      if (e.target.matches(CHECK)) syncUpdatesHeader(box);
    });
    done.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      // Click every Done button synchronously, before GitHub re-renders the list.
      for (const c of updateChecks(box)) if (c.checked) markDone(c.closest(ROW));
      syncUpdatesHeader(box);
      schedule();
    });
    return box;
  }

  function syncUpdatesHeader(own) {
    const checks = updateChecks(own);
    const k = checks.filter((c) => c.checked).length;
    const all = own.querySelector('.prv-updates-all');
    all.checked = k > 0 && k === checks.length;
    all.indeterminate = k > 0 && k < checks.length;
    all.disabled = checks.length === 0;
    const done = own.querySelector('.prv-updates-done');
    done.disabled = k === 0;
    const label = k ? `Done (${k})` : 'Done';
    if (done.lastChild.textContent !== label) done.lastChild.textContent = label;
    const n = own.querySelectorAll(`ul > ${ROW}`).length;
    const title = own.querySelector('.prv-updates-title');
    const text = `Version Upgrade (${n})`;
    if (title.textContent !== text) title.textContent = text;
    if (own.hidden !== (n === 0)) own.hidden = n === 0;
  }

  let srcList = null; // GitHub's <ul> the rows were last moved out of

  function ensureUpdatesTable() {
    const box = document.querySelector('.js-notifications-list');
    const list = box?.querySelector('ul');
    let own = document.getElementById(UPDATES);
    if (!list) {
      own?.remove();
      return;
    }
    own ??= createUpdatesBox();
    if (own.previousElementSibling !== box) box.after(own);
    const ul = own.querySelector('ul');
    // GitHub rendered a new list: rows still in our table are stale.
    if (list !== srcList) {
      ul.replaceChildren();
      srcList = list;
    }
    for (const row of list.querySelectorAll(`:scope > ${ROW}`)) {
      if (!isVersionUp(row)) continue;
      const id = row.dataset.notificationId;
      if (id) ul.querySelector(`${ROW}[data-notification-id="${CSS.escape(id)}"]`)?.remove();
      row.querySelector(CHECK)?.removeAttribute('data-check-all-item');
      ul.append(row);
    }
    syncUpdatesHeader(own);
  }

  // ------------------------------------------------------------ wiring

  function refresh() {
    if (!isNotifications() || !document.querySelector(ROW)) return;
    ensureUpdatesTable();
    ensureRowButtons();
    ensureMergedButton();
  }

  let timer = null;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 200);
  };

  // GitHub navigates as an SPA (Turbo) and re-renders the list after actions.
  new MutationObserver(() => {
    if (isNotifications()) schedule();
  }).observe(document.documentElement, { childList: true, subtree: true });
  schedule();
})();
