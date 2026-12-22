// JanitorAI (janitorai.com) API Module
//
// Live endpoints (anonymous, verified 2026-12):
//   GET https://janitorai.com/hampter/characters?page=1&sort=popular|latest|trending|trending24|created|relevance|random
//       [&mode=all|sfw][&tag_id[]=N][&custom_tags[]=name]
//       -> { data: [...34 chars], page, size, total, filtered_total, pagination_limit }
//       Anonymous callers only get page 1. `search=` and page >= 2 return
//       401 "Sign in to search and browse more characters."
//   GET https://janitorai.com/hampter/characters/{uuid}
//       -> public profile (name, chat_name, description HTML, tags, custom_tags,
//          avatar, creator_*, stats, showdefinition, token_counts). Anonymous
//          callers get personality/scenario/first_message/example_dialogs = null
//          even when showdefinition is true.
//   Avatars: https://ella.janitorai.com/bot-avatars/{avatar} (BunnyCDN, ACAO: *)
//
// The API sits behind Cloudflare plus a JanitorAI firewall rule:
//   - no Access-Control-Allow-Origin for foreign origins, so a browser on the
//     SillyTavern origin cannot read it directly ("Failed to fetch");
//   - Node's TLS fingerprint gets 403 "Access Restricted" whatever the headers,
//     which also covers SillyTavern's /proxy and the BotBrowser server plugin;
//     curl (Schannel), Python urllib and desktop Chrome get 200; HeadlessChrome is blocked.
// We still try plugin -> SillyTavern /proxy -> public relays (rules change), then
// back off for 10 minutes and serve browse/search from the JannyAI mirror,
// which indexes the same character UUIDs and avatar file names. Hidden or
// login-only definitions also come from the mirror.

import { PROXY_TYPES, proxiedFetch } from './corsProxy.js';
import { searchJannyCharacters, fetchJannyCharacterDetails, transformFullJannyCharacter } from './jannyApi.js';

const JANITOR_ORIGIN = 'https://janitorai.com';
const JANITOR_API = `${JANITOR_ORIGIN}/hampter`;
const JANITOR_AVATAR_BASE = 'https://ella.janitorai.com/bot-avatars/';
export const JANITOR_ICON_URL = 'https://ella.janitorai.com/hotlink-ok/favicon-32x32.png';

// Tag ids from GET /hampter/tags (emoji prefix removed). The JannyAI mirror uses the same ids.
export const JANITOR_TAGS = {
    1: 'Male', 2: 'Female', 3: 'Non-binary', 5: 'OC', 6: 'Fictional', 8: 'Game', 9: 'Anime',
    10: 'Historical', 11: 'Royalty', 12: 'Detective', 13: 'Hero', 14: 'Villain', 15: 'Magical',
    16: 'Non-human', 17: 'Monster', 18: 'Monster Girl', 19: 'Alien', 20: 'Robot', 21: 'Politics',
    22: 'Vampire', 23: 'Giant', 24: 'OpenAI', 25: 'Elf', 26: 'Multiple', 28: 'Dominant',
    29: 'Submissive', 30: 'Scenario', 31: 'Pokemon', 32: 'Assistant', 34: 'Non-English',
    36: 'Philosophy', 38: 'RPG', 39: 'Religion', 41: 'Books', 42: 'AnyPOV', 43: 'Angst',
    44: 'Demi-Human', 45: 'Enemies to Lovers', 46: 'Smut', 47: 'MLM', 48: 'WLW', 49: 'Dead Dove',
    50: 'Fluff', 51: 'Horror', 52: 'Comedy', 53: 'Furry', 54: 'FemPov', 55: 'MalePov',
    56: 'Switch', 57: 'Trans', 59: 'The Beginning', 60: 'Sci-Fi', 61: 'Music Mania',
};

const LIVE_SORTS = new Set(['latest', 'popular', 'trending', 'trending24', 'created', 'relevance', 'random']);
const PUBLIC_RELAY_CHAIN = [PROXY_TYPES.CORS_EU_ORG, PROXY_TYPES.CORSPROXY_IO, PROXY_TYPES.CORS_LOL, PROXY_TYPES.PUTER];
const IS_BROWSER = typeof window !== 'undefined' && typeof document !== 'undefined';

