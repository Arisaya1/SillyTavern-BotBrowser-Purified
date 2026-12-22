// Proof-of-concept harness for card-data XSS in Bot Browser (Purified).
//
// Renders the malicious objects in poc-cards.json through the extension's REAL
// template code (ES modules imported from <root>/modules, template literals
// lifted verbatim out of <root>/index.js, and the rich-content sanitizer lifted
// verbatim out of <root>/browser.html), inserts the HTML into a jsdom document
// with inline handlers enabled (like a browser), fires every inline on* handler
// that ended up in the DOM, and reports which payloads executed.
//
// Usage (deps are installed OUTSIDE the repo):
//   npm i --prefix "$TMPDIR/bbp-poc-deps" jsdom@26 dompurify@3
//   POC_NODE_MODULES="$TMPDIR/bbp-poc-deps" node security/poc/run-poc.mjs [repoRoot]
//
// repoRoot defaults to this checkout. Point it at an export of the vulnerable
// revision (git archive <rev> | tar -x -C dir) to see the original behaviour.
// Exit code: 0 = nothing executed, 1 = at least one payload executed.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.argv[2] || path.join(here, '..', '..'));
const cards = JSON.parse(fs.readFileSync(path.join(here, 'poc-cards.json'), 'utf8'));

async function loadDep(name) {
    try { return await import(name); } catch { /* fall back to POC_NODE_MODULES */ }
    const base = process.env.POC_NODE_MODULES;
    if (!base) throw new Error(`Cannot find "${name}". Install it outside the repo and set POC_NODE_MODULES (see header).`);
    const req = createRequire(path.join(path.resolve(base), 'noop.js'));
    return import(pathToFileURL(req.resolve(name)).href);
}

const { JSDOM } = await loadDep('jsdom');
const createDOMPurify = (await loadDep('dompurify')).default;

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    runScripts: 'dangerously',
    url: 'http://127.0.0.1:8000/',
});
const w = dom.window;
for (const k of ['window', 'document', 'DOMParser', 'NodeFilter', 'Node', 'HTMLElement']) globalThis[k] = k === 'window' ? w : w[k];

const hits = new Set();
w.pwn = (id) => hits.add(String(id));

const mod = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const utils = await mod('modules/utils/utils.js');
const templates = await mod('modules/templates/templates.js');
const { buildDetailModalHTML } = await mod('modules/templates/detailModal.js');
const { prepareCardDataForModal } = await mod('modules/data/cardPreparation.js');

// --- helpers -------------------------------------------------------------
function render(html) {
    const host = w.document.createElement('div');
    w.document.body.appendChild(host);
    host.innerHTML = html; // same sink the extension uses
    for (const el of host.querySelectorAll('*')) {
        for (const attr of [...el.attributes]) {
            if (attr.name.startsWith('on')) el.dispatchEvent(new w.Event(attr.name.slice(2)));
        }
    }
    return host;
}

function detailHTML(fullCard, { withDOMPurify = true } = {}) {
    if (withDOMPurify) w.DOMPurify = createDOMPurify(w); else delete w.DOMPurify;
    const isLorebook = false;
    const d = prepareCardDataForModal(fullCard, isLorebook);
    const isChub = fullCard.isLiveChub || fullCard.service === 'chub';
    // mirrors createDetailModal() in modules/modals/detail.js
    const chubFeatures = isChub ? {
        isChubCard: true, isLoggedIn: true, charId: fullCard.chubNodeId || null,
        isFavorited: false, isFollowing: false, galleryImages: fullCard._galleryImages || [],
        stats: {
            downloads: fullCard.downloadCount || fullCard.nChats || 0, favorites: fullCard.nFavorites || 0,
            rating: 0, ratingCount: 0, tokens: fullCard.nTokens || 0, chats: fullCard.nChats || 0, messages: 0,
        },
    } : null;
    return buildDetailModalHTML(d.cardName, d.imageUrl, false, d.cardCreator, d.tags, d.creator, d.websiteDesc,
        d.description, d.descPreview, d.personality, d.scenario, d.firstMessage, d.alternateGreetings, d.exampleMsg,
        d.processedEntries, d.entriesCount, d.metadata, false, false, false, false, utils.getSourceUrl(fullCard), chubFeatures);
}

