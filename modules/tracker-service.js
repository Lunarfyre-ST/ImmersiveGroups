// SPDX-License-Identifier: AGPL-3.0-only
// Runtime orchestrator for Group Tracking (presence/away) and Mental State Tracking (capped deltas).
import { extension_settings, getContext } from '../../../../extensions.js';
import { eventSource, event_types, saveSettingsDebounced } from '../../../../../script.js';
import { extensionName } from '../constants.js';
import {
    routingSettings,
    resolveTaskProfile,
    shouldCombineTrackers,
    parseSidecarJson,
    callSidecarLlm,
} from './llm-routing.js';
import {
    TRACKER_PROMPT_KEY,
    groupTrackingSettings,
    mentalTrackingSettings,
    trackerInjectionSettings,
    characterMentalConfig,
    normalizeSnapshot,
    baselineSnapshotForIndex,
    latestSnapshot,
    writeMessageSnapshot,
    applyGroupDelta,
    applyMentalDelta,
    buildTrackerPrompt,
    recentTrackerMessages,
    buildGroupUserPrompt,
    buildMentalUserPrompt,
    buildCombinedUserPrompt,
} from './tracker-model.js';

const root = () => extension_settings[extensionName] || {};
let installed = false;
let epoch = 0;
let busy = false;
let abortController = null;
let statusText = 'Tracking is off.';
let lastError = '';
let cachedAway = new Set();
let syncingMute = false;
// Fallback snapshot for an empty chat before the first message exists.
const emptyChatSnapshots = new Map();

function currentChatKey() {
    const c = getContext();
    return JSON.stringify([c.groupId ?? null, c.getCurrentChatId?.() ?? null, c.groupId == null ? c.characters?.[c.characterId]?.avatar || '' : null]);
}

export function allChatMembers() {
    const c = getContext();
    const group = c.groups?.find(g => String(g.id) === String(c.groupId));
    if (group) {
        return (group.members || [])
            .filter(a => a && a !== 'prome-user')
            .map(a => c.characters?.find(ch => ch.avatar === a))
            .filter(Boolean);
    }
    const solo = c.characters?.[c.characterId];
    return solo ? [solo] : [];
}

export function isCharacterTrackedAway(avatar) {
    if (!avatar) return false;
    const gt = groupTrackingSettings(root().groupTracking);
    return Boolean(gt.enabled && gt.hideAwayOnStage && cachedAway.has(avatar));
}

function getConfigs() {
    const r = root();
    const routing = routingSettings(r.automationRouting, r.sceneAutomation?.apiProfile);
    const group = groupTrackingSettings(r.groupTracking);
    const mental = mentalTrackingSettings(r.mentalTracking);
    const injection = trackerInjectionSettings(r.trackerInjection);
    r.automationRouting = routing;
    r.groupTracking = group;
    r.mentalTracking = mental;
    r.trackerInjection = injection;
    return { routing, group, mental, injection };
}

function notifyChange() {
    window.dispatchEvent(new Event('ig-tracker-state-change'));
}

function setStatus(text, error = '') {
    statusText = text;
    lastError = error;
    notifyChange();
}

function lastNonSystemMessage(chat) {
    if (!Array.isArray(chat)) return null;
    for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i] && !chat[i].is_system) return { message: chat[i], index: i };
    }
    return null;
}

export function getCurrentTrackerSnapshot() {
    const { mental } = getConfigs();
    const members = allChatMembers();
    const ctx = getContext();
    const chat = ctx.chat || [];
    const key = currentChatKey();
    if (!lastNonSystemMessage(chat) && emptyChatSnapshots.has(key)) {
        return normalizeSnapshot(emptyChatSnapshots.get(key), members, mental);
    }
    return latestSnapshot(chat, members, mental);
}

