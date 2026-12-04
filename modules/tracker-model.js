// SPDX-License-Identifier: AGPL-3.0-only
// Pure models for Group Tracking (presence/away), Mental State Tracking (capped deltas + soft decay),
// swipe-safe snapshot persistence, and compact natural-language prompt injection.

export const TRACKER_PROMPT_KEY = 'ImmersiveGroups.Tracker';
export const TRACKER_EXTRA_KEY = 'immersiveGroupsTracker';

export const DEFAULT_GROUP_PROMPT = `You are a strict scene-continuity tracker for a roleplay group chat.
Given the current presence summary and the latest 1-2 messages, output ONLY a JSON object with a "presence_changes" array listing characters whose presence status ("present" or "away") or location actually changed in the latest turn.
Rules:
- If no character entered, left, or moved locations, return {"presence_changes":[]}.
- Use exact character names from the roster.
- Keep "location" (<= 60 chars) and "reason" (<= 120 chars) brief and factual.
- Output valid JSON only. No commentary or prose.`;

export const DEFAULT_MENTAL_PROMPT = `You are a conservative emotional/mental-state tracker for a roleplay chat.
Given each character's current mood, stats, allowed per-turn nudge bounds, and the latest 1-2 messages, output ONLY a JSON object with a "mental_changes" array for characters who meaningfully reacted in the latest turn.
Rules:
- NEVER output absolute stat totals. Output ONLY small numeric "delta" nudges in "stat_deltas" (positive or negative numbers).
- Stay within small realistic nudges; omit unchanged stats and omit characters who did not react.
- Optionally update "mood" (1-3 words) and "note" (brief 1-sentence reason).
- If nothing meaningfully shifted, return {"mental_changes":[]}.
- Output valid JSON only. No commentary or prose.`;

export const DEFAULT_COMBINED_PROMPT = `You are a conservative scene-continuity and mental-state tracker for a roleplay chat.
Given the current presence summary, mental-state summary, and the latest 1-2 messages, output ONLY a JSON object with two arrays:
{
  "presence_changes": [{"character":"Name","status":"present|away","location":"short place","reason":"brief note"}],
  "mental_changes": [{"character":"Name","mood":"1-3 words","note":"brief shift note","stat_deltas":{"StatName":2}}]
}
Rules:
- Include ONLY characters whose presence/location changed in "presence_changes".
- Include ONLY characters who meaningfully reacted in "mental_changes".
- NEVER output absolute stat totals in "stat_deltas"; output ONLY small numeric deltas.
- Return empty arrays when nothing changed. Output valid JSON only.`;

export const DEFAULT_MENTAL_STATS = Object.freeze([
    {
        name: 'Trust',
        min: 0,
        max: 100,
        baseline: 50,
        maxIncreasePerTurn: 5,
        maxDecreasePerTurn: 8,
        decayAfterTurns: 0,
        decayStep: 0,
        thresholds: [
            { min: 0, max: 25, label: 'Guarded' },
            { min: 26, max: 60, label: 'Neutral' },
            { min: 61, max: 85, label: 'Trusting' },
            { min: 86, max: 100, label: 'Devoted' },
        ],
    },
    {
        name: 'Stress',
        min: 0,
        max: 100,
        baseline: 20,
        maxIncreasePerTurn: 10,
        maxDecreasePerTurn: 6,
        decayAfterTurns: 3,
        decayStep: 2,
        thresholds: [
            { min: 0, max: 25, label: 'Calm' },
            { min: 26, max: 55, label: 'Tense' },
            { min: 56, max: 80, label: 'Anxious' },
            { min: 81, max: 100, label: 'Overwhelmed' },
        ],
    },
    {
        name: 'Composure',
        min: 0,
        max: 100,
        baseline: 75,
        maxIncreasePerTurn: 6,
        maxDecreasePerTurn: 10,
        decayAfterTurns: 3,
        decayStep: 2,
        thresholds: [
            { min: 0, max: 25, label: 'Rattled' },
            { min: 26, max: 55, label: 'Shaken' },
            { min: 56, max: 80, label: 'Steady' },
            { min: 81, max: 100, label: 'Poised' },
        ],
    },
    {
        name: 'Affection',
        min: 0,
        max: 100,
        baseline: 40,
        maxIncreasePerTurn: 5,
        maxDecreasePerTurn: 6,
        decayAfterTurns: 0,
        decayStep: 0,
        thresholds: [
            { min: 0, max: 25, label: 'Distant' },
            { min: 26, max: 55, label: 'Warm' },
            { min: 56, max: 80, label: 'Fond' },
            { min: 81, max: 100, label: 'Deeply affectionate' },
        ],
    },
]);

