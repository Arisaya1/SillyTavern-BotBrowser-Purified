// Extra media handling for imported character cards.
//
// "Extra media" = anything in a card's text fields that pulls in styling or
// remote content: <style> blocks, style="" attributes, <img>, CSS url(...),
// <audio>/<video>/<source>/<iframe>/<embed>/<object>, markdown images, plus
// source gallery images (e.g. the Chub gallery).
//
// Per card the user chooses to keep or drop it:
//  - drop: the media markup is stripped from the text fields, plain text and
//    ordinary formatting (<p>, <br>, <b>, <i>, markdown) stay as they are;
//  - keep: the markup stays, and every remote image (inline + gallery) is
//    downloaded into SillyTavern's per-character gallery (/user/images/<name>/)
//    and the text is rewritten to the local copy, so the card keeps working
//    offline and with "Forbid external media" on.
//
// Both UIs use this module: Classic imports call processCharacterFile() from
// import.js, the Standalone bundle (browser.html) calls window.BotBrowserMedia
// (installed by index.js) right before it posts the card to SillyTavern.

import { extension_settings } from '/scripts/extensions.js';
import { saveSettingsDebounced, getRequestHeaders } from '/script.js';
import { proxiedFetch, PROXY_TYPES } from './corsProxy.js';
import { fetchGalleryImages } from './chubAccount.js';

const SETTINGS_KEY = 'BotBrowser';
const MAX_SAVED_CHOICES = 2000;

export const MEDIA_LIMITS = Object.freeze({
    maxImages: 30,
    maxBytes: 10 * 1024 * 1024,
    timeoutMs: 15000,
    concurrency: 4,
});

// Card text fields that are scanned / rewritten.
const TEXT_FIELDS = ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes'];
const ARRAY_FIELDS = ['alternate_greetings', 'group_only_greetings'];

// Aliases used by the various source transforms (raw browse/detail objects).
const DETECT_TEXT_ALIASES = [
    'description', 'personality', 'scenario',
    'first_mes', 'first_message', 'firstMessage', 'greeting',
    'mes_example', 'example_messages', 'exampleMessage', 'exampleMessages',
    'creator_notes', 'creatorNotes', 'website_description', 'websiteDescription',
];
const DETECT_ARRAY_ALIASES = ['alternate_greetings', 'alternateGreetings', 'group_only_greetings'];
// Same list the Standalone bundle uses for gallery media, plus Classic's Chub gallery and expressions.
const GALLERY_FIELDS = ['_galleryImages', 'gallery_images', 'galleryImages', 'gallery', 'gallery_media', 'galleryMedia', 'images', 'media', 'portraits', 'expressions', 'expression_images'];