function refreshAwayCacheAndStage(snapshot) {
    const { group } = getConfigs();
    const nextAway = new Set();
    if (group.enabled) {
        for (const [avatar, entry] of Object.entries(snapshot.group || {})) {
            if (entry?.status === 'away') nextAway.add(avatar);
        }
    }
    const prevList = [...cachedAway].sort().join(',');
    const nextList = [...nextAway].sort().join(',');
    cachedAway = nextAway;

    const ctx = getContext();
    const activeGroup = ctx.groups?.find(g => String(g.id) === String(ctx.groupId));
    let muteChanged = false;
    if (activeGroup && group.enabled && group.syncNativeMute) {
        if (!Array.isArray(activeGroup.disabled_members)) activeGroup.disabled_members = [];
        const before = new Set(activeGroup.disabled_members);
        const updated = activeGroup.disabled_members.filter(a => !Object.prototype.hasOwnProperty.call(snapshot.group || {}, a));
        for (const avatar of nextAway) {
            if (!updated.includes(avatar)) updated.push(avatar);
        }
        const after = new Set(updated);
        if (before.size !== after.size || [...before].some(a => !after.has(a))) {
            activeGroup.disabled_members = updated;
            muteChanged = true;
        }
    }

    if (prevList !== nextList || muteChanged) {
        window.dispatchEvent(new CustomEvent('ig-group-tracking-change', { detail: { away: [...nextAway] } }));
        if (muteChanged && event_types.GROUP_UPDATED && !syncingMute) {
            syncingMute = true;
            try { eventSource.emit?.(event_types.GROUP_UPDATED, activeGroup.id); } catch { /* Optional native emit. */ }
            finally { syncingMute = false; }
        }
    }
}

export function updateTrackerInjection(snapshot = getCurrentTrackerSnapshot()) {
    const { group, mental, injection } = getConfigs();
    const members = allChatMembers();
    const text = buildTrackerPrompt(snapshot, members, { groupTracking: group, mentalTracking: mental, injection });
    getContext().setExtensionPrompt?.(TRACKER_PROMPT_KEY, text, injection.position, injection.depth, false, injection.role);
    return text;
}

function syncAllFromChat() {
    const snap = getCurrentTrackerSnapshot();
    refreshAwayCacheAndStage(snap);
    updateTrackerInjection(snap);
    notifyChange();
}

function cancelInFlight() {
    epoch++;
    abortController?.abort();
    abortController = null;
}

async function persistChat() {
    const ctx = getContext();
    try {
        if (typeof ctx.saveChat === 'function') await ctx.saveChat();
        else if (typeof ctx.saveChatConditional === 'function') await ctx.saveChatConditional();
    } catch { /* Never interrupt chat if saveChat is unavailable in mock/custom environments. */ }
}

