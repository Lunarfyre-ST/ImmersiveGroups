// SPDX-License-Identifier: AGPL-3.0-only
// Unified sidecar LLM routing via SillyTavern's ConnectionManagerRequestService.
// Never switches the user's active main chat model and never sends a trailing assistant prefill.

export const ROUTING_DEFAULTS = Object.freeze({
    defaultProfile: '',
    sceneProfile: '',
    groupTrackingProfile: '',
    mentalTrackingProfile: '',
    combineTrackersWhenSameProfile: true,
});

export function routingSettings(value = {}, legacySceneProfile = '') {
    const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const str = (v, fallback = '') => (typeof v === 'string' ? v.slice(0, 2000) : fallback);
    const sceneProfile = str(raw.sceneProfile, '');
    return {
        defaultProfile: str(raw.defaultProfile, ''),
        sceneProfile: sceneProfile || str(legacySceneProfile, ''),
        groupTrackingProfile: str(raw.groupTrackingProfile, ''),
        mentalTrackingProfile: str(raw.mentalTrackingProfile, ''),
        combineTrackersWhenSameProfile: raw.combineTrackersWhenSameProfile !== false,
    };
}

export function availableProfiles(extensionSettings) {
    const list = extensionSettings?.connectionManager?.profiles;
    if (!Array.isArray(list)) return [];
    return list
        .filter(p => p && typeof p.id === 'string' && p.id)
        .map(p => ({ id: p.id, name: String(p.name || p.id) }));
}

export function resolveTaskProfile(routing, taskKey) {
    const r = routingSettings(routing);
    const keyMap = {
        scene: 'sceneProfile',
        group: 'groupTrackingProfile',
        mental: 'mentalTrackingProfile',
    };
    const field = keyMap[taskKey] || taskKey;
    const override = typeof r[field] === 'string' ? r[field].trim() : '';
    return override || r.defaultProfile.trim() || '';
}

export function shouldCombineTrackers(routing, groupEnabled, mentalEnabled) {
    if (!groupEnabled || !mentalEnabled) return false;
    const r = routingSettings(routing);
    if (!r.combineTrackersWhenSameProfile) return false;
    const groupProfile = resolveTaskProfile(r, 'group');
    const mentalProfile = resolveTaskProfile(r, 'mental');
    return Boolean(groupProfile && groupProfile === mentalProfile);
}

/**
 * Strip <think>...</think>, <analysis>...</analysis> blocks and markdown code fences
 * before attempting JSON parsing.
 */
export function stripReasoningAndFences(text) {
    let cleaned = String(text || '');
    // Remove complete <think>/<analysis> blocks (case-insensitive, multiline).
    cleaned = cleaned.replace(/<(think|analysis)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    // Remove any unclosed trailing <think>/<analysis> block.
    cleaned = cleaned.replace(/<(think|analysis)\b[^>]*>[\s\S]*$/gi, '');
    cleaned = cleaned.trim();
    // Unwrap a fenced code block if present (```json ... ``` or ``` ... ```).
    const fence = cleaned.match(/^(?:`{3,}|~{3,})[a-zA-Z0-9_-]*\s*\r?\n([\s\S]*?)\r?\n(?:`{3,}|~{3,})\s*$/);
    if (fence) cleaned = fence[1].trim();
    return cleaned;
}

/**
 * Parse a JSON object from a sidecar LLM response after stripping reasoning tags
 * and markdown fences. Falls back to extracting the outermost {...} object.
 */
export function parseSidecarJson(rawText) {
    const cleaned = stripReasoningAndFences(rawText);
    if (!cleaned) throw new Error('Sidecar model returned an empty response.');
    try {
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* Fall through to outermost object extraction. */ }
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    }
    throw new Error('Sidecar model did not return a valid JSON object.');
}

function extractResponseText(data) {
    if (data?.error) throw new Error(`Sidecar API: ${String(data.error.message || data.error).slice(0, 300)}`);
    const finish = data?.choices?.[0]?.finish_reason ?? data?.finish_reason;
    if (finish === 'content_filter') throw new Error('Sidecar response was filtered.');
    const text = typeof data === 'string'
        ? data
        : data?.content ?? data?.text ?? data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new Error('Sidecar API did not return text.');
    if (text.length > 32000) throw new Error('Sidecar response exceeded size limit.');
    return text;
}

/**
 * Send a sidecar request using standard system + user messages only (never trailing assistant prefill)
 * through SillyTavern's ConnectionManagerRequestService so the active main chat model is untouched.
 */
export async function callSidecarLlm(ctx, { profileId, systemPrompt, userPrompt, maxTokens = 384, signal, timeoutMs = 45000 } = {}) {
    if (!profileId) throw new Error('Select a Connection Profile in LLM Routing Overview first.');
    if (typeof ctx?.ConnectionManagerRequestService?.sendRequest !== 'function') {
        throw new Error('ConnectionManagerRequestService is unavailable in this SillyTavern version.');
    }
    const tokens = Math.max(64, Math.min(2048, Math.round(Number(maxTokens) || 384)));
    const messages = [
        { role: 'system', content: String(systemPrompt || '') },
        { role: 'user', content: String(userPrompt || '') },
    ];
    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    if (signal) {
        if (signal.aborted) throw new Error('Sidecar request cancelled.');
        signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), Math.max(5000, Number(timeoutMs) || 45000));
    const aborted = new Promise((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(new Error('Sidecar request timed out or was cancelled.')), { once: true });
    });
    try {
        const request = ctx.ConnectionManagerRequestService.sendRequest(
            profileId,
            messages,
            tokens,
            { stream: false, signal: controller.signal, extractData: true, includePreset: true, includeInstruct: true },
        );
        // Prevent unhandled rejection if aborted wins Promise.race.
        request.catch(() => {});
        const data = await Promise.race([request, aborted]);
        return extractResponseText(data);
    } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
}