export const GROUP_TRACKING_DEFAULTS = Object.freeze({
    enabled: false,
    runOnUserMessage: false,
    syncNativeMute: true,
    hideAwayOnStage: true,
    recentMessages: 2,
    maxTokens: 256,
    promptTemplate: DEFAULT_GROUP_PROMPT,
    combinedPromptTemplate: DEFAULT_COMBINED_PROMPT,
});

export const MENTAL_TRACKING_DEFAULTS = Object.freeze({
    enabled: false,
    runOnUserMessage: false,
    recentMessages: 2,
    maxTokens: 384,
    promptTemplate: DEFAULT_MENTAL_PROMPT,
    defaultStats: DEFAULT_MENTAL_STATS,
    characterConfigs: {},
});

export const TRACKER_INJECTION_DEFAULTS = Object.freeze({
    injectGroupState: true,
    injectMentalState: true,
    position: 1,
    depth: 1,
    role: 0,
});

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const num = (value, fallback, min = -1e6, max = 1e6) => {
    const n = Number(value);
    return Number.isFinite(n) ? clamp(n, min, max) : fallback;
};
const int = (value, fallback, min, max) => Math.round(num(value, fallback, min, max));

export function sanitizeThresholds(list) {
    if (!Array.isArray(list)) return [];
    return list
        .filter(t => t && typeof t === 'object' && typeof t.label === 'string' && t.label.trim())
        .slice(0, 12)
        .map(t => {
            const lo = num(t.min, 0, -10000, 10000);
            const hi = num(t.max, lo, -10000, 10000);
            return { min: Math.min(lo, hi), max: Math.max(lo, hi), label: t.label.trim().slice(0, 60) };
        })
        .sort((a, b) => a.min - b.min);
}

export function sanitizeStatTemplate(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || !raw.name.trim()) return null;
    const min = num(raw.min, 0, -10000, 10000);
    const max = Math.max(min + 1, num(raw.max, 100, -10000, 10000));
    const baseline = clamp(num(raw.baseline, Math.round((min + max) / 2), min, max), min, max);
    return {
        name: raw.name.trim().slice(0, 40),
        min,
        max,
        baseline,
        maxIncreasePerTurn: Math.max(0, num(raw.maxIncreasePerTurn, 5, 0, max - min)),
        maxDecreasePerTurn: Math.max(0, num(raw.maxDecreasePerTurn, 5, 0, max - min)),
        decayAfterTurns: int(raw.decayAfterTurns, 0, 0, 100),
        decayStep: Math.max(0, num(raw.decayStep, 0, 0, max - min)),
        thresholds: sanitizeThresholds(raw.thresholds),
    };
}

export function sanitizeStatList(list, fallback = DEFAULT_MENTAL_STATS) {
    if (!Array.isArray(list)) return fallback.map(sanitizeStatTemplate).filter(Boolean);
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const clean = sanitizeStatTemplate(item);
        if (!clean) continue;
        const key = clean.name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
        if (out.length >= 20) break;
    }
    return out;
}

