export function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

export function decodeUTF8(text) {
    if (!text) return '';
    try {
        if (text.includes('\\x')) {
            text = text.replace(/\\x([0-9A-Fa-f]{2})/g, (match, hex) => {
                return String.fromCharCode(parseInt(hex, 16));
            });
        }
        return decodeURIComponent(escape(text));
    } catch (e) {
        return text;
    }
}

// SECURITY: every card-derived value that reaches an innerHTML template must go
// through escapeHTML (text) / escapeAttr (attribute values), sanitizeImageUrl
// (src / CSS url('...')), safeHttpUrl (href / window.open) or sanitizeHtml
// (fields that are intentionally rendered as HTML). Non-strings are coerced so
// numbers-as-strings from APIs can't slip through `.toLocaleString()` etc.
export function escapeHTML(text) {
    if (text === null || text === undefined || text === '') return '';
    text = decodeUTF8(String(text));
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

export function sanitizeImageUrl(url) {
    if (!url) return '';
    let trimmed = url.trim();

    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        // Strip any existing CORS proxy wrappers to get the original URL
        // Then let the image loader handle CORS issues with its proxy chain
        if (trimmed.includes('corsproxy.io/?url=')) {
            const match = trimmed.match(/corsproxy\.io\/\?url=(.+)/);
            if (match) {
                trimmed = decodeURIComponent(match[1]);
            }
        } else if (trimmed.includes('api.cors.lol/?url=')) {
            const match = trimmed.match(/api\.cors\.lol\/\?url=(.+)/);
            if (match) {
                trimmed = decodeURIComponent(match[1]);
            }
        } else if (trimmed.includes('cors.eu.org/https://') || trimmed.includes('cors.eu.org/http://')) {
            const match = trimmed.match(/cors\.eu\.org\/(https?:\/\/.+)$/);
            if (match) {
                trimmed = match[1];
            }
        } else if (trimmed.includes('corsproxy.io/?')) {
            const afterProxy = trimmed.split('corsproxy.io/?')[1];
            if (afterProxy) {
                trimmed = afterProxy.replace(/^url=/, '');
            }
        } else if (trimmed.includes('cors.workers.dev/?')) {
            const afterProxy = trimmed.split('cors.workers.dev/?')[1];
            if (afterProxy) {
                trimmed = afterProxy;
            }
        }
        // Re-check the scheme AFTER unwrapping a proxy (corsproxy.io/?url=javascript:...)
        // and percent-encode characters that could close a CSS url('...') string.
        trimmed = trimmed.trim();
        if (!/^https?:\/\//i.test(trimmed)) return '';
        trimmed = trimmed.replace(/['\\]/g, c => (c === '\'' ? '%27' : '%5C')).replace(/[\u0000-\u001F\u007F]/g, '');
        return escapeHTML(trimmed);
    }
    return '';
}

/** Escape a value for a double-quoted HTML attribute (data-*, title, alt, value). */
export function escapeAttr(value) {
    return escapeHTML(value);
}

/** Return the URL only if it is absolute http(s); otherwise ''. Use for href / window.open. */
export function safeHttpUrl(url) {
    const s = String(url ?? '').trim();
    if (!s) return '';
    try {
        const u = new URL(s);
        return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
    } catch {
        return '';
    }
}

const SANITIZE_ALLOWED_TAGS = new Set([
    'a', 'abbr', 'b', 'blockquote', 'br', 'code', 'dd', 'del', 'details', 'div', 'dl', 'dt', 'em',
    'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li',
    'mark', 'ol', 'p', 'pre', 'q', 's', 'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table',
    'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
]);
const SANITIZE_ALLOWED_ATTRS = new Set(['href', 'src', 'alt', 'title', 'width', 'height', 'colspan', 'rowspan', 'open', 'class']);
const SANITIZE_DROP_WITH_CONTENT = new Set([
    'script', 'style', 'noscript', 'template', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
    'svg', 'math', 'xmp', 'noembed', 'noframes', 'plaintext', 'title', 'textarea', 'select', 'form',
    'button', 'input', 'meta', 'link', 'base',
]);

/**
 * Sanitize card-provided HTML for innerHTML insertion. Prefers SillyTavern's
 * global DOMPurify; the fallback is a strict allowlist (unknown tags are
 * unwrapped, dangerous containers dropped, only a few attributes kept, URLs
 * restricted to http(s)). No style attributes / <style> in either path.
 */
export function sanitizeHtml(raw) {
    if (raw === null || raw === undefined) return '';
    const str = String(raw);
    if (!str) return '';

    const dp = (typeof window !== 'undefined' && window.DOMPurify) || globalThis.DOMPurify;
    if (dp && typeof dp.sanitize === 'function') {
        return String(dp.sanitize(str, {
            USE_PROFILES: { html: true },
            FORBID_TAGS: [...SANITIZE_DROP_WITH_CONTENT],
            FORBID_ATTR: ['style', 'id', 'name', 'formaction', 'srcdoc', 'srcset', 'xlink:href', 'action'],
            // DOMPurify's default minus tel:/sms:/etc. (also applied to non-URL attribute values,
            // so scheme-less strings must keep passing).
            ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
        }));
    }

    if (typeof DOMParser === 'undefined') return escapeHTML(str);
    try {
        const doc = new DOMParser().parseFromString(str, 'text/html');
        for (const el of Array.from(doc.body.querySelectorAll('*'))) {
            if (!el.isConnected) continue;
            const tag = el.localName;
            if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || SANITIZE_DROP_WITH_CONTENT.has(tag)) {
                el.remove();
                continue;
            }
            for (const attr of Array.from(el.attributes)) {
                const name = attr.name.toLowerCase();
                if (!SANITIZE_ALLOWED_ATTRS.has(name)) {
                    el.removeAttribute(attr.name);
                } else if ((name === 'href' || name === 'src') && !safeHttpUrl(attr.value)) {
                    el.removeAttribute(attr.name);
                }
            }
            if (!SANITIZE_ALLOWED_TAGS.has(tag)) el.replaceWith(...el.childNodes);
        }
        // Round-trip check: if re-parsing the serialized output changes it, the
        // input relied on a parse/serialize mutation (mXSS) -> render as text.
        const out = doc.body.innerHTML;
        const again = new DOMParser().parseFromString(out, 'text/html').body.innerHTML;
        return again === out ? out : escapeHTML(str);
    } catch {
        return '';
    }
}

