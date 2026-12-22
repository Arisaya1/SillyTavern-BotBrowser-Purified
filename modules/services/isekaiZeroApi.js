// Isekai Zero (isekaizero.ai) API Module
// Public character search + detail. No auth needed for either.
//
// Endpoints (verified live):
//   GET https://api-global.isekaizero.ai/api/search?type=character&page=1&pageSize=40&nsfw=false&sortType=trending[&searchTerm=...]
//       -> { code, status, data: { totalCount, data: [ { _id, name, cover{url,thumbnailUrl}, descriptionSummary,
//            creatorUsername, _userId, tagSnapshots[{name,type}], nsfw, contentRating, engagement{likeCount,collectCount},
//            createdAt, publishedAt } ] } }
//       page is 1-based, pageSize max 50. nsfw=false returns SFW only; nsfw=true mixes in 18+ cards.
//       sortType: trending | mostLike | publishedAt | createdAt | random | relevance (use with searchTerm)
//   GET https://api-global.isekaizero.ai/api/characters/:id?excludeOwner=true
//       -> { code, status, data: { _id, name, description, descriptionSummary, exampleDialogue, tags[], user{username,_id},
//            cover{url}, nsfw, contentRating, estimatedPromptTokens, engagement, secretMode, ... } }
//
// The API only sends Access-Control-Allow-Origin for https://www.isekaizero.ai, so browser
// requests from SillyTavern go through the extension's proxy chain.
// Characters on Isekai Zero have no greeting/scenario of their own; those live on "storylines".

import { proxiedFetch } from './corsProxy.js';

export const ISEKAIZERO_API_BASE = 'https://api-global.isekaizero.ai/api';
export const ISEKAIZERO_SITE = 'https://www.isekaizero.ai';
export const ISEKAIZERO_PAGE_SIZE = 40;

export const ISEKAIZERO_SORTS = ['trending', 'mostLike', 'publishedAt', 'createdAt', 'random', 'relevance'];

export let isekaiZeroApiState = {
    page: 1,
    hasMore: true,
    isLoading: false,
    lastSearch: '',
    lastSort: 'trending',
    lastNsfw: false,
    total: 0,
};

export function resetIsekaiZeroState() {
    isekaiZeroApiState = {
        page: 1,
        hasMore: true,
        isLoading: false,
        lastSearch: '',
        lastSort: 'trending',
        lastNsfw: false,
        total: 0,
    };
}

/**
 * Map the browser's generic sort option to an Isekai Zero sortType.
 */
export function mapIsekaiZeroSort(sortBy, search = '') {
    if (String(search || '').trim() && (!sortBy || sortBy === 'relevance')) return 'relevance';
    switch (sortBy) {
        case 'date_desc': return 'publishedAt';
        case 'rating_desc':
        case 'likes_desc': return 'mostLike';
        default: return 'trending';
    }
}

async function isekaiZeroGetJson(url, fetchImpl) {
    const response = fetchImpl
        ? await fetchImpl(url, { headers: { Accept: 'application/json' } })
        : await proxiedFetch(url, {
            service: 'isekaizero',
            fetchOptions: { method: 'GET', headers: { Accept: 'application/json' } },
        });

    if (!response.ok) throw new Error(`Isekai Zero API error: ${response.status}`);
    const json = await response.json();
    if (json?.status !== 'success' || !json?.data) {
        throw new Error(`Isekai Zero API error: ${json?.message || 'unexpected response'}`);
    }
    return json.data;
}

/**
 * Build the search URL (pure; exported for tests).
 */
export function buildIsekaiZeroSearchUrl({ search = '', sort = 'trending', page = 1, pageSize = ISEKAIZERO_PAGE_SIZE, nsfw = false } = {}) {
    const term = String(search || '').trim();
    const sortType = ISEKAIZERO_SORTS.includes(sort) ? sort : 'trending';
    const params = new URLSearchParams({
        type: 'character',
        page: String(Math.max(1, Number(page) || 1)),
        pageSize: String(Math.min(50, Math.max(1, Number(pageSize) || ISEKAIZERO_PAGE_SIZE))),
        nsfw: nsfw ? 'true' : 'false',
        sortType: term ? (sortType === 'trending' ? 'relevance' : sortType) : (sortType === 'relevance' ? 'trending' : sortType),
    });
    if (term) params.set('searchTerm', term);
    return `${ISEKAIZERO_API_BASE}/search?${params.toString()}`;
}

/**
 * Browse/search public Isekai Zero characters.
 * @returns {Promise<{characters: object[], hasMore: boolean, total: number, page: number}>}
 */
export async function searchIsekaiZeroCharacters(options = {}) {
    const { page = 1, pageSize = ISEKAIZERO_PAGE_SIZE, fetchImpl = null } = options;
    const data = await isekaiZeroGetJson(buildIsekaiZeroSearchUrl(options), fetchImpl);
    const characters = Array.isArray(data.data) ? data.data.filter(c => c?.type === undefined || c.type === 'character') : [];
    const total = Number(data.totalCount) || 0;
    return {
        characters,
        total,
        page,
        hasMore: characters.length > 0 && page * pageSize < total,
    };
}

/**
 * Fetch full character detail (description, example dialogue, tags, creator).
 */
export async function getIsekaiZeroCharacter(characterId, options = {}) {
    const id = String(characterId || '').trim();
    if (!/^[a-f0-9]{24}$/i.test(id)) throw new Error('Invalid Isekai Zero character id');
    return await isekaiZeroGetJson(`${ISEKAIZERO_API_BASE}/characters/${id}?excludeOwner=true`, options.fetchImpl || null);
}