// Format names accepted by POST /api/images/upload (SillyTavern MEDIA_EXTENSIONS, images only).
const MIME_TO_FORMAT = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/pjpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/bmp': 'bmp',
    'image/x-ms-bmp': 'bmp',
};
const EXT_TO_FORMAT = { png: 'png', jpg: 'jpg', jpeg: 'jpg', jfif: 'jpg', webp: 'webp', gif: 'gif', bmp: 'bmp' };
// Gallery entries may also be animated clips (the Standalone view already kept those).
const GALLERY_VIDEO_FORMATS = { 'video/mp4': 'mp4', 'video/webm': 'webm', mp4: 'mp4', webm: 'webm' };
const NON_IMAGE_EXT = /\.(?:woff2?|ttf|otf|eot|css|js|mp3|ogg|wav|flac|m4a|mp4|webm|mov|svg)(?:[?#]|$)/i;
const NON_GALLERY_EXT = /\.(?:woff2?|ttf|otf|eot|css|js|html?)(?:[?#]|$)/i;
const FONT_HOSTS = /^(?:https?:)?\/\/fonts\.(?:googleapis|gstatic)\.com\//i;

// ---------------------------------------------------------------- settings

function getSettings() {
    if (!extension_settings[SETTINGS_KEY]) extension_settings[SETTINGS_KEY] = {};
    const s = extension_settings[SETTINGS_KEY];
    if (typeof s.importExtraMediaDefault !== 'boolean') s.importExtraMediaDefault = true;
    if (!s.extraMediaChoices || typeof s.extraMediaChoices !== 'object' || Array.isArray(s.extraMediaChoices)) {
        s.extraMediaChoices = {};
    }
    return s;
}

export function getMediaDefault() {
    return getSettings().importExtraMediaDefault;
}

export function setMediaDefault(value) {
    getSettings().importExtraMediaDefault = !!value;
    saveSettingsDebounced();
}

/** Stable per-card key: "<service>:<id>". */
export function getCardMediaKey(card) {
    if (!card || typeof card !== 'object') return '';
    const service = String(card.service || card.sourceService || card.browserSourceId || card.sourceId || card.source || 'card')
        .trim().toLowerCase();
    const id = card.fullPath || card.id || card._id || card.uuid || card.slug || card.name || '';
    if (!id) return '';
    return `${service}:${String(id).trim()}`.slice(0, 300);
}

/** Saved per-card choice, or the global default. */
export function getMediaChoice(card) {
    const s = getSettings();
    const key = getCardMediaKey(card);
    if (key && typeof s.extraMediaChoices[key] === 'boolean') return s.extraMediaChoices[key];
    return s.importExtraMediaDefault;
}

export function setMediaChoice(card, value) {
    const s = getSettings();
    const key = getCardMediaKey(card);
    if (!key) return;
    delete s.extraMediaChoices[key]; // re-insert so the newest choices survive pruning
    s.extraMediaChoices[key] = !!value;
    const keys = Object.keys(s.extraMediaChoices);
    for (let i = 0; i < keys.length - MAX_SAVED_CHOICES; i++) delete s.extraMediaChoices[keys[i]];
    saveSettingsDebounced();
}

// --------------------------------------------------------------- detection

const RE_STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const RE_TAG = /<([a-zA-Z][a-zA-Z0-9-]*)\b[^<>]*>/g;
const RE_ATTR = (name) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'<>]+))`, 'gi');
const RE_CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*?))\s*\)/gi;
const RE_MD_IMAGE = /!\[[^\]\n]*\]\(\s*<?([^)\s<>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

function attrValues(tag, name) {
    const out = [];
    for (const m of tag.matchAll(RE_ATTR(name))) out.push(m[1] ?? m[2] ?? m[3] ?? '');
    return out;
}

function cssUrls(css) {
    const out = [];
    for (const m of String(css).matchAll(RE_CSS_URL)) {
        const u = (m[1] ?? m[2] ?? m[3] ?? '').trim();
        if (u) out.push(u);
    }
    return out;
}

function decodeEntities(url) {
    return String(url).replace(/&amp;/gi, '&').replace(/&#0*38;/g, '&').replace(/&quot;/gi, '"').replace(/&#0*39;/g, '\'');
}

function isRemote(url) {
    return /^https?:\/\//i.test(decodeEntities(url).trim());
}

/**
 * Scan one text value.
 * @returns {{images: string[], css: boolean, audio: number, video: number, embeds: number}}
 *   images = raw URL strings as they appear in the text (incl. data: URIs).
 */
export function analyzeText(text) {
    const res = { images: [], css: false, audio: 0, video: 0, embeds: 0 };
    if (typeof text !== 'string' || !text) return res;
    const add = (u) => { if (u && !NON_IMAGE_EXT.test(u) && !FONT_HOSTS.test(u)) res.images.push(u); };

    for (const m of text.matchAll(RE_STYLE_BLOCK)) {
        res.css = true;
        // @import pulls stylesheets/fonts, not images.
        cssUrls(m[1].replace(/@import\s[^;]*;?/gi, '')).forEach(add);
    }
    if (/<link\b[^>]*\bstylesheet\b/i.test(text)) res.css = true;

    for (const m of text.matchAll(RE_TAG)) {
        const tag = m[0];
        const name = m[1].toLowerCase();
        const styles = attrValues(tag, 'style');
        if (styles.length) {
            res.css = true;
            styles.forEach(s => cssUrls(s).forEach(add));
        }
        attrValues(tag, 'background').forEach(add);
        if (name === 'img') attrValues(tag, 'src').forEach(add);
        else if (name === 'video') { res.video++; attrValues(tag, 'poster').forEach(add); }
        else if (name === 'audio') res.audio++;
        else if (name === 'iframe' || name === 'embed' || name === 'object') res.embeds++;
        else if (name === 'source' && !/<(?:audio|video)\b/i.test(text)) res.embeds++;
    }

    for (const m of text.matchAll(RE_MD_IMAGE)) add(m[1]);
    return res;
}

function galleryUrlOf(item) {
    if (typeof item === 'string') return item.trim();
    if (!item || typeof item !== 'object') return '';
    for (const k of ['imageUrl', 'image_url', 'url', 'src', 'href', 'primary_image_path', 'full', 'original']) {
        if (typeof item[k] === 'string' && item[k].trim()) return item[k].trim();
    }
    return '';
}

/** Gallery / expression image URLs a card carries (no network). */
export function getGalleryUrls(card) {
    const out = [];
    const seen = new Set();
    const avatar = String(card?.avatar_url || '').trim();
    const push = (u) => {
        if (!u || !isRemote(u) || seen.has(u) || u === avatar || NON_GALLERY_EXT.test(u)) return;
        seen.add(u);
        out.push(u);
    };
    const visit = (v) => {
        if (Array.isArray(v)) v.forEach(x => push(galleryUrlOf(x)));
        else if (v && typeof v === 'object') Object.values(v).forEach(x => push(galleryUrlOf(x)));
    };
    for (const src of [card, card?.raw, card?.data, card?.extensions?.chub]) {
        if (!src || typeof src !== 'object') continue;
        for (const f of GALLERY_FIELDS) visit(src[f]);
    }
    return out;
}

function collectTexts(card) {
    // The same text often sits under several aliases (first_mes / first_message, raw / normalized).
    const texts = new Set();
    const pushVal = (v) => {
        if (typeof v === 'string' && v) texts.add(v);
        else if (Array.isArray(v)) v.forEach(x => typeof x === 'string' && x && texts.add(x));
    };
    for (const src of [card, card?.raw, card?.data, card?.definition]) {
        if (!src || typeof src !== 'object') continue;
        DETECT_TEXT_ALIASES.forEach(f => pushVal(src[f]));
        DETECT_ARRAY_ALIASES.forEach(f => pushVal(src[f]));
    }
    return texts;
}

function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function summarize({ images, css, audio, video, embeds, gallery }) {
    const parts = [];
    if (images) parts.push(plural(images, 'image'));
    if (css) parts.push('custom CSS');
    if (audio) parts.push(audio === 1 ? '1 audio' : `${audio} audio`);
    if (video) parts.push(plural(video, 'video'));
    if (embeds) parts.push(plural(embeds, 'embed'));
    if (gallery) parts.push(plural(gallery, 'gallery image'));
    return parts.join(', ');
}

/**
 * Detect extra media on a card object (browse/detail object, raw object or V2 data).
 * @param {object} card
 * @param {{galleryUrls?: string[]}} [opts]
 */
export function detectCardMedia(card, opts = {}) {
    const images = new Set();
    let css = false, audio = 0, video = 0, embeds = 0;
    for (const t of collectTexts(card)) {
        const r = analyzeText(t);
        r.images.forEach(u => images.add(decodeEntities(u).trim()));
        css = css || r.css;
        audio += r.audio;
        video += r.video;
        embeds += r.embeds;
    }
    const galleryUrls = opts.galleryUrls || getGalleryUrls(card);
    const info = {
        images: images.size,
        css,
        audio,
        video,
        embeds,
        gallery: galleryUrls.length,
        imageUrls: [...images],
        galleryUrls,
    };
    info.hasAny = !!(info.images || info.css || info.audio || info.video || info.embeds || info.gallery);
    info.summary = summarize(info);
    return info;
}

function chubNodeIdOf(card) {
    const c = card?.raw && typeof card.raw === 'object' ? { ...card.raw, ...card } : card;
    if (!c) return null;
    const service = String(c.service || c.sourceService || c.sourceId || '').toLowerCase();
    if (!(c.isLiveChub || service.startsWith('chub')) || c.isLorebook) return null;
    const id = c.chubNodeId ?? (typeof c.id === 'number' ? c.id : null);
    return id ? Number(id) || null : null;
}

const galleryCache = new Map();

/** Gallery URLs including a Chub gallery lookup when the card doesn't carry one. */
export async function resolveGalleryUrls(card) {
    const own = getGalleryUrls(card);
    if (own.length) return own;
    const nodeId = chubNodeIdOf(card);
    if (!nodeId) return own;
    if (!galleryCache.has(nodeId)) {
        galleryCache.set(nodeId, fetchGalleryImages(nodeId)
            .then(list => (Array.isArray(list) ? list.map(galleryUrlOf).filter(u => u && isRemote(u)) : []))
            .catch(() => []));
    }
    return [...await galleryCache.get(nodeId)];
}

export async function detectCardMediaAsync(card) {
    return detectCardMedia(card, { galleryUrls: await resolveGalleryUrls(card) });
}

// --------------------------------------------------------------- stripping

const RE_PAIRED_MEDIA = /<(audio|video|iframe|object|picture|noembed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const RE_SINGLE_MEDIA = /<\/?(?:img|source|track|embed|audio|video|iframe|object|picture|param|style)\b[^<>]*>/gi;
const RE_LINK_TAG = /<link\b[^<>]*>/gi;

/** Remove style/media markup from one text value, leaving text and basic formatting. */
export function stripMedia(text) {
    if (typeof text !== 'string' || !text) return text;
    let out = text
        .replace(RE_STYLE_BLOCK, '')
        .replace(RE_PAIRED_MEDIA, '')
        .replace(RE_SINGLE_MEDIA, '')
        .replace(RE_LINK_TAG, '');
    // style= / background= attributes, only inside tags.
    out = out.replace(RE_TAG, (tag) => tag
        .replace(RE_ATTR('style'), '')
        .replace(RE_ATTR('background'), ''));
    // Markdown images, then links/wrappers that became empty because of it.
    out = out.replace(RE_MD_IMAGE, '').replace(/\[\s*\]\([^)\s]*\)/g, '');
    if (out === text) return text;
    return out.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

// ------------------------------------------------------ download & rewrite

function hashString(s) {
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
        h2 = Math.imul(h2 ^ c, 2246822507) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0').slice(0, 4);
}

function sniffFormat(bytes) {
    const b = bytes;
    if (b.length < 12) return '';
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'png';
    if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'jpg';
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif';
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
    if (b[0] === 0x42 && b[1] === 0x4D) return 'bmp';
    return '';
}

function formatFor(mime, url, allowVideo = false, head = null) {
    const type = String(mime || '').split(';')[0].trim().toLowerCase();
    if (MIME_TO_FORMAT[type]) return MIME_TO_FORMAT[type];
    if (allowVideo && GALLERY_VIDEO_FORMATS[type]) return GALLERY_VIDEO_FORMATS[type];
    if (type && type !== 'application/octet-stream' && type !== 'binary/octet-stream') return '';
    // No/generic content type (some image hosts send none): trust the bytes, then the extension.
    const sniffed = head ? sniffFormat(head) : '';
    if (sniffed) return sniffed;
    const ext = String((String(url).split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i) || [])[1] || '').toLowerCase();
    return EXT_TO_FORMAT[ext] || (allowVideo && GALLERY_VIDEO_FORMATS[ext]) || '';
}

async function fetchImage(url, allowVideo = false) {
    const response = await proxiedFetch(url, {
        proxyChain: [PROXY_TYPES.NONE, PROXY_TYPES.PLUGIN, PROXY_TYPES.CORS_EU_ORG, PROXY_TYPES.CORSPROXY_IO, PROXY_TYPES.CORS_LOL],
        fetchOptions: { method: 'GET', headers: { Accept: 'image/*,*/*;q=0.8' } },
        timeoutMs: MEDIA_LIMITS.timeoutMs,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const length = Number(response.headers.get('content-length') || 0);
    if (length > MEDIA_LIMITS.maxBytes) throw new Error('too large');
    const blob = await response.blob();
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    return { blob, format: formatFor(blob.type || response.headers.get('content-type'), url, allowVideo, head) };
}

function bytesToBase64(bytes) {
    let bin = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(bin);
}

function encodeLocalPath(p) {
    const path = String(p || '').replace(/\\/g, '/');
    const withSlash = path.startsWith('/') ? path : `/${path}`;
    return withSlash.split('/').map((seg) => {
        try { return encodeURIComponent(decodeURIComponent(seg)); } catch { return encodeURIComponent(seg); }
    }).join('/');
}

async function uploadImage(blob, format, chName, filename) {
    const image = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
    const response = await fetch('/api/images/upload', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ image, format, ch_name: chName, filename }),
        cache: 'no-cache',
    });
    if (!response.ok) throw new Error(`upload HTTP ${response.status}`);
    const data = await response.json();
    if (!data?.path) throw new Error('upload returned no path');
    return encodeLocalPath(data.path);
}

async function runPool(items, limit, worker) {
    let next = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const i = next++;
            await worker(items[i], i);
        }
    });
    await Promise.all(runners);
}

