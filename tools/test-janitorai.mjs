// Live smoke test for modules/services/janitorAiApi.js
// Run: node C:/tmp/bbp-janitor/tools/test-janitorai.mjs
//
// janitorai.com answers Node's own fetch (any headers) with 403 "Access Restricted"
// (TLS-fingerprint firewall rule), while curl gets 200. So the test first records
// what native Node fetch gets, then routes janitorai.com requests through curl to
// exercise the real endpoints and the transform code. In SillyTavern the module
// uses plugin -> /proxy -> relays and falls back to the JannyAI mirror.

import { execFile } from 'node:child_process';
import {
    janitorFetchConfig,
    janitorApiState,
    searchJanitorCharacters,
    loadMoreJanitorCharacters,
    transformJanitorCard,
    getJanitorCharacter,
    transformFullJanitorCharacter,
} from '../modules/services/janitorAiApi.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const nativeFetch = globalThis.fetch;

const toasts = [];
globalThis.toastr = {
    info: (msg, title) => toasts.push(`info: ${title}: ${msg}`),
    warning: (msg, title) => toasts.push(`warning: ${title}: ${msg}`),
};

let failures = 0;
const check = (label, ok, extra = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? `  ${extra}` : ''}`);
    if (!ok) failures += 1;
};

// 0. What plain Node gets (this is also what SillyTavern's /proxy and the BotBrowser plugin get).
{
    const r = await nativeFetch('https://janitorai.com/hampter/characters?page=1&sort=popular', { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    const body = await r.text();
    console.log(`INFO  native Node fetch -> ${r.status} ${(body.match(/<title>([^<]*)/) || [, body.slice(0, 40)])[1].trim()}`);
}

function curlFetch(url) {
    return new Promise((resolve, reject) => {
        execFile('curl', ['-s', '-A', UA, '-H', 'Accept: application/json', '-w', '\n%{http_code}', url],
            { maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' },
            (error, stdout) => {
                if (error) return reject(error);
                const cut = stdout.lastIndexOf('\n');
                const status = Number(stdout.slice(cut + 1));
                const body = stdout.slice(0, cut);
                const type = body.trim().startsWith('{') || body.trim().startsWith('[') ? 'application/json' : 'text/html';
                resolve(new Response(body, { status, headers: { 'content-type': type } }));
            });
    });
}

// Route janitorai.com through curl; everything else (JannyAI mirror) uses native fetch.
globalThis.fetch = (url, init = {}) => {
    const href = String(url);
    if (/^https:\/\/janitorai\.com\//.test(href)) return curlFetch(href);
    return nativeFetch(url, init);
};

console.log(`transport: ${janitorFetchConfig.direct ? 'direct route (janitorai.com via curl shim)' : 'browser proxy chain'}`);

// 1. Live browse (page 1, janitorai.com)
const live = await searchJanitorCharacters({ sort: 'popular', nsfw: true });
const liveCards = live.characters.map(transformJanitorCard);
check('live browse page 1 from janitorai.com', live.source === 'janitorai' && liveCards.length > 0,
    `source=${live.source} n=${liveCards.length} total=${live.total}`);
console.log('  first:', liveCards.slice(0, 3).map((c) => `${c.name} [${c.tags.slice(0, 3).join(', ')}] by ${c.creator}`).join(' | '));
check('card shape', liveCards[0].isJanitorAI && liveCards[0].service === 'janitorai' && /^https:\/\/ella\.janitorai\.com\/bot-avatars\//.test(liveCards[0].avatar_url));
check('description is plain text (no tags)', liveCards.every((c) => !/<\/?(p|br|img|span)\b/i.test(c.description)));

// 2. Load more -> JannyAI mirror (janitorai.com 401s anonymous page >= 2)
const more = await loadMoreJanitorCharacters();
check('load more via mirror', more.source === 'jannyai' && more.characters.length > 0,
    `source=${more.source} n=${more.characters.length} mirrorPage=${janitorApiState.mirrorPage} hasMore=${more.hasMore}`);

// 3. Text search -> mirror
const search = await searchJanitorCharacters({ search: 'vampire', sort: 'relevance' });
const searchCards = search.characters.map(transformJanitorCard);
check('text search "vampire" via mirror', search.source === 'jannyai' && searchCards.length > 0,
    `n=${searchCards.length} total=${search.total}; first=${searchCards[0]?.name}`);

// 4. Detail for a live card (definition hidden for anonymous callers)
const liveId = liveCards[0].id;
const bundle = await getJanitorCharacter(liveId);
const full = transformFullJanitorCharacter(bundle);
check('detail from janitorai.com', !!bundle.janitor && bundle.janitor.id === liveId,
    `name=${bundle.janitor?.name} showdefinition=${bundle.janitor?.showdefinition} personality=${bundle.janitor?.personality === null ? 'null' : typeof bundle.janitor?.personality} definitionSource=${bundle.definitionSource}`);

check('hidden definition -> toast + public-only card', bundle.definitionSource !== 'none' || (full.definitionPrivate && toasts.some((t) => t.includes('definition hidden'))),
    `definitionPrivate=${full.definitionPrivate} toast=${JSON.stringify(toasts.at(-1) || '')}`);

// 5. Detail for a mirrored card (mirror definition fallback)
const mirrorId = searchCards[0]?.id;
const mirrorBundle = await getJanitorCharacter(mirrorId, { notify: false });
const mirrorFull = transformFullJanitorCharacter(mirrorBundle);
check('mirrored card detail', !!mirrorBundle.janitor || !!mirrorBundle.janny,
    `janitor=${!!mirrorBundle.janitor} janny=${!!mirrorBundle.janny} definitionSource=${mirrorBundle.definitionSource} descLen=${mirrorFull.description.length} firstMesLen=${mirrorFull.first_mes.length}`);

// 6. V2 card (same shape as import.js buildV2CardData)
const pick = mirrorBundle.definitionSource !== 'none' ? mirrorFull : full;
const v2 = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
        name: pick.name,
        description: pick.description,
        personality: pick.personality,
        scenario: pick.scenario,
        first_mes: pick.first_mes,
        mes_example: pick.mes_example,
        creator_notes: pick.creator_notes,
        system_prompt: '',
        post_history_instructions: '',
        creator: pick.creator,
        character_version: '1.0',
        tags: pick.tags,
        alternate_greetings: pick.alternate_greetings,
        extensions: { talkativeness: '0.5', fav: false, world: '', depth_prompt: { prompt: '', depth: 4 }, janitorai: { id: pick.url.split('/characters/')[1]?.split('_')[0] } },
    },
};
const clip = (s, n = 220) => (s.length > n ? `${s.slice(0, n)}…` : s);
console.log('\nSample V2 card (text fields clipped):');
console.log(JSON.stringify({ ...v2, data: Object.fromEntries(Object.entries(v2.data).map(([k, v]) => [k, typeof v === 'string' ? clip(v) : v])) }, null, 2));
console.log(`definitionSource=${pick.definitionSource} avatar=${pick.avatar_url}`);

// 7. Avatar is fetchable cross-origin (BunnyCDN sends ACAO: *)
const img = await nativeFetch(pick.avatar_url, { headers: { Origin: 'http://127.0.0.1:8000' } });
check('avatar fetch', img.ok && img.headers.get('access-control-allow-origin') === '*', `${img.status} ${img.headers.get('content-type')} acao=${img.headers.get('access-control-allow-origin')}`);

// 8. CORS: janitorai.com API grants no ACAO to a foreign origin (checked with curl, which passes the firewall)
const corsHeaders = await new Promise((resolve) => execFile('curl', ['-s', '-D', '-', '-o', 'NUL', '-A', UA, '-H', 'Origin: http://127.0.0.1:8000',
    'https://janitorai.com/hampter/characters?page=1'], { encoding: 'utf8' }, (_e, out) => resolve(String(out || ''))));
const corsStatus = (corsHeaders.match(/^HTTP\/[\d.]+ (\d+)/m) || [])[1];
const acao = (corsHeaders.match(/^access-control-allow-origin:\s*(.*)$/im) || [])[1];
check('janitorai.com sends no ACAO to foreign origin (browser needs proxy)', corsStatus === '200' && !acao, `status=${corsStatus} acao=${acao || 'none'}`);

// 9. Simulate the SillyTavern runtime: janitorai.com refuses every route (Node fingerprint 403).
globalThis.fetch = nativeFetch;
toasts.length = 0;
const fallback = await searchJanitorCharacters({ sort: 'popular' });
check('live unreachable -> mirror fallback + info toast', fallback.source === 'jannyai' && fallback.characters.length > 0 && toasts.some((t) => t.startsWith('info: JanitorAI')),
    `source=${fallback.source} n=${fallback.characters.length} toast=${JSON.stringify((toasts[0] || '').slice(0, 90))}`);

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`);
process.exitCode = failures ? 1 : 0;