export function groupTrackingSettings(value = {}) {
    const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return {
        enabled: raw.enabled === true,
        runOnUserMessage: raw.runOnUserMessage === true,
        syncNativeMute: raw.syncNativeMute !== false,
        hideAwayOnStage: raw.hideAwayOnStage !== false,
        recentMessages: int(raw.recentMessages, GROUP_TRACKING_DEFAULTS.recentMessages, 1, 10),
        maxTokens: int(raw.maxTokens, GROUP_TRACKING_DEFAULTS.maxTokens, 64, 2048),
        promptTemplate: typeof raw.promptTemplate === 'string' && raw.promptTemplate.trim()
            ? raw.promptTemplate.slice(0, 6000)
            : DEFAULT_GROUP_PROMPT,
        combinedPromptTemplate: typeof raw.combinedPromptTemplate === 'string' && raw.combinedPromptTemplate.trim()
            ? raw.combinedPromptTemplate.slice(0, 6000)
            : DEFAULT_COMBINED_PROMPT,
    };
}

export function mentalTrackingSettings(value = {}) {
    const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const defaultStats = Array.isArray(raw.defaultStats)
        ? sanitizeStatList(raw.defaultStats, DEFAULT_MENTAL_STATS)
        : sanitizeStatList(DEFAULT_MENTAL_STATS, DEFAULT_MENTAL_STATS);
    const characterConfigs = {};
    if (raw.characterConfigs && typeof raw.characterConfigs === 'object' && !Array.isArray(raw.characterConfigs)) {
        for (const [avatar, cfg] of Object.entries(raw.characterConfigs)) {
            if (!avatar || typeof cfg !== 'object' || !cfg || Array.isArray(cfg)) continue;
            const entry = {
                enabled: cfg.enabled !== false,
                useCustomStats: cfg.useCustomStats === true,
                stats: Array.isArray(cfg.stats) ? sanitizeStatList(cfg.stats, []) : [],
            };
            Object.defineProperty(characterConfigs, avatar, { value: entry, writable: true, enumerable: true, configurable: true });
        }
    }
    return {
        enabled: raw.enabled === true,
        runOnUserMessage: raw.runOnUserMessage === true,
        recentMessages: int(raw.recentMessages, MENTAL_TRACKING_DEFAULTS.recentMessages, 1, 10),
        maxTokens: int(raw.maxTokens, MENTAL_TRACKING_DEFAULTS.maxTokens, 64, 2048),
        promptTemplate: typeof raw.promptTemplate === 'string' && raw.promptTemplate.trim()
            ? raw.promptTemplate.slice(0, 6000)
            : DEFAULT_MENTAL_PROMPT,
        defaultStats,
        characterConfigs,
    };
}

export function trackerInjectionSettings(value = {}) {
    const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return {
        injectGroupState: raw.injectGroupState !== false,
        injectMentalState: raw.injectMentalState !== false,
        position: [0, 1, 2].includes(Number(raw.position)) ? Number(raw.position) : 1,
        depth: int(raw.depth, 1, 0, 1000),
        role: [0, 1, 2].includes(Number(raw.role)) ? Number(raw.role) : 0,
    };
}

export function characterMentalConfig(mentalSettings, avatar) {
    const s = mentalTrackingSettings(mentalSettings);
    const override = own(s.characterConfigs, avatar) ? s.characterConfigs[avatar] : null;
    if (!override) return { enabled: true, useCustomStats: false, stats: s.defaultStats };
    return {
        enabled: override.enabled !== false,
        useCustomStats: override.useCustomStats === true,
        stats: override.useCustomStats ? override.stats : s.defaultStats,
    };
}

export function swipeKeyFor(message) {
    return String(message?.swipe_id ?? 0);
}

export function readMessageSnapshot(message) {
    const store = message?.extra?.[TRACKER_EXTRA_KEY];
    if (!store || typeof store !== 'object' || Array.isArray(store)) return null;
    const key = swipeKeyFor(message);
    const snap = own(store, key) ? store[key] : null;
    return snap && typeof snap === 'object' && !Array.isArray(snap) ? snap : null;
}