// Direct fetch is CORS-blocked in a browser but works from Node (tests, plugin side).
export const janitorFetchConfig = { direct: !IS_BROWSER };

export let janitorApiState = makeInitialState();

function makeInitialState() {
    return {
        // 'live' = page 1 came from janitorai.com, 'mirror' = JannyAI search pages
        mode: 'live',
        mirrorPage: 0,
        hasMore: true,
        isLoading: false,
        total: 0,
        lastSearch: '',
        lastSort: 'relevance',
        lastNsfw: true,
        seenIds: new Set(),
    };
}

export function resetJanitorState() {
    janitorApiState = makeInitialState();
}

class JanitorHttpError extends Error {
    constructor(status, message) {
        super(message || `JanitorAI API error: ${status}`);
        this.name = 'JanitorHttpError';
        this.status = status;
    }
}

let preferredRoute = null;

async function readJson(response, url) {
    if (!response.ok) {
        const body = await response.text().catch(() => '');
        let message = '';
        try { message = JSON.parse(body)?.message || ''; } catch { /* not JSON */ }
        throw new JanitorHttpError(response.status, `JanitorAI ${response.status}${message ? `: ${message}` : ''} (${url})`);
    }
    const text = await response.text();
    try {
        return JSON.parse(text);
    } catch {
        // Cloudflare challenge pages come back as HTML with 200/403.
        throw new JanitorHttpError(response.status, `JanitorAI returned non-JSON (likely a Cloudflare challenge) for ${url}`);
    }
}

async function fetchViaSillyTavernProxy(url) {
    if (!IS_BROWSER) throw new Error('SillyTavern /proxy is only reachable from the browser');
    const response = await fetch(`/proxy/${encodeURIComponent(url)}`, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
    });
    const type = response.headers.get('content-type') || '';
    if (!type.includes('json')) {
        const text = await response.text().catch(() => '');
        if (/CORS proxy is disabled/i.test(text)) throw new Error('SillyTavern CORS proxy is disabled (enableCorsProxy: false)');
        throw new Error(`SillyTavern /proxy returned ${response.status} ${type || 'unknown type'}`);
    }
    return response;
}

const ROUTES = {
    direct: (url) => fetch(url, { headers: { Accept: 'application/json' } }),
    plugin: (url) => proxiedFetch(url, {
        service: 'janitorai',
        proxyChain: [PROXY_TYPES.PLUGIN],
        fetchOptions: { method: 'GET', headers: { Accept: 'application/json' } },
        timeoutMs: 15000,
    }),
    st_proxy: fetchViaSillyTavernProxy,
    relays: (url) => proxiedFetch(url, {
        service: 'janitorai',
        proxyChain: PUBLIC_RELAY_CHAIN,
        fetchOptions: { method: 'GET', headers: { Accept: 'application/json' } },
        timeoutMs: 15000,
    }),
};

function routeOrder() {
    const order = janitorFetchConfig.direct ? ['direct'] : ['plugin', 'st_proxy', 'relays'];
    if (preferredRoute && order.includes(preferredRoute)) {
        return [preferredRoute, ...order.filter((r) => r !== preferredRoute)];
    }
    return order;
}

// After every route fails, skip janitorai.com for a while and serve from the mirror.
const UNREACHABLE_BACKOFF_MS = 10 * 60 * 1000;
let unreachableUntil = 0;
let unreachableToastShown = false;

export function isJanitorLiveReachable() {
    return Date.now() >= unreachableUntil;
}

function notifyUnreachable(detail) {
    if (unreachableToastShown) return;
    unreachableToastShown = true;
    globalThis.toastr?.info?.(
        'janitorai.com refused every proxy route (its firewall blocks server-side fetches, and the browser cannot call it cross-origin). Showing JanitorAI characters through the JannyAI mirror instead.',
        'JanitorAI',
        { timeOut: 7000 },
    );
    console.warn('[Bot Browser] JanitorAI live API unreachable:', detail);
}

/**
 * GET a janitorai.com JSON endpoint through the first transport that works.
 * Upstream 401/404 are final and are not retried on other routes.
 */
