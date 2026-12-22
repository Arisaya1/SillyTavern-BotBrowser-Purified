// Live smoke test for the Isekai Zero source. Runs in plain Node 18+ (global fetch), no SillyTavern.
//   node tools/test-isekaizero.mjs [search term]
import {
    searchIsekaiZeroCharacters,
    getIsekaiZeroCharacter,
    transformIsekaiZeroCard,
    transformFullIsekaiZeroCharacter,
    buildIsekaiZeroV2Card,
    buildIsekaiZeroSearchUrl,
    isekaiZeroHtmlToText,
} from '../modules/services/isekaiZeroApi.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const fetchImpl = (url, init = {}) => fetch(url, { ...init, headers: { ...(init.headers || {}), 'User-Agent': UA } });

let failures = 0;
function check(cond, label) {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
    if (!cond) failures++;
}

const term = process.argv[2] || 'sophia';

// 1. Browse (SFW, trending), page 1 and 2
const p1 = await searchIsekaiZeroCharacters({ sort: 'trending', page: 1, pageSize: 10, nsfw: false, fetchImpl });
const p2 = await searchIsekaiZeroCharacters({ sort: 'trending', page: 2, pageSize: 10, nsfw: false, fetchImpl });
console.log(`browse url: ${buildIsekaiZeroSearchUrl({ sort: 'trending', page: 1, pageSize: 10 })}`);
console.log(`browse: total=${p1.total} page1=${p1.characters.length} hasMore=${p1.hasMore}`);
check(p1.characters.length === 10 && p1.total > 1000, 'browse returns a full page and a large total');
check(p1.hasMore === true, 'hasMore true on page 1');
const ids1 = new Set(p1.characters.map(c => c._id));
check(p2.characters.length > 0 && p2.characters.every(c => !ids1.has(c._id)), 'page 2 has different characters');
check(p1.characters.every(c => !c.nsfw), 'nsfw=false returns no nsfw cards');

// 2. Search
const s = await searchIsekaiZeroCharacters({ search: term, page: 1, pageSize: 10, fetchImpl });
console.log(`search "${term}": total=${s.total} names=${s.characters.map(c => c.name).join(' | ')}`);
check(s.total > 0 && s.total < p1.total, 'search narrows results');
check(s.characters.some(c => c.name.toLowerCase().includes(term.toLowerCase())), 'search hit matches term');

// 3. NSFW toggle
const n = await searchIsekaiZeroCharacters({ sort: 'trending', page: 1, pageSize: 30, nsfw: true, fetchImpl });
const nsfwCards = n.characters.map(transformIsekaiZeroCard).filter(c => c.possibleNsfw);
console.log(`nsfw=true: total=${n.total} flagged-in-first-30=${nsfwCards.length}`);
check(n.total > p1.total, 'nsfw=true widens the catalogue');

// 4. Transform browse card
const card = transformIsekaiZeroCard(p1.characters[0]);
console.log('browse card:', JSON.stringify({ id: card.id, name: card.name, creator: card.creator, image_url: card.image_url, tags: card.tags.slice(0, 5), desc_preview: card.desc_preview.slice(0, 80) }));
check(card.isIsekaiZero && card.service === 'isekaizero' && /^https:\/\/s3\.alterworld\.ai\//.test(card.avatar_url), 'browse transform has service markers and s3 avatar');

// 5. Detail + full transform + V2
const detail = await getIsekaiZeroCharacter(card.id, { fetchImpl });
const full = transformFullIsekaiZeroCharacter(detail);
const v2 = buildIsekaiZeroV2Card(full);
check(full.description.length > full.desc_preview.length, 'detail description is longer than the summary');
check(!/<[a-z][^>]*>/i.test(full.description), 'description is plain text (HTML stripped)');
check(v2.spec === 'chara_card_v2' && v2.data.name && v2.data.extensions.isekaizero.id === card.id, 'V2 card shape');

// 6. A character with example dialogue (scan a few)
let withExample = null;
for (const c of p1.characters.slice(0, 10)) {
    const d = await getIsekaiZeroCharacter(c._id, { fetchImpl });
    if (d.exampleDialogue) { withExample = transformFullIsekaiZeroCharacter(d); break; }
}
check(!!withExample && withExample.mes_example.startsWith('<START>'), 'example dialogue mapped to mes_example');

// 7. HTML stripping unit check
check(isekaiZeroHtmlToText('<div style="x"><h2>Hi &amp; bye</h2><p>a<br>b</p><script>alert(1)</script></div>') === 'Hi & bye\na\nb', 'htmlToText strips tags and scripts');

// 8. Bad id rejected before any request
let rejected = false;
try { await getIsekaiZeroCharacter('../search?x=1', { fetchImpl }); } catch { rejected = true; }
check(rejected, 'invalid id rejected');

const sample = withExample ? buildIsekaiZeroV2Card(withExample) : v2;
const preview = JSON.parse(JSON.stringify(sample));
for (const k of ['description', 'mes_example', 'creator_notes']) {
    if (preview.data[k].length > 300) preview.data[k] = preview.data[k].slice(0, 300) + `... [${sample.data[k].length} chars]`;
}
console.log('\nSample V2 card:\n' + JSON.stringify(preview, null, 2));

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`);
process.exit(failures ? 1 : 0);