export function writeMessageSnapshot(message, snapshot) {
    if (!message || typeof message !== 'object') return;
    if (!message.extra || typeof message.extra !== 'object' || Array.isArray(message.extra)) {
        message.extra = {};
    }
    if (!message.extra[TRACKER_EXTRA_KEY] || typeof message.extra[TRACKER_EXTRA_KEY] !== 'object' || Array.isArray(message.extra[TRACKER_EXTRA_KEY])) {
        message.extra[TRACKER_EXTRA_KEY] = {};
    }
    const key = swipeKeyFor(message);
    Object.defineProperty(message.extra[TRACKER_EXTRA_KEY], key, {
        value: JSON.parse(JSON.stringify(snapshot)),
        writable: true,
        enumerable: true,
        configurable: true,
    });
}

export function normalizeSnapshot(raw, members = [], mentalSettings = {}) {
    const group = {};
    const mental = {};
    const rawGroup = raw?.group && typeof raw.group === 'object' ? raw.group : {};
    const rawMental = raw?.mental && typeof raw.mental === 'object' ? raw.mental : {};

    for (const member of members) {
        const avatar = member.avatar;
        if (!avatar) continue;
        const gPrev = own(rawGroup, avatar) && rawGroup[avatar] && typeof rawGroup[avatar] === 'object' ? rawGroup[avatar] : {};
        Object.defineProperty(group, avatar, {
            value: {
                status: gPrev.status === 'away' ? 'away' : 'present',
                location: typeof gPrev.location === 'string' ? gPrev.location.slice(0, 80) : '',
                reason: typeof gPrev.reason === 'string' ? gPrev.reason.slice(0, 160) : '',
            },
            writable: true,
            enumerable: true,
            configurable: true,
        });

        const cfg = characterMentalConfig(mentalSettings, avatar);
        const mPrev = own(rawMental, avatar) && rawMental[avatar] && typeof rawMental[avatar] === 'object' ? rawMental[avatar] : {};
        const prevStats = mPrev.stats && typeof mPrev.stats === 'object' ? mPrev.stats : {};
        const prevUnchanged = mPrev.unchangedTurns && typeof mPrev.unchangedTurns === 'object' ? mPrev.unchangedTurns : {};
        const stats = {};
        const unchangedTurns = {};
        for (const tmpl of cfg.stats) {
            const val = own(prevStats, tmpl.name) ? clamp(num(prevStats[tmpl.name], tmpl.baseline, tmpl.min, tmpl.max), tmpl.min, tmpl.max) : tmpl.baseline;
            const turns = own(prevUnchanged, tmpl.name) ? int(prevUnchanged[tmpl.name], 0, 0, 1000) : 0;
            Object.defineProperty(stats, tmpl.name, { value: val, writable: true, enumerable: true, configurable: true });
            Object.defineProperty(unchangedTurns, tmpl.name, { value: turns, writable: true, enumerable: true, configurable: true });
        }
        Object.defineProperty(mental, avatar, {
            value: {
                mood: typeof mPrev.mood === 'string' ? mPrev.mood.slice(0, 60) : 'Neutral',
                note: typeof mPrev.note === 'string' ? mPrev.note.slice(0, 200) : '',
                stats,
                unchangedTurns,
            },
            writable: true,
            enumerable: true,
            configurable: true,
        });
    }
    return { group, mental };
}

/**
 * Walk backward from targetIndex - 1 to find the previous active-swipe snapshot as baseline.
 * Guarantees swiping, regenerating, editing, or deleting rewinds cleanly.
 */
export function baselineSnapshotForIndex(chat, targetIndex, members = [], mentalSettings = {}) {
    if (Array.isArray(chat)) {
        for (let i = Math.min(targetIndex - 1, chat.length - 1); i >= 0; i--) {
            const msg = chat[i];
            if (!msg || msg.is_system) continue;
            const snap = readMessageSnapshot(msg);
            if (snap) return normalizeSnapshot(snap, members, mentalSettings);
        }
    }
    return normalizeSnapshot(null, members, mentalSettings);
}