async function janitorGetJson(url) {
    if (!isJanitorLiveReachable()) {
        throw new Error('JanitorAI live API marked unreachable for this session');
    }
    const errors = [];
    for (const route of routeOrder()) {
        try {
            const response = await ROUTES[route](url);
            const data = await readJson(response, url);
            preferredRoute = route;
            return data;
        } catch (error) {
            if (error instanceof JanitorHttpError && (error.status === 401 || error.status === 404)) {
                throw error;
            }
            errors.push(`${route}: ${error?.message || error}`);
        }
    }
    const detail = errors.join('; ');
    unreachableUntil = Date.now() + UNREACHABLE_BACKOFF_MS;
    notifyUnreachable(detail);
    throw new Error(`JanitorAI unreachable. ${detail}`);
}

// ---------------------------------------------------------------- text helpers

function decodeEntities(text) {
    return String(text || '')
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => safeFromCodePoint(parseInt(dec, 10)))
        .replace(/&nbsp;/g, ' ')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

function safeFromCodePoint(code) {
    try { return String.fromCodePoint(code); } catch { return ''; }
}

/**
 * Convert JanitorAI's rich HTML (TipTap output) into plain text with markdown images.
 * The result is plain text; UI code must still escape it before inserting into HTML.
 */
export function janitorHtmlToText(html) {
    const source = String(html || '');
    if (!source) return '';
    return decodeEntities(source
        .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<img\b[^>]*?\bsrc\s*=\s*["'](https?:\/\/[^"'\s]+)["'][^>]*>/gi, '\n![]($1)\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<li\b[^>]*>/gi, '- ')
        .replace(/<\/(p|div|h[1-6]|li|blockquote|ul|ol|tr)>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/<[a-z\/!][^>]*$/i, '')) // list payloads can end mid-tag
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function extractImageUrls(html) {
    const urls = [];
    const re = /<img\b[^>]*?\bsrc\s*=\s*["'](https?:\/\/[^"'\s]+)["']/gi;
    let match;
    while ((match = re.exec(String(html || ''))) !== null) {
        if (!urls.includes(match[1])) urls.push(match[1]);
    }
    return urls;
}

function slugify(value, fallback = 'character') {
    return String(value || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .substring(0, 60) || fallback;
}

function cleanTagName(name) {
    return String(name || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
}

function collectTags(char) {
    const tags = [];
    const push = (name) => {
        const clean = cleanTagName(name);
        if (clean && !tags.some((t) => t.toLowerCase() === clean.toLowerCase())) tags.push(clean);
    };
    if (char?.is_nsfw || char?.isNsfw) push('NSFW');
    for (const tag of Array.isArray(char?.tags) ? char.tags : []) {
        push(typeof tag === 'string' ? tag : tag?.name || JANITOR_TAGS[tag?.id]);
    }
    for (const id of Array.isArray(char?.tagIds) ? char.tagIds : []) push(JANITOR_TAGS[id] || '');
    for (const tag of Array.isArray(char?.custom_tags) ? char.custom_tags : []) push(tag);
    return tags;
}

export function getJanitorAvatarUrl(avatar) {
    const value = String(avatar || '').trim();
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) return value;
    return `${JANITOR_AVATAR_BASE}${value}`;
}

export function getJanitorCharacterUrl(id, name) {
    return id ? `${JANITOR_ORIGIN}/characters/${id}_character-${slugify(name)}` : '';
}

export function getJanitorCreatorUrl(creatorId, creatorName) {
    return creatorId ? `${JANITOR_ORIGIN}/profiles/${creatorId}_profile-of-${slugify(creatorName, 'creator')}` : '';
}

function mapLiveSort(sortBy) {
    // Bot Browser's default 'relevance' means "best first"; without a query that is 'popular'.
    if (sortBy !== 'relevance' && LIVE_SORTS.has(sortBy)) return sortBy;
    switch (sortBy) {
        case 'date_desc': return 'latest';
        case 'trending': return 'trending';
        case 'random': return 'random';
        default: return 'popular';
    }
}

function mapMirrorSort(sortBy, hasQuery) {
    switch (sortBy) {
        case 'date_desc':
        case 'latest':
        case 'created': return 'createdAtStamp:desc';
        case 'date_asc': return 'createdAtStamp:asc';
        case 'tokens_desc': return 'totalToken:desc';
        case 'tokens_asc': return 'totalToken:asc';
        default: return hasQuery ? null : 'createdAtStamp:desc';
    }
}

// ---------------------------------------------------------------- search

async function searchLive({ sort, nsfw, tagIds, customTags }) {
    const params = new URLSearchParams({ page: '1', sort: mapLiveSort(sort) });
    params.set('mode', nsfw ? 'all' : 'sfw');
    for (const id of tagIds || []) params.append('tag_id[]', String(id));
    for (const tag of customTags || []) params.append('custom_tags[]', String(tag));
    const data = await janitorGetJson(`${JANITOR_API}/characters?${params}`);
    const characters = Array.isArray(data?.data) ? data.data : [];
    return { characters, total: Number(data?.total || characters.length), source: 'janitorai' };
}

async function searchMirror({ search, page, sort, nsfw, tagIds }) {
    const result = await searchJannyCharacters({
        search,
        page,
        limit: 40,
        sort: mapMirrorSort(sort, !!search),
        nsfw,
        tagIds: tagIds || [],
    });
    const block = result?.results?.[0] || {};
    const hits = Array.isArray(block.hits) ? block.hits : [];
    const total = Number(block.totalHits || block.estimatedTotalHits || hits.length);
    const totalPages = Number(block.totalPages || 0);
    return {
        characters: hits.map((hit) => ({ ...hit, _janitorVia: 'jannyai' })),
        total,
        hasMore: totalPages ? page < totalPages : hits.length > 0,
        source: 'jannyai',
    };
}

/**
 * Search JanitorAI characters.
 * Page 1 without a text query comes live from janitorai.com. Text search and
 * further pages need a JanitorAI login, so they are served by the JannyAI mirror
 * (same UUIDs). Updates janitorApiState for "Load More".
 */
export async function searchJanitorCharacters(options = {}) {
    const {
        search = '',
        sort = 'relevance',
        nsfw = true,
        tagIds = [],
        customTags = [],
        loadMore = false,
    } = options;
    const query = String(search || '').trim();

    janitorApiState.isLoading = true;
    try {
        if (!loadMore) {
            resetJanitorState();
            janitorApiState.isLoading = true;
            janitorApiState.lastSearch = query;
            janitorApiState.lastSort = sort;
            janitorApiState.lastNsfw = nsfw;
        }

        let result = null;
        if (!loadMore && !query) {
            try {
                result = await searchLive({ sort, nsfw, tagIds, customTags });
                janitorApiState.mode = 'live';
                janitorApiState.hasMore = true; // more pages come from the mirror
            } catch (error) {
                console.warn('[Bot Browser] JanitorAI live browse failed, using JannyAI mirror:', error?.message || error);
            }
        }

        if (!result) {
            janitorApiState.mode = 'mirror';
            janitorApiState.mirrorPage += 1;
            result = await searchMirror({ search: query, page: janitorApiState.mirrorPage, sort, nsfw, tagIds });
            janitorApiState.hasMore = result.hasMore;
        }

        const fresh = result.characters.filter((char) => {
            const id = String(char?.id || '');
            if (!id || janitorApiState.seenIds.has(id)) return false;
            janitorApiState.seenIds.add(id);
            return true;
        });
        janitorApiState.total = Math.max(janitorApiState.total, result.total || 0);

        return {
            characters: fresh,
            total: janitorApiState.total,
            hasMore: janitorApiState.hasMore,
            source: result.source,
        };
    } finally {
        janitorApiState.isLoading = false;
    }
}

export function loadMoreJanitorCharacters(options = {}) {
    return searchJanitorCharacters({
        search: janitorApiState.lastSearch,
        sort: janitorApiState.lastSort,
        nsfw: janitorApiState.lastNsfw,
        ...options,
        loadMore: true,
    });
}

/**
 * Transform a JanitorAI list item (or JannyAI mirror hit) into a Bot Browser card.
 */
export function transformJanitorCard(char) {
    const viaMirror = char?._janitorVia === 'jannyai';
    const name = String(char?.name || 'Unnamed').trim();
    const rawDescription = String(char?.description || '');
    const description = janitorHtmlToText(rawDescription);
    const creatorName = String(char?.creator_name || char?.creatorName || char?.creatorUsername || '').trim();
    const creatorId = String(char?.creator_id || char?.creatorId || '').trim();
    const avatarUrl = getJanitorAvatarUrl(char?.avatar);
    const stats = char?.stats || {};

    return {
        id: String(char?.id || ''),
        name,
        creator: creatorName,
        avatar_url: avatarUrl,
        image_url: avatarUrl,
        tags: collectTags(char),
        description,
        website_description: description,
        desc_preview: description.substring(0, 150),
        desc_search: `${name} ${description}`,
        first_mes: '',
        first_message: '',
        created_at: char?.first_published_at || char?.created_at || char?.createdAt || '',
        updated_at: char?.updated_at || '',
        possibleNsfw: !!(char?.is_nsfw || char?.isNsfw),
        chatCount: Number(stats.chat || stats.chatCount || 0),
        messageCount: Number(stats.message || stats.messageCount || 0),
        totalToken: Number(char?.total_tokens || char?.totalToken || 0),
        showdefinition: char?.showdefinition,
        creatorId,
        creatorName,
        creatorUrl: getJanitorCreatorUrl(creatorId, creatorName),
        url: getJanitorCharacterUrl(char?.id, name),
        _janitorVia: viaMirror ? 'jannyai' : 'janitorai',
        service: 'janitorai',
        sourceService: 'janitorai',
        isJanitorAI: true,
        isLiveApi: true,
    };
}

// ---------------------------------------------------------------- detail

function hasDefinition(record) {
    if (!record) return false;
    const fields = [
        record.personality, record.scenario, record.first_message, record.firstMessage,
        record.example_dialogs, record.exampleDialogs,
    ];
    if (fields.some((v) => String(v || '').trim().length > 0)) return true;
    return Array.isArray(record.first_messages) && record.first_messages.some((m) => String(m || '').trim());
}

const privateDefinitionToasts = new Set();

function notifyPrivateDefinition(id, name) {
    if (privateDefinitionToasts.has(id)) return;
    privateDefinitionToasts.add(id);
    const toast = globalThis.toastr;
    if (toast?.warning) {
        toast.warning(
            `${name || 'This character'}'s definition is private on JanitorAI and not in the JannyAI mirror. Only the public profile will be imported.`,
            'JanitorAI definition hidden',
            { timeOut: 6000 },
        );
    }
}

/**
 * Fetch everything we can get for one JanitorAI character.
 * Returns a raw bundle for transformFullJanitorCharacter():
 *   { janitor, janny, definitionSource: 'janitorai'|'jannyai'|'none' }
 */
export async function getJanitorCharacter(id, options = {}) {
    const characterId = String(id || '').trim();
    if (!characterId) throw new Error('JanitorAI character id is required');

    let janitor = null;
    let liveError = null;
    try {
        janitor = await janitorGetJson(`${JANITOR_API}/characters/${encodeURIComponent(characterId)}`);
    } catch (error) {
        liveError = error;
        console.warn('[Bot Browser] JanitorAI detail failed:', error?.message || error);
    }

    if (janitor && hasDefinition(janitor)) {
        return { janitor, janny: null, definitionSource: 'janitorai' };
    }

    let janny = null;
    if (options.mirror !== false) {
        try {
            const name = janitor?.name || options.name || '';
            const details = await fetchJannyCharacterDetails(characterId, '', name);
            const character = details?.character || details;
            if (character && String(character.id || characterId) === characterId) {
                janny = details;
            }
        } catch (error) {
            console.warn('[Bot Browser] JannyAI mirror lookup failed:', error?.message || error);
        }
    }

    if (!janitor && !janny) {
        if (options.notify !== false && liveError?.status !== 404) {
            globalThis.toastr?.warning?.(
                'Could not reach JanitorAI or the JannyAI mirror for this definition. Only the public card info is available.',
                'JanitorAI',
                { timeOut: 6000 },
            );
        }
        throw liveError || new Error('JanitorAI character not found');
    }

    const jannyHasDefinition = !!janny && hasDefinition(janny.character || janny);
    if (!jannyHasDefinition && options.notify !== false) {
        notifyPrivateDefinition(characterId, janitor?.name || janny?.character?.name);
    }

    return { janitor, janny, definitionSource: jannyHasDefinition ? 'jannyai' : 'none' };
}

function joinGreetings(record) {
    const list = Array.isArray(record?.first_messages)
        ? record.first_messages.map((m) => String(m || '').trim()).filter(Boolean)
        : [];
    const first = String(record?.first_message || '').trim() || list[0] || '';
    const alternates = list.filter((m) => m !== first);
    return { first, alternates };
}

/**
 * Transform the bundle from getJanitorCharacter() into card fields for the
 * detail modal and buildV2CardData(). All text is plain text, not HTML.
 */
export function transformFullJanitorCharacter(bundle) {
    const janitor = bundle?.janitor || (bundle?.id && !bundle?.janny ? bundle : null);
    const jannyFull = bundle?.janny ? transformFullJannyCharacter(bundle.janny) : null;
    const source = bundle?.definitionSource || (hasDefinition(janitor) ? 'janitorai' : 'none');

    const id = String(janitor?.id || bundle?.janny?.character?.id || '');
    const name = String(janitor?.name || jannyFull?.name || 'Unnamed').trim();
    const rawDescription = String(janitor?.description || bundle?.janny?.character?.description || '');
    const publicDescription = janitorHtmlToText(rawDescription);
    const creatorName = String(janitor?.creator_name || jannyFull?.creator || '').trim();
    const creatorId = String(janitor?.creator_id || bundle?.janny?.character?.creatorId || '');
    const characterUrl = getJanitorCharacterUrl(id, name);

    let description = '';
    let scenario = '';
    let firstMessage = '';
    let exampleDialogs = '';
    let alternateGreetings = [];

    if (source === 'janitorai') {
        const greetings = joinGreetings(janitor);
        description = String(janitor.personality || '').trim();
        scenario = String(janitor.scenario || '').trim();
        firstMessage = greetings.first;
        alternateGreetings = greetings.alternates;
        exampleDialogs = String(janitor.example_dialogs || '').trim();
    } else if (source === 'jannyai' && jannyFull) {
        description = jannyFull.description || '';
        scenario = jannyFull.scenario || '';
        firstMessage = jannyFull.first_message || '';
        exampleDialogs = jannyFull.mes_example || '';
        alternateGreetings = jannyFull.alternate_greetings || [];
    } else {
        // Definition is private: keep the public profile so the card is still usable.
        description = publicDescription;
    }

    const stats = janitor?.stats || {};
    const tokenCounts = janitor?.token_counts || {};
    const creatorNotes = [
        publicDescription,
        '',
        '---',
        `Imported from JanitorAI${characterUrl ? `: ${characterUrl}` : ''}`,
        creatorName ? `Creator: ${creatorName}` : '',
        source === 'jannyai' ? 'Definition source: JannyAI mirror (hidden or login-only on JanitorAI).' : '',
        source === 'none' ? 'Definition is private on JanitorAI; this card only contains the public description.' : '',
        stats.chat ? `Chats: ${Number(stats.chat).toLocaleString()}` : '',
        stats.message ? `Messages: ${Number(stats.message).toLocaleString()}` : '',
        tokenCounts.total_tokens ? `Tokens: ${tokenCounts.total_tokens}` : '',
    ].filter((line, index) => index < 3 || line).join('\n').trim();

    const galleryImages = [getJanitorAvatarUrl(janitor?.avatar), ...extractImageUrls(rawDescription)]
        .filter(Boolean)
        .filter((url, i, all) => all.indexOf(url) === i);

    return {
        name,
        description,
        personality: '',
        scenario,
        first_mes: firstMessage,
        first_message: firstMessage,
        mes_example: exampleDialogs,
        alternate_greetings: alternateGreetings,
        creator_notes: creatorNotes,
        website_description: publicDescription,
        desc_preview: publicDescription.substring(0, 150),
        system_prompt: '',
        post_history_instructions: '',
        tags: collectTags(janitor || bundle?.janny?.character || {}),
        creator: creatorName,
        character_version: '1.0',
        avatar_url: getJanitorAvatarUrl(janitor?.avatar || bundle?.janny?.character?.avatar),
        gallery_images: galleryImages,
        creatorUrl: getJanitorCreatorUrl(creatorId, creatorName),
        url: characterUrl,
        definitionSource: source,
        definitionPrivate: source === 'none',
        possibleNsfw: !!janitor?.is_nsfw,
    };
}