async function runForMessageIndex(targetIndex, { manual = false, fromUser = false } = {}) {
    const { routing, group, mental } = getConfigs();
    const isGroupChat = getContext().groupId != null;
    const runGroup = group.enabled && isGroupChat && (manual || !fromUser || group.runOnUserMessage);
    const runMental = mental.enabled && (manual || !fromUser || mental.runOnUserMessage);
    if (!runGroup && !runMental) return false;

    const ctx = getContext();
    const chat = ctx.chat || [];
    const message = chat[targetIndex];
    if (!message || message.is_system) {
        if (manual) setStatus('No message available to track.');
        return false;
    }

    const members = allChatMembers();
    if (!members.length) {
        if (manual) setStatus('Open a character or group chat first.');
        return false;
    }

    const groupProfile = resolveTaskProfile(routing, 'group');
    const mentalProfile = resolveTaskProfile(routing, 'mental');
    if ((runGroup && !groupProfile) && (runMental && !mentalProfile)) {
        setStatus('Select a Connection Profile in LLM Routing Overview to run tracking.');
        return false;
    }

    cancelInFlight();
    const token = epoch;
    const key = currentChatKey();
    const swipe = message.swipe_id;
    const controller = new AbortController();
    abortController = controller;
    busy = true;
    setStatus(manual ? 'Re-running tracker on last turn…' : 'Updating scene & mental state…');

    try {
        const baseline = baselineSnapshotForIndex(chat, targetIndex, members, mental);
        const nextSnapshot = { group: baseline.group, mental: baseline.mental };
        const errors = [];
        let groupApplied = 0;
        let mentalApplied = 0;

        const canCombine = shouldCombineTrackers(routing, runGroup && Boolean(groupProfile), runMental && Boolean(mentalProfile));
        if (canCombine) {
            const count = Math.max(group.recentMessages, mental.recentMessages);
            const recent = recentTrackerMessages(chat, targetIndex, count);
            const maxTokens = Math.max(group.maxTokens, mental.maxTokens);
            const raw = await callSidecarLlm(ctx, {
                profileId: groupProfile,
                systemPrompt: group.combinedPromptTemplate,
                userPrompt: buildCombinedUserPrompt(baseline, members, recent, mental),
                maxTokens,
                signal: controller.signal,
            });
            const parsed = parseSidecarJson(raw);
            const gRes = applyGroupDelta(baseline.group, parsed, members);
            const mRes = applyMentalDelta(baseline.mental, parsed, members, mental);
            nextSnapshot.group = gRes.group;
            nextSnapshot.mental = mRes.mental;
            groupApplied = gRes.applied;
            mentalApplied = mRes.applied;
        } else {
            const jobs = [];
            if (runGroup && groupProfile) {
                const recent = recentTrackerMessages(chat, targetIndex, group.recentMessages);
                jobs.push(
                    callSidecarLlm(ctx, {
                        profileId: groupProfile,
                        systemPrompt: group.promptTemplate,
                        userPrompt: buildGroupUserPrompt(baseline, members, recent),
                        maxTokens: group.maxTokens,
                        signal: controller.signal,
                    }).then(raw => {
                        const parsed = parseSidecarJson(raw);
                        const res = applyGroupDelta(baseline.group, parsed, members);
                        nextSnapshot.group = res.group;
                        groupApplied = res.applied;
                    }).catch(err => { errors.push(`Group tracking: ${err.message}`); }),
                );
            }
            if (runMental && mentalProfile) {
                const recent = recentTrackerMessages(chat, targetIndex, mental.recentMessages);
                jobs.push(
                    callSidecarLlm(ctx, {
                        profileId: mentalProfile,
                        systemPrompt: mental.promptTemplate,
                        userPrompt: buildMentalUserPrompt(baseline, members, recent, mental),
                        maxTokens: mental.maxTokens,
                        signal: controller.signal,
                    }).then(raw => {
                        const parsed = parseSidecarJson(raw);
                        const res = applyMentalDelta(baseline.mental, parsed, members, mental);
                        nextSnapshot.mental = res.mental;
                        mentalApplied = res.applied;
                    }).catch(err => { errors.push(`Mental tracking: ${err.message}`); }),
                );
            }
            await Promise.all(jobs);
        }

        if (token !== epoch || controller.signal.aborted || key !== currentChatKey() || getContext().chat?.[targetIndex] !== message || message.swipe_id !== swipe) {
            return false;
        }

        if (errors.length && !groupApplied && !mentalApplied) {
            setStatus('Tracker failed gracefully (chat unaffected).', errors.join(' | '));
            return false;
        }

        writeMessageSnapshot(message, { ...nextSnapshot, updatedAt: Date.now() });
        refreshAwayCacheAndStage(nextSnapshot);
        updateTrackerInjection(nextSnapshot);
        await persistChat();

        const summary = `Updated (${groupApplied} presence, ${mentalApplied} mental).${errors.length ? ' Partial warning: ' + errors.join(' | ') : ''}`;
        setStatus(summary, errors.join(' | '));
        return true;
    } catch (error) {
        if (!controller.signal.aborted) {
            console.warn('[ImmersiveGroups] Tracker sidecar:', error.message);
            setStatus('Tracker failed gracefully (chat unaffected).', error.message);
        }
        return false;
    } finally {
        if (abortController === controller) abortController = null;
        busy = false;
        notifyChange();
    }
}

function commitManualSnapshot(mutator) {
    const members = allChatMembers();
    const { mental } = getConfigs();
    const ctx = getContext();
    const chat = ctx.chat || [];
    const current = getCurrentTrackerSnapshot();
    const next = normalizeSnapshot(current, members, mental);
    mutator(next, members, mental);
    const last = lastNonSystemMessage(chat);
    if (last) {
        writeMessageSnapshot(last.message, { ...next, updatedAt: Date.now() });
        void persistChat();
    } else {
        emptyChatSnapshots.set(currentChatKey(), next);
    }
    refreshAwayCacheAndStage(next);
    updateTrackerInjection(next);
    notifyChange();
    return next;
}

export function setManualPresence(avatar, { status, location, reason } = {}) {
    return commitManualSnapshot(next => {
        if (!next.group[avatar]) return;
        if (status === 'present' || status === 'away') next.group[avatar].status = status;
        if (typeof location === 'string') next.group[avatar].location = location.trim().slice(0, 80);
        if (typeof reason === 'string') next.group[avatar].reason = reason.trim().slice(0, 160);
    });
}

export function nudgeManualStat(avatar, statName, delta) {
    return commitManualSnapshot((next, _members, mental) => {
        const entry = next.mental[avatar];
        if (!entry) return;
        const cfg = characterMentalConfig(mental, avatar);
        const tmpl = cfg.stats.find(s => s.name === statName);
        if (!tmpl) return;
        const cur = Number(entry.stats[statName] ?? tmpl.baseline);
        const d = Number(delta);
        if (!Number.isFinite(d)) return;
        entry.stats[statName] = Math.round(Math.max(tmpl.min, Math.min(tmpl.max, cur + d)) * 100) / 100;
        entry.unchangedTurns[statName] = 0;
    });
}