export function latestSnapshot(chat, members = [], mentalSettings = {}) {
    if (Array.isArray(chat)) {
        for (let i = chat.length - 1; i >= 0; i--) {
            const msg = chat[i];
            if (!msg || msg.is_system) continue;
            const snap = readMessageSnapshot(msg);
            if (snap) return normalizeSnapshot(snap, members, mentalSettings);
        }
    }
    return normalizeSnapshot(null, members, mentalSettings);
}

function resolveMember(identifier, members) {
    if (typeof identifier !== 'string' || !identifier.trim()) return null;
    const needle = identifier.trim();
    const byAvatar = members.find(m => m.avatar === needle);
    if (byAvatar) return byAvatar;
    const lower = needle.toLowerCase();
    const exactName = members.filter(m => String(m.name || '').trim().toLowerCase() === lower);
    if (exactName.length === 1) return exactName[0];
    return null;
}

export function applyGroupDelta(baselineGroup, payload, members = []) {
    const next = JSON.parse(JSON.stringify(baselineGroup || {}));
    const changes = Array.isArray(payload?.presence_changes) ? payload.presence_changes : [];
    let applied = 0;
    for (const change of changes) {
        if (!change || typeof change !== 'object') continue;
        const member = resolveMember(change.character || change.avatar || change.name, members);
        if (!member || !own(next, member.avatar)) continue;
        const entry = next[member.avatar];
        let touched = false;
        if (change.status === 'present' || change.status === 'away') {
            if (entry.status !== change.status) touched = true;
            entry.status = change.status;
        }
        if (typeof change.location === 'string') {
            const loc = change.location.trim().slice(0, 80);
            if (entry.location !== loc) touched = true;
            entry.location = loc;
        }
        if (typeof change.reason === 'string') {
            const reason = change.reason.trim().slice(0, 160);
            if (entry.reason !== reason) touched = true;
            entry.reason = reason;
        }
        if (touched) applied++;
    }
    return { group: next, applied };
}

/**
 * Apply mental-state delta nudges with strict JS clamping:
 * 1. Each LLM delta is clamped to [-maxDecreasePerTurn, +maxIncreasePerTurn].
 * 2. Resulting stat value is clamped to [min, max].
 * 3. Unchanged stats increment unchangedTurns and soft-decay toward baseline if configured.
 */
export function applyMentalDelta(baselineMental, payload, members = [], mentalSettings = {}) {
    const next = JSON.parse(JSON.stringify(baselineMental || {}));
    const changes = Array.isArray(payload?.mental_changes) ? payload.mental_changes : [];
    const byAvatar = new Map();
    for (const change of changes) {
        if (!change || typeof change !== 'object') continue;
        const member = resolveMember(change.character || change.avatar || change.name, members);
        if (member) byAvatar.set(member.avatar, change);
    }

    let applied = 0;
    for (const member of members) {
        const avatar = member.avatar;
        if (!own(next, avatar)) continue;
        const cfg = characterMentalConfig(mentalSettings, avatar);
        if (!cfg.enabled) continue;
        const entry = next[avatar];
        const change = byAvatar.get(avatar);
        let touched = false;

        if (change) {
            if (typeof change.mood === 'string' && change.mood.trim()) {
                const mood = change.mood.trim().slice(0, 60);
                if (entry.mood !== mood) touched = true;
                entry.mood = mood;
            }
            if (typeof change.note === 'string' && change.note.trim()) {
                const note = change.note.trim().slice(0, 200);
                if (entry.note !== note) touched = true;
                entry.note = note;
            }
        }

        const rawDeltas = change?.stat_deltas && typeof change.stat_deltas === 'object' && !Array.isArray(change.stat_deltas)
            ? change.stat_deltas
            : null;
        const deltaMap = new Map();
        if (rawDeltas) {
            for (const [k, v] of Object.entries(rawDeltas)) {
                const parsed = Number(v);
                if (Number.isFinite(parsed) && parsed !== 0) deltaMap.set(k.trim().toLowerCase(), parsed);
            }
        }

        for (const tmpl of cfg.stats) {
            const current = own(entry.stats, tmpl.name) ? Number(entry.stats[tmpl.name]) : tmpl.baseline;
            const rawDelta = deltaMap.get(tmpl.name.toLowerCase());
            if (rawDelta !== undefined) {
                const clampedDelta = clamp(rawDelta, -tmpl.maxDecreasePerTurn, tmpl.maxIncreasePerTurn);
                const updated = Math.round(clamp(current + clampedDelta, tmpl.min, tmpl.max) * 100) / 100;
                if (updated !== current) touched = true;
                entry.stats[tmpl.name] = updated;
                entry.unchangedTurns[tmpl.name] = 0;
            } else {
                const turns = (own(entry.unchangedTurns, tmpl.name) ? Number(entry.unchangedTurns[tmpl.name]) : 0) + 1;
                if (tmpl.decayAfterTurns > 0 && tmpl.decayStep > 0 && turns >= tmpl.decayAfterTurns && current !== tmpl.baseline) {
                    const diff = tmpl.baseline - current;
                    const step = Math.sign(diff) * Math.min(Math.abs(diff), tmpl.decayStep);
                    entry.stats[tmpl.name] = Math.round(clamp(current + step, tmpl.min, tmpl.max) * 100) / 100;
                    entry.unchangedTurns[tmpl.name] = 0;
                } else {
                    entry.unchangedTurns[tmpl.name] = turns;
                }
            }
        }

        if (touched) applied++;
    }
    return { mental: next, applied };
}