/**
 * Download images into the character's gallery folder.
 * @param {string[]} inlineUrls decoded remote URLs referenced in text
 * @param {string[]} galleryUrls gallery URLs
 * @returns {Promise<{map: Map<string,string>, stats: object}>}
 */
async function localizeImages(inlineUrls, galleryUrls, chName) {
    const stats = { saved: 0, inlineSaved: 0, gallerySaved: 0, failed: 0, skipped: 0, bytes: 0 };
    const map = new Map();
    const jobs = [];
    const seen = new Set();
    for (const url of inlineUrls) if (!seen.has(url)) { seen.add(url); jobs.push({ url, gallery: false }); }
    let g = 0;
    for (const url of galleryUrls) if (!seen.has(url)) { seen.add(url); jobs.push({ url, gallery: true, n: ++g }); }

    const accepted = jobs.slice(0, MEDIA_LIMITS.maxImages);
    stats.skipped += jobs.length - accepted.length;

    await runPool(accepted, MEDIA_LIMITS.concurrency, async (job) => {
        try {
            const { blob, format } = await fetchImage(job.url, job.gallery);
            if (!format) { stats.skipped++; return; }
            if (stats.bytes + blob.size > MEDIA_LIMITS.maxBytes) { stats.skipped++; return; }
            stats.bytes += blob.size;
            const stem = job.gallery ? `bb_gallery_${String(job.n).padStart(2, '0')}_${hashString(job.url)}` : `bb_media_${hashString(job.url)}`;
            const local = await uploadImage(blob, format, chName, stem);
            map.set(job.url, local);
            stats.saved++;
            if (job.gallery) stats.gallerySaved++; else stats.inlineSaved++;
        } catch (error) {
            stats.failed++;
            console.warn('[Bot Browser] Extra media download failed, keeping remote URL:', job.url, error?.message || error);
        }
    });
    return { map, stats };
}