// createCardBrowser() in modules/browser.js derives the header title like this
const displayNameFor = (serviceName) => serviceName === 'all' ? 'All Sources' :
    serviceName === 'anchorhold' ? '4chan - /aicg/' :
        serviceName.split('_').map(x => x.charAt(0).toUpperCase() + x.slice(1)).join(' ');

// Lift the bookmarks grid template literal verbatim from index.js
function bookmarkTemplate() {
    const src = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
    const start = src.indexOf('bookmarksGrid.innerHTML = bookmarks.map(card => `');
    const end = src.indexOf('`).join(\'\')', start);
    const body = src.slice(src.indexOf('`', start) + 1, end);
    const names = Object.keys(utils);
    // eslint-disable-next-line no-new-func
    const f = new Function(...names, 'card', 'return `' + body + '`;');
    return (card) => f(...names.map(n => utils[n]), card);
}

// Lift the standalone (browser.html) rich-content pipeline verbatim
function standaloneRichContent() {
    const src = fs.readFileSync(path.join(root, 'browser.html'), 'utf8');
    const a = src.indexOf('Hbe=new Set(');
    const b = src.indexOf('const exe={a:');
    if (a < 0 || b < 0) throw new Error('rich-content sanitizer not found in browser.html');
    const f = new w.Function('ii', 'Cc', 'var ' + src.slice(a, b) + '\nreturn {Zbe,qD,Qbe};');
    const { Zbe, qD, Qbe } = f({}, x => x);
    return (text) => { const r = Zbe(text); return qD(r) ? Qbe(r) : ''; }; // Gd(): HTML branch -> dangerouslySetInnerHTML
}

const swapId = (obj, from, to) => JSON.parse(JSON.stringify(obj).replaceAll(from, to));

// --- vectors -------------------------------------------------------------
const results = [];
function check(id, desc, fn) {
    let note = '';
    try { note = fn() || ''; } catch (e) { note = `render error: ${e.message}`; }
    const executed = [...hits].some(h => h.startsWith(id + '-'));
    results.push({ id, desc, executed, note });
}

check('V1', 'card.creator -> detail modal creator link -> "Cards by <creator>" header <h3> (createBrowserHeader)', () => {
    const modal = render(detailHTML(cards.creatorCard));
    const creator = modal.querySelector('.bot-browser-creator-link')?.dataset.creator; // what the click handler reads
    render(templates.createBrowserHeader(displayNameFor(`Cards by ${creator}`), '', ''));
});
check('V2', 'JannyAI collection name -> createCardBrowser header <h3>', () => {
    render(templates.createBrowserHeader(displayNameFor(`${cards.collection.name}`), '', ''));
});
check('V3', 'card.id -> grid data-card-id attribute (createCardHTML)', () => { render(templates.createCardHTML(cards.idCard)); });
check('V4', 'card.id -> Recently Viewed data-card-id (getOriginalMenuHTML)', () => {
    render(templates.getOriginalMenuHTML([swapId(cards.idCard, 'V3-card-id', 'V4-recent-id')]));
});
check('V5', 'card.id -> Bookmarks data-card-id (index.js bookmarks grid)', () => {
    render(bookmarkTemplate()(swapId(cards.idCard, 'V3-card-id', 'V5-bookmark-id')));
});
check('V6', 'card.path/fullPath/id/slug -> "View on website" data-url (detail modal)', () => { render(detailHTML(cards.sourceUrlCard)); });
check('V7', 'chubNodeId -> favorite button data-char-id (detail modal)', () => { render(detailHTML(cards.chubCard)); });
check('V8', 'Chub gallery imageUrl -> data-image-url/style (detail modal)', () => { /* rendered with V7 */ });
check('V9', 'non-numeric Chub stats -> toLocaleString() passthrough (detail modal)', () => { /* rendered with V7 */ });
check('V14', 'non-numeric downloadCount -> formatCompact() passthrough (card grid)', () => { render(templates.createCardHTML(cards.chubCard)); });
check('V10', 'collection.id/slug -> data-collection-* attributes', () => { render(templates.createCollectionCardHTML(cards.collection)); });
check('V11', 'non-numeric collection views -> toLocaleString() passthrough', () => { /* rendered with V10 */ });
check('V15', 'metadata HTML via DOMParser fallback sanitizer (no DOMPurify) - noscript mXSS', () => {
    render(detailHTML(cards.metadataCard, { withDOMPurify: false }));
    w.DOMPurify = createDOMPurify(w);
    return 'jsdom serializer (like Chrome<138 / Firefox<140) does not escape < in attributes';
});
check('V15b', 'metadata HTML with ST global DOMPurify (control)', () => {
    render(detailHTML(swapId(cards.metadataCard, 'V15-', 'V15b-'), { withDOMPurify: true }));
});
check('V16', 'browser.html rich content (card description/creator notes) - noscript mXSS through Qbe(), no DOMPurify (standalone tab)', () => {
    delete w.DOMPurify;
    render(standaloneRichContent()(cards.standaloneDescription));
    w.DOMPurify = createDOMPurify(w);
    return 'browser-version dependent: needs a serializer that leaves < unescaped in attributes';
});
check('V16b', 'browser.html rich content, DOMPurify reachable (iframe inside SillyTavern)', () => {
    render(standaloneRichContent()(cards.standaloneDescription.replace('V16-', 'V16b-')));
});