export function statThresholdLabel(statTemplate, value) {
    const thresholds = Array.isArray(statTemplate?.thresholds) ? statTemplate.thresholds : [];
    const match = thresholds.find(t => value >= t.min && value <= t.max);
    if (match) return match.label;
    return `${Math.round(value)}/${statTemplate.max}`;
}

/**
 * Render a compact natural-language prose summary (~100-200 tokens) for main prompt injection.
 * Never dumps raw JSON.
 */
export function buildTrackerPrompt(snapshot, members = [], { groupTracking, mentalTracking, injection } = {}) {
    const gt = groupTrackingSettings(groupTracking);
    const mt = mentalTrackingSettings(mentalTracking);
    const inj = trackerInjectionSettings(injection);
    const lines = [];

    if (gt.enabled && inj.injectGroupState && members.length > 0) {
        const present = [];
        const away = [];
        for (const m of members) {
            const g = snapshot?.group?.[m.avatar] || { status: 'present', location: '', reason: '' };
            if (g.status === 'away') {
                const detail = [g.location ? `at ${g.location}` : '', g.reason].filter(Boolean).join(' — ');
                away.push(detail ? `${m.name} (${detail})` : m.name);
            } else {
                present.push(g.location ? `${m.name} (${g.location})` : m.name);
            }
        }
        const parts = [];
        if (present.length) parts.push(`Present: ${present.join(', ')}.`);
        if (away.length) parts.push(`Away: ${away.join(', ')}.`);
        if (parts.length) lines.push(`Scene presence — ${parts.join(' ')}`);
    }

    if (mt.enabled && inj.injectMentalState && members.length > 0) {
        const cues = [];
        for (const m of members) {
            const cfg = characterMentalConfig(mt, m.avatar);
            if (!cfg.enabled) continue;
            const entry = snapshot?.mental?.[m.avatar];
            if (!entry) continue;
            const statParts = cfg.stats.map(tmpl => {
                const val = own(entry.stats, tmpl.name) ? entry.stats[tmpl.name] : tmpl.baseline;
                return `${tmpl.name}: ${statThresholdLabel(tmpl, val)}`;
            });
            const pieces = [];
            if (entry.mood) pieces.push(`mood ${entry.mood}`);
            if (statParts.length) pieces.push(statParts.join(', '));
            if (entry.note) pieces.push(entry.note);
            if (pieces.length) cues.push(`- ${m.name}: ${pieces.join('; ')}.`);
        }
        if (cues.length) lines.push('Character mental states:\n' + cues.join('\n'));
    }

    if (!lines.length) return '';
    return `[Scene & Character State]\n${lines.join('\n')}\n[/Scene & Character State]`;
}