function rewriteUrls(text, rawToLocal) {
    if (typeof text !== 'string' || !text || rawToLocal.size === 0) return text;
    // Longest first so a URL that prefixes another one doesn't clobber it.
    const entries = [...rawToLocal.entries()].sort((a, b) => b[0].length - a[0].length);
    const tokens = [];
    let out = text;
    entries.forEach(([raw, local], i) => {
        if (!out.includes(raw)) return;
        const token = `\u0000BBM${i}\u0000`;
        tokens.push([token, local]);
        out = out.split(raw).join(token);
    });
    for (const [token, local] of tokens) out = out.split(token).join(local);
    return out;
}

function forEachTextField(obj, fn) {
    if (!obj || typeof obj !== 'object') return;
    for (const f of TEXT_FIELDS) if (typeof obj[f] === 'string') obj[f] = fn(obj[f]);
    for (const f of ARRAY_FIELDS) if (Array.isArray(obj[f])) obj[f] = obj[f].map(v => (typeof v === 'string' ? fn(v) : v));
}

function cardTargets(json) {
    const targets = [];
    if (json && typeof json === 'object') {
        if (json.data && typeof json.data === 'object') targets.push(json.data);
        targets.push(json); // V1 / mirrored top-level fields
    }
    return targets;
}

function emptyReport(include) {
    return { include, detected: false, stripped: false, saved: 0, inlineSaved: 0, gallerySaved: 0, failed: 0, skipped: 0, bytes: 0, note: '' };
}

