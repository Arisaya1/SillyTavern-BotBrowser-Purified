// Regression check: benign cards must render byte-identically before and after
// the XSS fix. Usage:
//   POC_NODE_MODULES=... node security/poc/compare-benign.mjs <origRoot> [fixedRoot]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [origRoot, fixedRoot = path.join(here, '..', '..')] = process.argv.slice(2).map(p => path.resolve(p));
if (!origRoot) { console.error('usage: compare-benign.mjs <origRoot> [fixedRoot]'); process.exit(2); }

async function loadDep(name) {
    try { return await import(name); } catch { /* fall through */ }
    const req = createRequire(path.join(path.resolve(process.env.POC_NODE_MODULES || '.'), 'noop.js'));
    return import(pathToFileURL(req.resolve(name)).href);
}
const { JSDOM } = await loadDep('jsdom');
const createDOMPurify = (await loadDep('dompurify')).default;
const w = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:8000/' }).window;
for (const k of ['window', 'document', 'DOMParser', 'NodeFilter', 'Node']) globalThis[k] = k === 'window' ? w : w[k];
w.DOMPurify = createDOMPurify(w);

const benign = {
    id: 'someuser/cool-bot-1234', fullPath: 'someuser/cool-bot-1234', name: 'Aria & "Friends" <3', creator: 'some_user',
    avatar_url: 'https://avatars.charhub.io/avatars/someuser/cool-bot/chara_card_v2.png?w=512&h=512',
    tags: ['Fantasy', 'Slice of Life', 'R&D'], description: 'She says "hello" & waves.\nSecond line',
    first_message: '*waves* "Hi!"', alternate_greetings: ['Alt 1', 'Alt <2>'], service: 'chub', isLiveChub: true,
    chubNodeId: 123456, downloadCount: 15234, starCount: 87, nTokens: 1500, nChats: 999, nMessages: 12000,
    _galleryImages: [{ imageUrl: 'https://avatars.charhub.io/gallery/1.webp' }],
    metadata: '<p class="note" title="Original source"><b>Source:</b> <a href="https://example.org/x?a=1&amp;b=2" title="go">example</a> <img src="https://img.example/s.png" alt="badge" width="16"></p><ul><li>v1.2</li></ul>',
};
const collection = { id: 'abc123', slug: 'my-faves', name: 'My Faves', characterCount: 12, views: 4321, description: 'Best bots', creator: { name: 'bob' }, previewImages: ['https://img.example/1.png'] };
const rich = '<p>Hello "there"</p>\n<img src="https://files.catbox.moe/abc.png">\n<details open><summary>More</summary><p>Hidden <a href="https://example.org">link</a></p></details>';

async function renderAll(root) {
    const mod = (rel) => import(pathToFileURL(path.join(root, rel)).href + `?r=${encodeURIComponent(root)}`);
    const utils = await mod('modules/utils/utils.js');
    const t = await mod('modules/templates/templates.js');
    const { buildDetailModalHTML } = await mod('modules/templates/detailModal.js');
    const { prepareCardDataForModal } = await mod('modules/data/cardPreparation.js');
    const d = prepareCardDataForModal(benign, false);
    const chub = { isChubCard: true, isLoggedIn: true, charId: benign.chubNodeId, isFavorited: false, isFollowing: false, galleryImages: benign._galleryImages,
        stats: { downloads: benign.downloadCount, favorites: benign.starCount, rating: 4.5, ratingCount: 10, tokens: benign.nTokens, chats: benign.nChats, messages: benign.nMessages } };
    const src = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
    const s0 = src.indexOf('bookmarksGrid.innerHTML = bookmarks.map(card => `');
    const body = src.slice(src.indexOf('`', s0) + 1, src.indexOf('`).join(\'\')', s0));
    const names = Object.keys(utils);
    const bookmark = new Function(...names, 'card', 'return `' + body + '`;')(...names.map(n => utils[n]), benign);
    const html = fs.readFileSync(path.join(root, 'browser.html'), 'utf8');
    const f = new w.Function('ii', 'Cc', 'var ' + html.slice(html.indexOf('Hbe=new Set('), html.indexOf('const exe={a:')) + '\nreturn {Zbe,qD,Qbe};');
    const { Zbe, qD, Qbe } = f({}, x => x);
    const z = Zbe(rich);
    const detailArgs = [d.cardName, d.imageUrl, false, d.cardCreator, d.tags, d.creator, d.websiteDesc, d.description, d.descPreview,
        d.personality, d.scenario, d.firstMessage, d.alternateGreetings, d.exampleMsg, d.processedEntries, d.entriesCount, d.metadata,
        false, false, false, false, utils.getSourceUrl(benign), chub];
    const savedDP = w.DOMPurify;
    delete w.DOMPurify;
    const detailModalNoDOMPurify = buildDetailModalHTML(...detailArgs);
    w.DOMPurify = savedDP;
    return {
        detailModal: buildDetailModalHTML(...detailArgs),
        detailModalNoDOMPurify,
        cardGrid: t.createCardHTML(benign),
        recent: t.getOriginalMenuHTML([benign]),
        header: t.createBrowserHeader('Cards by some user', 'aria', '3 cards'),
        collection: t.createCollectionCardHTML(collection),
        bookmark,
        standaloneRich: qD(z) ? Qbe(z) : '(markdown)',
    };
}

// Attribute order is not significant (DOMPurify re-sets attributes); compare canonical DOM.
function canon(html) {
    const doc = new w.DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
    for (const el of doc.body.querySelectorAll('*')) {
        const attrs = [...el.attributes].map(x => [x.name, x.value]).sort(([x], [y]) => x.localeCompare(y));
        for (const [n] of attrs) el.removeAttribute(n);
        for (const [n, v] of attrs) el.setAttribute(n, v);
    }
    return doc.body.innerHTML;
}

const a = await renderAll(origRoot);
const b = await renderAll(fixedRoot);
let same = true;
for (const k of Object.keys(a)) {
    const exact = a[k] === b[k];
    const eq = exact || canon(a[k]) === canon(b[k]);
    same &&= eq;
    console.log(`${exact ? 'identical' : eq ? 'identical (attribute order differs only)' : 'DIFFERS  '}  ${k}`);
    if (!eq) {
        if (process.env.POC_VERBOSE) console.log(' ORIG :', JSON.stringify(a[k]), '\n FIXED:', JSON.stringify(b[k]));
        const i = [...a[k]].findIndex((c, j) => c !== b[k][j]);
        console.log('   orig :', JSON.stringify(a[k].slice(Math.max(0, i - 60), i + 120)));
        console.log('   fixed:', JSON.stringify(b[k].slice(Math.max(0, i - 60), i + 120)));
    }
}
process.exitCode = same ? 0 : 1;