const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/**
 * Convert creator-authored HTML (some descriptions are styled <div> blocks) to plain text.
 * Output is plain text only; it is never meant to be inserted as HTML.
 */
export function isekaiZeroHtmlToText(value) {
    let text = String(value || '').replace(/\r/g, '');
    if (!/<[a-z!/][^>]*>/i.test(text)) return text.trim();
    text = text
        .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|h[1-6]|li|tr|section|article|blockquote)>/gi, '\n')
        .replace(/<li[^>]*>/gi, '- ')
        .replace(/<[^>]+>/g, '')
        .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+|#39);/gi, (m, ent) => {
            const key = ent.toLowerCase();
            if (HTML_ENTITIES[key] !== undefined) return HTML_ENTITIES[key];
            if (key.startsWith('#x')) return String.fromCodePoint(parseInt(key.slice(2), 16) || 32);
            if (key.startsWith('#')) return String.fromCodePoint(parseInt(key.slice(1), 10) || 32);
            return m;
        });
    return text
        .split('\n')
        .map(line => line.replace(/[ \t]+/g, ' ').trim())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function getTagNames(char) {
    const source = Array.isArray(char?.tags) && char.tags.length ? char.tags : (char?.tagSnapshots || []);
    const names = source.map(t => (typeof t === 'string' ? t : t?.name)).filter(Boolean).map(s => String(s).trim());
    return [...new Set(names)];
}

function isIsekaiZeroNsfw(char) {
    const rating = String(char?.contentRating || '').toLowerCase();
    return !!char?.nsfw || rating === '18+' || rating === 'nsfw';
}

function formatExampleDialogue(value) {
    const text = isekaiZeroHtmlToText(value);
    if (!text) return '';
    if (/<START>/i.test(text) || /^\s*\{\{char\}\}\s*:/im.test(text)) return text;
    return `<START>\n{{char}}: ${text}`;
}

/**
 * Transform a search hit to the Bot Browser card shape.
 */
export function transformIsekaiZeroCard(char) {
    const likeCount = Number(char?.engagement?.likeCount || 0) || 0;
    const collectCount = Number(char?.engagement?.collectCount || 0) || 0;
    const tokenCount = Number(char?.estimatedPromptTokens || 0) || 0;
    const summary = isekaiZeroHtmlToText(char?.descriptionSummary || '');
    const id = String(char?._id || '');
    return {
        id,
        name: String(char?.name || 'Unnamed').trim() || 'Unnamed',
        creator: char?.creatorUsername || char?.user?.username || 'Unknown',
        avatar_url: char?.cover?.url || char?.cover?.thumbnailUrl || '',
        image_url: char?.cover?.thumbnailUrl || char?.cover?.url || '',
        tags: getTagNames(char),
        description: summary,
        desc_preview: summary,
        desc_search: summary,
        first_mes: '',
        first_message: '',
        mes_example: '',
        scenario: '',
        created_at: char?.publishedAt || char?.createdAt || '',
        possibleNsfw: isIsekaiZeroNsfw(char),
        contentRating: char?.contentRating || '',
        tokenCount,
        token_count: tokenCount,
        likeCount,
        favoriteCount: collectCount,
        favorite_count: collectCount,
        ratingScore: likeCount,
        url: id ? `${ISEKAIZERO_SITE}/characters/${id}` : '',
        _creatorId: char?._userId || char?.user?._id || '',
        service: 'isekaizero',
        sourceService: 'isekaizero',
        isIsekaiZero: true,
        isLiveApi: true,
    };
}

/**
 * Transform full character detail for the detail view and V2 import.
 */
export function transformFullIsekaiZeroCharacter(char) {
    const base = transformIsekaiZeroCard(char);
    const description = isekaiZeroHtmlToText(char?.description || '') || base.description;
    const creator = char?.user?.username || char?.creatorUsername || base.creator;
    const creatorNotes = [
        base.desc_preview,
        base.url ? `Source: ${base.url}` : '',
        creator && creator !== 'Unknown' ? `Creator: @${creator}` : '',
        char?.contentRating ? `Content rating: ${char.contentRating}` : '',
    ].filter(Boolean).join('\n');

    return {
        ...base,
        name: String(char?.name || base.name).trim(),
        creator,
        description,
        website_description: base.desc_preview,
        personality: '',
        scenario: '',
        first_mes: '',
        first_message: '',
        alternate_greetings: [],
        mes_example: formatExampleDialogue(char?.exampleDialogue || ''),
        creator_notes: creatorNotes,
        system_prompt: '',
        tags: getTagNames(char),
        character_version: char?.version ? String(char.version) : '1.0',
    };
}

/**
 * Build a SillyTavern V2 card object from a full transform (pure; mirrors import.js buildV2CardData).
 */
export function buildIsekaiZeroV2Card(full) {
    return {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: full.name || '',
            description: full.description || '',
            personality: full.personality || '',
            scenario: full.scenario || '',
            first_mes: full.first_mes || '',
            mes_example: full.mes_example || '',
            creator_notes: full.creator_notes || '',
            system_prompt: full.system_prompt || '',
            post_history_instructions: '',
            creator: full.creator || '',
            character_version: full.character_version || '1.0',
            tags: full.tags || [],
            alternate_greetings: full.alternate_greetings || [],
            extensions: {
                talkativeness: '0.5',
                fav: false,
                world: '',
                depth_prompt: { prompt: '', depth: 4 },
                isekaizero: { id: full.id },
            },
        },
    };
}