export function recentTrackerMessages(chat, upToIndex, count = 2) {
    if (!Array.isArray(chat)) return [];
    const n = int(count, 2, 1, 10);
    return chat
        .slice(0, upToIndex + 1)
        .filter(m => m && !m.is_system && typeof m.mes === 'string')
        .slice(-n)
        .map(m => ({ role: m.is_user ? 'user' : 'assistant', speaker: m.name || (m.is_user ? 'User' : 'Character'), text: m.mes.slice(0, 2000) }));
}

export function buildGroupUserPrompt(baseline, members, messages) {
    const roster = members.map(m => {
        const g = baseline.group?.[m.avatar] || { status: 'present', location: '', reason: '' };
        return `- ${m.name}: ${g.status}${g.location ? ` @ ${g.location}` : ''}${g.reason ? ` (${g.reason})` : ''}`;
    }).join('\n');
    const transcript = messages.map(m => `${m.speaker}: ${m.text}`).join('\n\n');
    return `Current group presence:\n${roster}\n\nRecent messages:\n${transcript}\n\nRespond with JSON: {"presence_changes":[{"character":"Name","status":"present|away","location":"short place","reason":"brief note"}]}`;
}

export function buildMentalUserPrompt(baseline, members, messages, mentalSettings) {
    const roster = members
        .filter(m => characterMentalConfig(mentalSettings, m.avatar).enabled)
        .map(m => {
            const cfg = characterMentalConfig(mentalSettings, m.avatar);
            const entry = baseline.mental?.[m.avatar] || { mood: 'Neutral', note: '', stats: {} };
            const statLine = cfg.stats.map(t => `${t.name}=${entry.stats?.[t.name] ?? t.baseline} (bounds ${t.min}..${t.max}, max delta -${t.maxDecreasePerTurn}/+${t.maxIncreasePerTurn})`).join(', ');
            return `- ${m.name}: mood="${entry.mood || 'Neutral'}"${entry.note ? `, note="${entry.note}"` : ''}${statLine ? ` | ${statLine}` : ''}`;
        }).join('\n');
    const transcript = messages.map(m => `${m.speaker}: ${m.text}`).join('\n\n');
    return `Current mental states:\n${roster}\n\nRecent messages:\n${transcript}\n\nRespond with JSON (deltas ONLY, never totals): {"mental_changes":[{"character":"Name","mood":"1-3 words","note":"brief note","stat_deltas":{"StatName":2}}]}`;
}

export function buildCombinedUserPrompt(baseline, members, messages, mentalSettings) {
    const presence = members.map(m => {
        const g = baseline.group?.[m.avatar] || { status: 'present', location: '', reason: '' };
        return `- ${m.name}: ${g.status}${g.location ? ` @ ${g.location}` : ''}`;
    }).join('\n');
    const mental = members
        .filter(m => characterMentalConfig(mentalSettings, m.avatar).enabled)
        .map(m => {
            const cfg = characterMentalConfig(mentalSettings, m.avatar);
            const entry = baseline.mental?.[m.avatar] || { mood: 'Neutral', stats: {} };
            const statLine = cfg.stats.map(t => `${t.name}=${entry.stats?.[t.name] ?? t.baseline} (max delta -${t.maxDecreasePerTurn}/+${t.maxIncreasePerTurn})`).join(', ');
            return `- ${m.name}: mood="${entry.mood || 'Neutral'}"${statLine ? ` | ${statLine}` : ''}`;
        }).join('\n');
    const transcript = messages.map(m => `${m.speaker}: ${m.text}`).join('\n\n');
    return `Current group presence:\n${presence}\n\nCurrent mental states:\n${mental}\n\nRecent messages:\n${transcript}\n\nRespond with JSON only: {"presence_changes":[...],"mental_changes":[...]}`;
}