function buildNote(report) {
    if (!report.detected) return '';
    if (!report.include) return report.stripped ? 'Extra media removed.' : '';
    const parts = [];
    if (report.saved) parts.push(`${plural(report.saved, 'image')} saved to the gallery`);
    if (report.failed) parts.push(`${report.failed} failed (kept remote)`);
    if (report.skipped) parts.push(`${report.skipped} skipped`);
    return parts.length ? `Extra media: ${parts.join(', ')}.` : '';
}

/**
 * Apply the media choice to parsed card JSON objects in place (one card may
 * carry the same data in several chunks, e.g. chara + ccv3).
 */
export async function processCardJsonObjects(jsonObjects, card, opts = {}) {
    const include = typeof opts.include === 'boolean' ? opts.include : getMediaChoice(card);
    const report = emptyReport(include);
    // Gallery media is decided here (downloaded when kept, skipped when dropped),
    // so the Standalone bundle must not run its own gallery copy afterwards.
    report.galleryHandled = true;
    const targets = jsonObjects.flatMap(cardTargets);

    // What is in the card text?
    const rawUrls = new Set();
    for (const t of targets) {
        forEachTextField(t, (text) => {
            const r = analyzeText(text);
            if (r.images.length || r.css || r.audio || r.video || r.embeds) report.detected = true;
            r.images.forEach(u => rawUrls.add(u));
            return text;
        });
    }

    if (!include) {
        for (const t of targets) {
            forEachTextField(t, (text) => {
                const out = stripMedia(text);
                if (out !== text) report.stripped = true;
                return out;
            });
        }
        if (getGalleryUrls(card).length || chubNodeIdOf(card)) report.detected = true;
        report.note = buildNote(report);
        return report;
    }

    const galleryUrls = opts.galleryUrls || await resolveGalleryUrls(card);
    if (galleryUrls.length) report.detected = true;

    const remoteRaw = [...rawUrls].filter(isRemote);
    const decodedToRaw = new Map();
    for (const raw of remoteRaw) {
        const decoded = decodeEntities(raw).trim();
        if (!decodedToRaw.has(decoded)) decodedToRaw.set(decoded, []);
        decodedToRaw.get(decoded).push(raw);
    }
    if (decodedToRaw.size === 0 && galleryUrls.length === 0) {
        report.note = buildNote(report);
        return report;
    }

    const chName = String(opts.characterName || jsonObjects.find(j => j?.data?.name)?.data?.name || jsonObjects[0]?.name || card?.name || 'character').trim();
    const { map, stats } = await localizeImages([...decodedToRaw.keys()], galleryUrls, chName);
    Object.assign(report, stats);

    const rawToLocal = new Map();
    for (const [decoded, local] of map) {
        for (const raw of decodedToRaw.get(decoded) || []) rawToLocal.set(raw, local);
    }
    for (const t of targets) forEachTextField(t, text => rewriteUrls(text, rawToLocal));
    report.note = buildNote(report);
    return report;
}