export function safeString(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'string') return val;
    if (Array.isArray(val)) return val.join(', ');
    return String(val);
}

export function safeKeywords(kw) {
    if (!kw) return [];
    if (typeof kw === 'string') return [kw];
    if (Array.isArray(kw)) return kw.map(k => safeString(k));
    return [];
}

export function extractCardProperties(fullCard) {
    const tags = fullCard.tags || [];
    const alternateGreetings = fullCard.alternate_greetings || [];
    const exampleMessages = fullCard.example_messages || fullCard.mes_example || '';

    let imageUrl = fullCard.avatar_url || fullCard.image_url || '';
    if (imageUrl.includes('realm.risuai.net') && fullCard.avatar_url) {
        imageUrl = fullCard.avatar_url;
    }

    return {
        imageUrl,
        tags,
        alternateGreetings,
        exampleMessages,
        metadata: fullCard.metadata || null,
        id: fullCard.id || null,
        service: fullCard.service || null,
        possibleNsfw: fullCard.possibleNsfw || false
    };
}

export function getLorebookInfo(fullCard, isLorebook) {
    const entries = fullCard.entries || null;
    const entriesCount = isLorebook && entries ? Object.keys(entries).length : 0;
    return { entries, entriesCount };
}

/**
 * Get the source website URL for a card based on its service/source
 * Returns null for archive sources or if URL cannot be determined
 * @param {Object} card - The card object
 * @returns {{url: string, serviceName: string}|null} - URL and display name, or null
 */
export function getSourceUrl(card) {
    if (!card) return null;

    // Check service flags and construct appropriate URL
    const service = card.service || card.sourceService || '';
    const isLorebook = card.isLorebook || false;

    // Character Tavern - check BEFORE Chub (CT cards may have fullPath with /)
    if (card.isCharacterTavern || service === 'character_tavern' || service.includes('character_tavern')) {
        const path = card.path || card.fullPath || card.id;
        if (path) {
            return { url: `https://character-tavern.com/character/${path}`, serviceName: 'Character Tavern' };
        }
    }

    // JanitorAI
    if (card.isJanitorAI || service === 'janitorai') {
        if (card.url || card.id) {
            return { url: card.url || `https://janitorai.com/characters/${card.id}`, serviceName: 'JanitorAI' };
        }
    }

    // JannyAI
    if (card.isJannyAI || service === 'jannyai' || service.includes('jannyai')) {
        if (card.id && card.slug) {
            return { url: `https://jannyai.com/characters/${card.id}_${card.slug}`, serviceName: 'JannyAI' };
        }
    }

    // Backyard
    if (card.isBackyard || service === 'backyard' || service.includes('backyard')) {
        if (card.id) {
            return { url: `https://backyard.ai/hub/character/${card.id}`, serviceName: 'Backyard' };
        }
    }

    // Pygmalion
    if (card.isPygmalion || service === 'pygmalion' || service.includes('pygmalion')) {
        if (card.id) {
            return { url: `https://pygmalion.chat/character/${card.id}`, serviceName: 'Pygmalion' };
        }
    }

    // RisuRealm
    if (card.isRisuRealm || service === 'risuai_realm' || service.includes('risuai_realm')) {
        if (card.id) {
            return { url: `https://realm.risuai.net/character/${card.id}`, serviceName: 'RisuRealm' };
        }
    }

    // Wyvern
    if (card.isWyvern || service === 'wyvern' || service.includes('wyvern')) {
        // Wyvern uses _id for the character ID
        const wyvernId = card._id || card.id;
        if (wyvernId && !isLorebook) {
            return { url: `https://app.wyvern.chat/characters/${wyvernId}`, serviceName: 'Wyvern' };
        }
    }

    // Chub - check last since fullPath check is broad
    if (card.isLiveChub || service === 'chub') {
        const fullPath = card.fullPath || card.id;
        if (fullPath && typeof fullPath === 'string' && fullPath.includes('/')) {
            const baseUrl = isLorebook ? 'https://chub.ai/lorebooks/' : 'https://chub.ai/characters/';
            return { url: baseUrl + fullPath, serviceName: 'Chub' };
        }
    }

    // No valid source URL found (archive sources, local imports, etc.)
    return null;
}