// Non-script findings (no inline handler involved)
const cssProbe = (html, sel) => {
    const host = render(html);
    const el = host.querySelector(sel);
    return el ? el.style.position === 'fixed' : false;
};
const cssDetail = cssProbe(detailHTML(cards.cssCard), '.bot-browser-detail-image');
const cssBookmark = cssProbe(bookmarkTemplate()(cards.cssCard), '.bookmark-image');
const unwrapped = utils.sanitizeImageUrl(cards.proxyUnwrapCard.avatar_url);

// V18: browser.html passes card-derived creator profileUrl / source URLs to window.open().
// Install the page's own inline (non-module) scripts, then try to open a javascript: URL.
const openedUrls = [];
{
    const html = fs.readFileSync(path.join(root, 'browser.html'), 'utf8');
    const ow = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'http://127.0.0.1:8000/browser.html' }).window;
    ow.open = (u) => { openedUrls.push(String(u)); return {}; };
    const head = html.slice(0, html.indexOf('<script type="module"'));
    for (const m of head.matchAll(/<script>([\s\S]*?)<\/script>/g)) ow.eval(m[1]);
    ow.open("javascript:pwn('V18')", '_blank', 'noopener,noreferrer');
    ow.open('https://chub.ai/users/someone', '_blank', 'noopener,noreferrer');
}
const jsOpened = openedUrls.some(u => u.startsWith('javascript:'));

// --- report --------------------------------------------------------------
console.log(`Bot Browser XSS PoC  root=${root}`);
console.log('-'.repeat(100));
for (const r of results) {
    console.log(`${r.executed ? 'EXECUTED ' : 'blocked  '} ${r.id.padEnd(5)} ${r.desc}${r.note ? `\n           note: ${r.note}` : ''}`);
}
console.log('-'.repeat(100));
console.log(`${cssDetail ? 'INJECTED ' : 'blocked  '} V12   image URL quote -> CSS breakout in detail image style (position:fixed overlay)`);
console.log(`${cssBookmark ? 'INJECTED ' : 'blocked  '} V13   avatar_url quote -> CSS breakout in bookmark tile style`);
console.log(`${/^javascript:/i.test(unwrapped) ? 'BYPASSED ' : 'blocked  '} V17   sanitizeImageUrl proxy unwrap returns non-http scheme: ${JSON.stringify(unwrapped)}`);
console.log(`${jsOpened ? 'REACHABLE' : 'blocked  '} V18   browser.html window.open() accepts javascript: (card creatorUrl/profileUrl); https still opens: ${openedUrls.some(u => u.startsWith('https:'))}`);
console.log('-'.repeat(100));
console.log(`payloads executed: ${[...hits].sort().join(', ') || 'none'}`);
const bad = hits.size > 0 || cssDetail || cssBookmark || /^javascript:/i.test(unwrapped) || jsOpened;
process.exitCode = bad ? 1 : 0;