// ------------------------------------------------------------ PNG / JSON

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];
let crcTable = null;

function crc32(bytes) {
    if (!crcTable) {
        crcTable = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
            crcTable[n] = c >>> 0;
        }
    }
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function readChunks(bytes) {
    for (let i = 0; i < PNG_SIG.length; i++) if (bytes[i] !== PNG_SIG[i]) return null;
    const chunks = [];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 8;
    while (pos + 12 <= bytes.length) {
        const len = view.getUint32(pos);
        const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
        const end = pos + 12 + len;
        if (end > bytes.length) return null;
        chunks.push({ type, start: pos, end, data: bytes.subarray(pos + 8, pos + 8 + len) });
        pos = end;
        if (type === 'IEND') break;
    }
    return chunks;
}

function buildTextChunk(keyword, text) {
    const enc = new TextEncoder();
    const kw = enc.encode(keyword);
    const tx = enc.encode(text);
    const data = new Uint8Array(kw.length + 1 + tx.length);
    data.set(kw, 0);
    data.set(tx, kw.length + 1);
    const typeAndData = new Uint8Array(4 + data.length);
    typeAndData.set(enc.encode('tEXt'), 0);
    typeAndData.set(data, 4);
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(typeAndData, 4);
    view.setUint32(8 + data.length, crc32(typeAndData));
    return out;
}