export function setManualMental(avatar, { mood, note, statName, statValue } = {}) {
    return commitManualSnapshot((next, _members, mental) => {
        const entry = next.mental[avatar];
        if (!entry) return;
        if (typeof mood === 'string') entry.mood = mood.trim().slice(0, 60);
        if (typeof note === 'string') entry.note = note.trim().slice(0, 200);
        if (typeof statName === 'string' && statValue !== undefined) {
            const cfg = characterMentalConfig(mental, avatar);
            const tmpl = cfg.stats.find(s => s.name === statName);
            const parsed = Number(statValue);
            if (tmpl && Number.isFinite(parsed)) {
                entry.stats[statName] = Math.round(Math.max(tmpl.min, Math.min(tmpl.max, parsed)) * 100) / 100;
                entry.unchangedTurns[statName] = 0;
            }
        }
    });
}

export async function rerunLastTurn() {
    const last = lastNonSystemMessage(getContext().chat || []);
    if (!last) {
        setStatus('No message available to re-run.');
        return false;
    }
    return runForMessageIndex(last.index, { manual: true, fromUser: Boolean(last.message.is_user) });
}

export function getTrackerState() {
    const { group, mental, injection, routing } = getConfigs();
    return {
        members: allChatMembers(),
        snapshot: getCurrentTrackerSnapshot(),
        busy,
        status: statusText,
        lastError,
        group,
        mental,
        injection,
        routing,
    };
}

export function updateTrackerConfig(section, patch) {
    const r = root();
    if (section === 'group') r.groupTracking = groupTrackingSettings({ ...r.groupTracking, ...patch });
    else if (section === 'mental') r.mentalTracking = mentalTrackingSettings({ ...r.mentalTracking, ...patch });
    else if (section === 'injection') r.trackerInjection = trackerInjectionSettings({ ...r.trackerInjection, ...patch });
    saveSettingsDebounced();
    syncAllFromChat();
}

export function setupTrackerService() {
    if (installed) return;
    installed = true;
    getConfigs();

    if (event_types.MESSAGE_RECEIVED) {
        eventSource.on(event_types.MESSAGE_RECEIVED, id => {
            const chat = getContext().chat || [];
            const index = Number.isInteger(Number(id)) ? Number(id) : chat.length - 1;
            if (index >= 0 && chat[index] && !chat[index].is_user && !chat[index].is_system) {
                void runForMessageIndex(index, { manual: false, fromUser: false });
            }
        });
    }
    if (event_types.MESSAGE_SENT) {
        eventSource.on(event_types.MESSAGE_SENT, id => {
            const chat = getContext().chat || [];
            const index = Number.isInteger(Number(id)) ? Number(id) : chat.length - 1;
            if (index >= 0 && chat[index] && chat[index].is_user && !chat[index].is_system) {
                void runForMessageIndex(index, { manual: false, fromUser: true });
            }
        });
    }
    for (const name of ['CHAT_CHANGED', 'GROUP_CHAT_CHANGED']) {
        if (event_types[name]) {
            eventSource.on(event_types[name], () => {
                cancelInFlight();
                syncAllFromChat();
            });
        }
    }
    if (event_types.GROUP_UPDATED) {
        eventSource.on(event_types.GROUP_UPDATED, () => {
            if (syncingMute) return;
            syncAllFromChat();
        });
    }
    for (const name of ['MESSAGE_SWIPED', 'MESSAGE_EDITED', 'MESSAGE_DELETED']) {
        if (event_types[name]) {
            eventSource.on(event_types[name], () => {
                cancelInFlight();
                syncAllFromChat();
            });
        }
    }
    if (event_types.GENERATION_STOPPED) {
        eventSource.on(event_types.GENERATION_STOPPED, cancelInFlight);
    }
    if (event_types.SETTINGS_UPDATED) {
        eventSource.on(event_types.SETTINGS_UPDATED, syncAllFromChat);
    }
    window.addEventListener('ig-routing-change', notifyChange);
    syncAllFromChat();

    return Object.freeze({
        getState: getTrackerState,
        rerunLastTurn,
        setManualPresence,
        nudgeManualStat,
        setManualMental,
        cancel: cancelInFlight,
        previewPrompt: () => updateTrackerInjection(),
    });
}