function decodeBase64Utf8(b64) {
    const bin = atob(b64.replace(/\s+/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
}

function encodeBase64Utf8(str) {
    return bytesToBase64(new TextEncoder().encode(str));
}

/**
 * Apply the media choice to a character PNG (tEXt chara/ccv3) or JSON card.
 * Never throws: on any problem the original bytes are returned untouched.
 * @param {Blob|ArrayBuffer|Uint8Array} input
 * @param {object} card the browse/detail card (for the per-card choice, gallery and name)
 * @param {{include?: boolean, type?: string}} [opts]
 * @returns {Promise<{bytes: Uint8Array, changed: boolean, report: object}>}
 */
export async function processCharacterBytes(input, card, opts = {}) {
    // The Standalone iframe passes its own realm's typed arrays, so no instanceof checks here.
    let bytes;
    if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    else if (Object.prototype.toString.call(input) === '[object ArrayBuffer]') bytes = new Uint8Array(input);
    else if (input && typeof input.arrayBuffer === 'function') bytes = new Uint8Array(await input.arrayBuffer());
    else return { bytes: new Uint8Array(0), changed: false, report: emptyReport(true) };

    try {
        const chunks = readChunks(bytes);
        if (!chunks) {
            // JSON card
            const text = new TextDecoder().decode(bytes).trim();
            if (!text.startsWith('{')) return { bytes, changed: false, report: emptyReport(true) };
            const json = JSON.parse(text);
            const report = await processCardJsonObjects([json], card, opts);
            const out = new TextEncoder().encode(JSON.stringify(json));
            return { bytes: out, changed: true, report };
        }

        const cardChunks = [];
        for (const c of chunks) {
            if (c.type !== 'tEXt') continue;
            const zero = c.data.indexOf(0);
            if (zero < 0) continue;
            const keyword = new TextDecoder('latin1').decode(c.data.subarray(0, zero)).toLowerCase();
            if (keyword !== 'chara' && keyword !== 'ccv3') continue;
            try {
                const json = JSON.parse(decodeBase64Utf8(new TextDecoder('latin1').decode(c.data.subarray(zero + 1))));
                cardChunks.push({ chunk: c, keyword, json });
            } catch {
                // unreadable chunk: leave it alone
            }
        }
        if (cardChunks.length === 0) return { bytes, changed: false, report: emptyReport(true) };

        const report = await processCardJsonObjects(cardChunks.map(c => c.json), card, opts);
        const parts = [];
        let cursor = 0;
        for (const { chunk, keyword, json } of cardChunks) {
            parts.push(bytes.subarray(cursor, chunk.start));
            parts.push(buildTextChunk(keyword, encodeBase64Utf8(JSON.stringify(json))));
            cursor = chunk.end;
        }
        parts.push(bytes.subarray(cursor));
        const total = parts.reduce((n, p) => n + p.length, 0);
        const out = new Uint8Array(total);
        let off = 0;
        for (const p of parts) { out.set(p, off); off += p.length; }
        return { bytes: out, changed: true, report };
    } catch (error) {
        console.warn('[Bot Browser] Extra media processing failed, importing card unchanged:', error);
        return { bytes, changed: false, report: emptyReport(true) };
    }
}

/** File in, File out (same name/type). */
export async function processCharacterFile(file, card, opts = {}) {
    const { bytes, changed, report } = await processCharacterBytes(file, card, opts);
    if (!changed) return { file, report };
    return { file: new File([bytes], file.name, { type: file.type || 'application/octet-stream' }), report };
}

// ------------------------------------------------------------ global API

/**
 * Expose the shared logic to the Standalone bundle (same-origin iframe or a
 * window opened from SillyTavern). Plain data in, plain data out.
 */
export function installBotBrowserMediaApi(target = window) {
    target.BotBrowserMedia = Object.freeze({
        version: 1,
        limits: MEDIA_LIMITS,
        detect: (card) => detectCardMedia(card),
        detectAsync: (card) => detectCardMediaAsync(card),
        getChoice: (card) => getMediaChoice(card),
        setChoice: (card, value) => setMediaChoice(card, value),
        getDefault: () => getMediaDefault(),
        setDefault: (value) => setMediaDefault(value),
        cardKey: (card) => getCardMediaKey(card),
        strip: (text) => stripMedia(text),
        processBytes: (input, card, opts) => processCharacterBytes(input, card, opts),
    });
}
