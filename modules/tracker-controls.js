// SPDX-License-Identifier: AGPL-3.0-only
// Drawer configurator UI and lightweight mobile-friendly Quick Manual Override controls
// for Group Tracking and Mental State Tracking.
import { extension_settings, getContext } from '../../../../extensions.js';
import { extensionName } from '../constants.js';
import { floatingPanel } from './floating-panel.js';
import {
    DEFAULT_GROUP_PROMPT,
    DEFAULT_MENTAL_PROMPT,
    DEFAULT_COMBINED_PROMPT,
    DEFAULT_MENTAL_STATS,
    characterMentalConfig,
    statThresholdLabel,
    sanitizeStatList,
    buildTrackerPrompt,
} from './tracker-model.js';
import {
    getTrackerState,
    updateTrackerConfig,
    setManualPresence,
    nudgeManualStat,
    setManualMental,
    rerunLastTurn,
} from './tracker-service.js';

const el = (tag, text = '') => { const n = document.createElement(tag); if (text) n.textContent = text; return n; };

function checkbox(labelText, checked, onChange, cls = '') {
    const label = el('label');
    if (cls) label.className = cls;
    const input = el('input');
    input.type = 'checkbox';
    input.checked = Boolean(checked);
    input.addEventListener('change', () => onChange(input.checked));
    label.append(input, el('span', labelText));
    return { label, input };
}

function numberField(labelText, value, min, max, onChange, cls = '') {
    const label = el('label', labelText);
    if (cls) label.className = cls;
    const input = el('input');
    input.type = 'number';
    input.className = 'text_pole';
    input.min = min;
    input.max = max;
    input.value = String(value ?? min);
    input.addEventListener('change', () => onChange(Number(input.value)));
    label.append(input);
    return { label, input };
}

function renderStatEditor(container, stats, onSave) {
    container.replaceChildren();
    const list = el('div');
    list.className = 'ig-tracker-stat-list';

    const commit = next => onSave(sanitizeStatList(next, []));

    stats.forEach((stat, index) => {
        const card = el('div');
        card.className = 'ig-tracker-stat-card';

        const header = el('div');
        header.className = 'ig-tracker-stat-header';
        const nameInput = el('input');
        nameInput.type = 'text';
        nameInput.className = 'text_pole';
        nameInput.maxLength = 40;
        nameInput.value = stat.name;
        nameInput.setAttribute('aria-label', `Stat name ${index + 1}`);
        nameInput.addEventListener('change', () => {
            const copy = structuredClone(stats);
            copy[index].name = nameInput.value.trim() || stat.name;
            commit(copy);
        });
        const removeBtn = el('button', 'Remove');
        removeBtn.type = 'button';
        removeBtn.className = 'menu_button';
        removeBtn.addEventListener('click', () => {
            const copy = structuredClone(stats);
            copy.splice(index, 1);
            commit(copy);
        });
        header.append(nameInput, removeBtn);

        const fields = el('div');
        fields.className = 'ig-tracker-stat-fields';
        const specs = [
            ['Min', 'min', -1000, 1000],
            ['Max', 'max', -1000, 1000],
            ['Baseline', 'baseline', stat.min, stat.max],
            ['Max +/turn', 'maxIncreasePerTurn', 0, 1000],
            ['Max -/turn', 'maxDecreasePerTurn', 0, 1000],
            ['Decay turns', 'decayAfterTurns', 0, 100],
            ['Decay step', 'decayStep', 0, 100],
        ];
        for (const [lbl, key, min, max] of specs) {
            const { label } = numberField(lbl, stat[key], min, max, val => {
                const copy = structuredClone(stats);
                copy[index][key] = val;
                commit(copy);
            });
            fields.append(label);
        }

        const threshDetails = el('details');
        threshDetails.append(el('summary', `Threshold prose labels (${(stat.thresholds || []).length})`));
        const threshList = el('div');
        threshList.className = 'ig-tracker-thresholds';
        (stat.thresholds || []).forEach((t, tIndex) => {
            const row = el('div');
            row.className = 'ig-tracker-threshold-row';
            const lo = el('input'); lo.type = 'number'; lo.className = 'text_pole'; lo.value = String(t.min); lo.setAttribute('aria-label', 'Threshold min');
            const hi = el('input'); hi.type = 'number'; hi.className = 'text_pole'; hi.value = String(t.max); hi.setAttribute('aria-label', 'Threshold max');
            const txt = el('input'); txt.type = 'text'; txt.className = 'text_pole'; txt.maxLength = 60; txt.value = t.label; txt.placeholder = 'Prose label'; txt.setAttribute('aria-label', 'Threshold label');
            const del = el('button', '×'); del.type = 'button'; del.className = 'menu_button'; del.setAttribute('aria-label', 'Delete threshold');
            const updateT = () => {
                const copy = structuredClone(stats);
                copy[index].thresholds[tIndex] = { min: Number(lo.value), max: Number(hi.value), label: txt.value };
                commit(copy);
            };
            lo.addEventListener('change', updateT);
            hi.addEventListener('change', updateT);
            txt.addEventListener('change', updateT);
            del.addEventListener('click', () => {
                const copy = structuredClone(stats);
                copy[index].thresholds.splice(tIndex, 1);
                commit(copy);
            });
            row.append(lo, hi, txt, del);
            threshList.append(row);
        });
        const addThresh = el('button', '+ Add threshold');
        addThresh.type = 'button';
        addThresh.className = 'menu_button';
        addThresh.addEventListener('click', () => {
            const copy = structuredClone(stats);
            copy[index].thresholds = [...(copy[index].thresholds || []), { min: stat.min, max: stat.max, label: 'Neutral' }];
            commit(copy);
        });
        threshDetails.append(threshList, addThresh);

        card.append(header, fields, threshDetails);
        list.append(card);
    });

    const addStat = el('button', '+ Add stat');
    addStat.type = 'button';
    addStat.className = 'menu_button';
    addStat.addEventListener('click', () => {
        const copy = structuredClone(stats);
        let n = copy.length + 1;
        while (copy.some(s => s.name.toLowerCase() === `stat ${n}`)) n++;
        copy.push({
            name: `Stat ${n}`,
            min: 0,
            max: 100,
            baseline: 50,
            maxIncreasePerTurn: 5,
            maxDecreasePerTurn: 5,
            decayAfterTurns: 0,
            decayStep: 0,
            thresholds: [
                { min: 0, max: 33, label: 'Low' },
                { min: 34, max: 66, label: 'Moderate' },
                { min: 67, max: 100, label: 'High' },
            ],
        });
        commit(copy);
    });

    container.append(list, addStat);
}

const expandedCards = new Map();
let awayGroupOpen = false;

function statKind(name) {
    const k = String(name || '').trim().toLowerCase();
    if (k.includes('trust') || k.includes('loyal')) return 'trust';
    if (k.includes('stress') || k.includes('fear') || k.includes('anger') || k.includes('anxi')) return 'stress';
    if (k.includes('compos') || k.includes('calm') || k.includes('focus') || k.includes('resolve')) return 'composure';
    if (k.includes('affect') || k.includes('love') || k.includes('warm') || k.includes('bond')) return 'affection';
    return 'custom';
}

function statIconClass(kind) {
    return {
        trust: 'fa-shield-halved',
        stress: 'fa-bolt',
        composure: 'fa-gem',
        affection: 'fa-heart',
        custom: 'fa-sliders',
    }[kind] || 'fa-sliders';
}

function initialsFor(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return String(name || '?').trim().slice(0, 2).toUpperCase() || '?';
}

function accentIndex(avatar) {
    let hash = 0;
    for (const ch of String(avatar || '')) hash = (hash * 31 + ch.charCodeAt(0)) % 5;
    return String(Math.abs(hash));
}

function pct(value, min, max) {
    if (max <= min) return 0;
    return Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
}

function buildCharacterCard(member, state, isGroupChat, defaultExpanded, rerender) {
    const gEntry = state.snapshot.group?.[member.avatar] || { status: 'present', location: '', reason: '' };
    const mEntry = state.snapshot.mental?.[member.avatar] || { mood: 'Neutral', note: '', stats: {} };
    const mCfg = characterMentalConfig(state.mental, member.avatar);
    const isExpanded = expandedCards.has(member.avatar) ? expandedCards.get(member.avatar) : defaultExpanded;
    const isAway = gEntry.status === 'away';

    const card = el('article');
    card.className = 'ig-tracker-quick-card';
    card.dataset.status = gEntry.status;

    const top = el('div');
    top.className = 'ig-tracker-card-top';

    const toggleExpand = () => {
        expandedCards.set(member.avatar, !isExpanded);
        rerender();
    };

    const avatarBtn = el('button', initialsFor(member.name));
    avatarBtn.type = 'button';
    avatarBtn.className = 'ig-tracker-avatar';
    avatarBtn.dataset.accent = accentIndex(member.avatar);
    avatarBtn.setAttribute('aria-label', `Toggle ${member.name} details`);
    avatarBtn.addEventListener('click', toggleExpand);

    const main = el('div');
    main.className = 'ig-tracker-card-main';

    const titlebar = el('div');
    titlebar.className = 'ig-tracker-card-titlebar';

    const ident = el('div');
    ident.className = 'ig-tracker-card-ident';
    const nameBtn = el('button', member.name);
    nameBtn.type = 'button';
    nameBtn.className = 'ig-tracker-name-btn';
    nameBtn.addEventListener('click', toggleExpand);
    ident.append(nameBtn);

    if (isGroupChat) {
        const locText = `${isAway ? 'Away' : 'Present'}${gEntry.location ? ` · ${gEntry.location}` : ''}`;
        const locPill = el('button', locText);
        locPill.type = 'button';
        locPill.className = 'ig-tracker-loc-pill';
        locPill.dataset.status = gEntry.status;
        locPill.title = 'Click to toggle Present / Away';
        locPill.addEventListener('click', () => {
            setManualPresence(member.avatar, { status: isAway ? 'present' : 'away' });
        });
        ident.append(locPill);
    }

    const chevronBtn = el('button');
    chevronBtn.type = 'button';
    chevronBtn.className = 'ig-tracker-chevron-btn';
    chevronBtn.setAttribute('aria-label', `Toggle ${member.name} details`);
    chevronBtn.setAttribute('aria-expanded', String(isExpanded));
    const chevIcon = el('i');
    chevIcon.className = 'fa-solid fa-chevron-down';
    chevIcon.setAttribute('aria-hidden', 'true');
    chevronBtn.append(chevIcon);
    chevronBtn.addEventListener('click', toggleExpand);

    titlebar.append(ident, chevronBtn);
    main.append(titlebar);

    const moodLine = el('div');
    moodLine.className = 'ig-tracker-mood-line';
    if (mCfg.enabled) {
        const moodChip = el('label');
        moodChip.className = 'ig-tracker-mood-chip';
        const spark = el('i');
        spark.className = 'fa-solid fa-sparkles';
        spark.setAttribute('aria-hidden', 'true');
        spark.textContent = '✦';
        spark.className = '';
        const moodInput = el('input');
        moodInput.type = 'text';
        moodInput.maxLength = 60;
        moodInput.placeholder = 'Mood';
        moodInput.value = mEntry.mood || 'Neutral';
        moodInput.setAttribute('aria-label', `${member.name} mood`);
        moodInput.addEventListener('change', () => setManualMental(member.avatar, { mood: moodInput.value }));
        moodChip.append(spark, moodInput);
        moodLine.append(moodChip);
    }
    const noteText = mEntry.note || gEntry.reason;
    if (noteText && !isExpanded) {
        const noteSpan = el('span', noteText);
        noteSpan.className = 'ig-tracker-note';
        moodLine.append(noteSpan);
    }
    if (moodLine.childNodes.length) main.append(moodLine);
    if (noteText && isExpanded) {
        const noteP = el('p', noteText);
        noteP.className = 'ig-tracker-note';
        main.append(noteP);
    }

    top.append(avatarBtn, main);
    card.append(top);

    if (isExpanded) {
        const body = el('div');
        body.className = 'ig-tracker-card-body';

        if (isGroupChat) {
            const locRow = el('label');
            locRow.className = 'ig-tracker-loc-editor';
            locRow.append(el('span', 'Location'));
            const locInput = el('input');
            locInput.type = 'text';
            locInput.maxLength = 80;
            locInput.placeholder = 'e.g. Guild Hall, Courtyard';
            locInput.value = gEntry.location || '';
            locInput.setAttribute('aria-label', `${member.name} location`);
            locInput.addEventListener('change', () => setManualPresence(member.avatar, { location: locInput.value }));
            locRow.append(locInput);
            body.append(locRow);
        }

        if (mCfg.enabled) {
            for (const stat of mCfg.stats) {
                const val = Number(mEntry.stats?.[stat.name] ?? stat.baseline);
                const kind = statKind(stat.name);
                const step = Math.max(1, Math.min(stat.maxIncreasePerTurn || 1, stat.maxDecreasePerTurn || 1, 5));
                const fillPct = pct(val, stat.min, stat.max);
                const basePct = pct(stat.baseline, stat.min, stat.max);

                const row = el('div');
                row.className = 'ig-tracker-stat-row';

                const statTop = el('div');
                statTop.className = 'ig-tracker-stat-top';

                const lbl = el('div');
                lbl.className = 'ig-tracker-stat-label';
                const icon = el('i');
                icon.className = `fa-solid ${statIconClass(kind)} ig-tracker-stat-icon`;
                icon.dataset.kind = kind;
                icon.setAttribute('aria-hidden', 'true');
                const badge = el('span', statThresholdLabel(stat, val));
                badge.className = 'ig-tracker-badge';
                badge.dataset.kind = kind;
                lbl.append(icon, el('span', stat.name), badge);

                const stepper = el('div');
                stepper.className = 'ig-tracker-stepper';
                const dec = el('button', '−');
                dec.type = 'button';
                dec.className = 'ig-tracker-nudge-btn';
                dec.setAttribute('aria-label', `Decrease ${member.name} ${stat.name}`);
                dec.addEventListener('click', () => nudgeManualStat(member.avatar, stat.name, -step));

                const valEl = el('span', String(Math.round(val)));
                valEl.className = 'ig-tracker-stat-val';

                const inc = el('button', '+');
                inc.type = 'button';
                inc.className = 'ig-tracker-nudge-btn';
                inc.setAttribute('aria-label', `Increase ${member.name} ${stat.name}`);
                inc.addEventListener('click', () => nudgeManualStat(member.avatar, stat.name, step));

                stepper.append(dec, valEl, inc);
                statTop.append(lbl, stepper);

                const track = el('div');
                track.className = 'ig-stat-track';
                track.setAttribute('role', 'slider');
                track.setAttribute('aria-label', `${member.name} ${stat.name}`);
                track.setAttribute('aria-valuemin', String(stat.min));
                track.setAttribute('aria-valuemax', String(stat.max));
                track.setAttribute('aria-valuenow', String(Math.round(val)));

                const fill = el('div');
                fill.className = `ig-stat-fill${kind === 'stress' && fillPct > 70 ? ' is-danger' : ''}`;
                fill.dataset.kind = kind;
                fill.style.width = `${fillPct}%`;
                const tex = el('div');
                tex.className = 'ig-stat-texture';
                fill.append(tex);
                track.append(fill);

                for (const mark of [25, 50, 75]) {
                    const tick = el('div');
                    tick.className = 'ig-track-tick';
                    tick.style.left = `${mark}%`;
                    track.append(tick);
                }
                const baseTick = el('div');
                baseTick.className = 'ig-baseline-tick';
                baseTick.style.left = `${basePct}%`;
                baseTick.title = `Baseline: ${stat.baseline}`;
                track.append(baseTick);

                // Smooth click/drag scrubbing on the stat bar
                const valueFromPointer = clientX => {
                    const rect = track.getBoundingClientRect();
                    const ratio = rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
                    return Math.round(stat.min + ratio * (stat.max - stat.min));
                };
                track.addEventListener('pointerdown', event => {
                    event.preventDefault();
                    track.setPointerCapture?.(event.pointerId);
                    let latest = valueFromPointer(event.clientX);
                    const preview = v => {
                        valEl.textContent = String(v);
                        fill.style.width = `${pct(v, stat.min, stat.max)}%`;
                        badge.textContent = statThresholdLabel(stat, v);
                    };
                    preview(latest);
                    const onMove = moveEvent => { latest = valueFromPointer(moveEvent.clientX); preview(latest); };
                    const onUp = () => {
                        track.removeEventListener('pointermove', onMove);
                        track.removeEventListener('pointerup', onUp);
                        track.removeEventListener('pointercancel', onUp);
                        setManualMental(member.avatar, { statName: stat.name, statValue: latest });
                    };
                    track.addEventListener('pointermove', onMove);
                    track.addEventListener('pointerup', onUp);
                    track.addEventListener('pointercancel', onUp);
                });

                row.append(statTop, track);
                body.append(row);
            }
        }
        card.append(body);
    }

    return card;
}

function renderQuickPanel(host, { showDrawerToolbar = true } = {}) {
    if (!host) return;
    const state = getTrackerState();
    const rerender = () => renderQuickPanel(host, { showDrawerToolbar });
    host.replaceChildren();

    const wrap = el('div');
    wrap.className = 'ig-tracker-quick-panel';

    const anyEnabled = state.group.enabled || state.mental.enabled;
    if (showDrawerToolbar) {
        const bar = el('div');
        bar.className = 'ig-tracker-drawer-bar';
        const rerun = el('button');
        rerun.type = 'button';
        rerun.className = `ig-tracker-rerun-btn${state.busy ? ' is-spinning' : ''}`;
        rerun.disabled = state.busy || !anyEnabled;
        const icon = el('i'); icon.className = 'fa-solid fa-rotate-right'; icon.setAttribute('aria-hidden', 'true');
        rerun.append(icon, el('span', state.busy ? 'Running…' : 'Re-run Last Turn'));
        rerun.addEventListener('click', () => { void rerunLastTurn(); });
        const statusEl = el('small', state.lastError ? `${state.status} (${state.lastError})` : state.status);
        statusEl.setAttribute('role', 'status');
        bar.append(rerun, statusEl);
        wrap.append(bar);
    }

    if (!state.members.length) {
        const empty = el('div', 'Open a character or group chat to view or adjust presence and mental states.');
        empty.className = 'ig-tracker-empty';
        wrap.append(empty);
        host.append(wrap);
        return;
    }

    const isGroupChat = getContext().groupId != null;

    if (isGroupChat) {
        const strip = el('section');
        strip.className = 'ig-tracker-presence-strip';
        const head = el('div');
        head.className = 'ig-tracker-presence-head';
        const title = el('span');
        title.className = 'ig-tracker-presence-title';
        const pin = el('i'); pin.className = 'fa-solid fa-location-dot'; pin.setAttribute('aria-hidden', 'true');
        title.append(pin, document.createTextNode('Scene Presence'));
        head.append(title, el('span', 'Tap pill to toggle Present / Away'));

        const pills = el('div');
        pills.className = 'ig-tracker-presence-pills';
        for (const member of state.members) {
            const gEntry = state.snapshot.group?.[member.avatar] || { status: 'present', location: '' };
            const btn = el('button');
            btn.type = 'button';
            btn.className = 'ig-tracker-presence-pill';
            btn.dataset.status = gEntry.status;
            const dot = el('span'); dot.className = 'ig-pill-dot';
            btn.append(dot, el('span', member.name));
            if (gEntry.location) {
                const loc = el('span', `· ${gEntry.location}`);
                loc.className = 'ig-pill-loc';
                btn.append(loc);
            }
            btn.addEventListener('click', () => {
                const nextStatus = gEntry.status === 'away' ? 'present' : 'away';
                if (nextStatus === 'present') expandedCards.set(member.avatar, true);
                setManualPresence(member.avatar, { status: nextStatus });
            });
            pills.append(btn);
        }
        strip.append(head, pills);
        wrap.append(strip);
    }

    const scroll = el('div');
    scroll.className = 'ig-tracker-cards-scroll';

    const presentMembers = isGroupChat
        ? state.members.filter(m => (state.snapshot.group?.[m.avatar]?.status || 'present') !== 'away')
        : state.members;
    const awayMembers = isGroupChat
        ? state.members.filter(m => state.snapshot.group?.[m.avatar]?.status === 'away')
        : [];

    if (!presentMembers.length) {
        const empty = el('div', 'No characters currently marked Present in this scene.');
        empty.className = 'ig-tracker-empty';
        scroll.append(empty);
    } else {
        presentMembers.forEach((member, idx) => {
            scroll.append(buildCharacterCard(member, state, isGroupChat, idx === 0, rerender));
        });
    }

    if (awayMembers.length) {
        const awayGroup = el('details');
        awayGroup.className = 'ig-tracker-away-group';
        awayGroup.open = awayGroupOpen;
        awayGroup.addEventListener('toggle', () => { awayGroupOpen = awayGroup.open; });
        const summary = el('summary');
        const left = el('span', `• Away (${awayMembers.length})`);
        const chev = el('i'); chev.className = 'fa-solid fa-chevron-down'; chev.setAttribute('aria-hidden', 'true');
        summary.append(left, chev);
        const awayBody = el('div');
        awayBody.className = 'ig-tracker-away-body';
        awayMembers.forEach(member => {
            awayBody.append(buildCharacterCard(member, state, isGroupChat, false, rerender));
        });
        awayGroup.append(summary, awayBody);
        scroll.append(awayGroup);
    }

    wrap.append(scroll);
    host.append(wrap);
}

export function setupTrackerControls() {
    const groupHost = document.getElementById('ig-group-tracking-host');
    const mentalHost = document.getElementById('ig-mental-tracking-host');
    const injectionHost = document.getElementById('ig-tracker-injection-host');
    const drawerQuickHost = document.querySelector('#ig-tracker-quick-drawer-host [data-ig-tracker-quick-body]');
    if (!groupHost || !mentalHost || !injectionHost) return;

    let selectedChar = '';

    // 1. Group Tracking section
    groupHost.append(el('h4', 'Group Tracking (Presence & Away)'));
    groupHost.append(el('small', 'Tracks each group member’s present/away status, location, and reason asynchronously after turns using delta-only JSON.'));
    const gEnable = checkbox('Enable Group Tracking', false, v => updateTrackerConfig('group', { enabled: v }));
    const gUser = checkbox('Also run after user messages (MESSAGE_SENT)', false, v => updateTrackerConfig('group', { runOnUserMessage: v }), 'ig-adv');
    const gMute = checkbox('Sync "away" characters with SillyTavern native group mute (disabled_members)', true, v => updateTrackerConfig('group', { syncNativeMute: v }));
    const gStage = checkbox('Hide "away" characters on stage & quick-pick bar', true, v => updateTrackerConfig('group', { hideAwayOnStage: v }));
    const gGrid = el('div'); gGrid.className = 'ig-tracker-grid ig-adv';
    const gRecent = numberField('Recent messages (1–10)', 2, 1, 10, v => updateTrackerConfig('group', { recentMessages: v }));
    const gTokens = numberField('Max output tokens (64–2048)', 256, 64, 2048, v => updateTrackerConfig('group', { maxTokens: v }));
    gGrid.append(gRecent.label, gTokens.label);

    const gPromptDetails = el('details'); gPromptDetails.className = 'ig-tracker-prompt-details ig-adv';
    gPromptDetails.append(el('summary', 'Advanced Prompt Templates (Group & Combined)'));
    const gPromptBody = el('div');
    const gPromptArea = el('textarea'); gPromptArea.className = 'text_pole'; gPromptArea.rows = 6; gPromptArea.maxLength = 6000;
    gPromptArea.addEventListener('change', () => updateTrackerConfig('group', { promptTemplate: gPromptArea.value }));
    const gPromptLabel = el('label', 'Group Tracking system prompt'); gPromptLabel.append(gPromptArea);
    const cPromptArea = el('textarea'); cPromptArea.className = 'text_pole'; cPromptArea.rows = 6; cPromptArea.maxLength = 6000;
    cPromptArea.addEventListener('change', () => updateTrackerConfig('group', { combinedPromptTemplate: cPromptArea.value }));
    const cPromptLabel = el('label', 'Combined Group + Mental system prompt'); cPromptLabel.append(cPromptArea);
    const gResetPrompts = el('button', 'Restore default Group / Combined prompts'); gResetPrompts.type = 'button'; gResetPrompts.className = 'menu_button';
    gResetPrompts.addEventListener('click', () => updateTrackerConfig('group', { promptTemplate: DEFAULT_GROUP_PROMPT, combinedPromptTemplate: DEFAULT_COMBINED_PROMPT }));
    gPromptBody.append(gPromptLabel, cPromptLabel, gResetPrompts);
    gPromptDetails.append(gPromptBody);
    groupHost.append(gEnable.label, gUser.label, gMute.label, gStage.label, gGrid, gPromptDetails);

    // 2. Mental State Tracking section
    mentalHost.append(el('h4', 'Mental State Tracking (Capped Nudges)'));
    mentalHost.append(el('small', 'Tracks mood, shift notes, and bounded numeric stats. All LLM deltas are strictly clamped in JavaScript to per-turn increase/decrease caps before applying.'));
    const mEnable = checkbox('Enable Mental State Tracking', false, v => updateTrackerConfig('mental', { enabled: v }));
    const mUser = checkbox('Also run after user messages (MESSAGE_SENT)', false, v => updateTrackerConfig('mental', { runOnUserMessage: v }), 'ig-adv');
    const mGrid = el('div'); mGrid.className = 'ig-tracker-grid ig-adv';
    const mRecent = numberField('Recent messages (1–10)', 2, 1, 10, v => updateTrackerConfig('mental', { recentMessages: v }));
    const mTokens = numberField('Max output tokens (64–2048)', 384, 64, 2048, v => updateTrackerConfig('mental', { maxTokens: v }));
    mGrid.append(mRecent.label, mTokens.label);

    const globalPresetDetails = el('details'); globalPresetDetails.className = 'ig-tracker-prompt-details';
    globalPresetDetails.append(el('summary', 'Global Default Stat Preset & Threshold Labels'));
    const globalPresetBody = el('div');
    const globalStatHost = el('div');
    const resetGlobalStats = el('button', 'Restore default stat preset'); resetGlobalStats.type = 'button'; resetGlobalStats.className = 'menu_button';
    resetGlobalStats.addEventListener('click', () => updateTrackerConfig('mental', { defaultStats: structuredClone(DEFAULT_MENTAL_STATS) }));
    globalPresetBody.append(globalStatHost, resetGlobalStats);
    globalPresetDetails.append(globalPresetBody);

    const charDetails = el('details'); charDetails.className = 'ig-tracker-prompt-details';
    charDetails.append(el('summary', 'Per-Character Configurator'));
    const charBody = el('div'); charBody.className = 'ig-tracker-char-config';
    const charSelectLabel = el('label', 'Character');
    const charSelect = el('select'); charSelect.className = 'text_pole'; charSelect.setAttribute('aria-label', 'Mental tracking character override');
    charSelectLabel.append(charSelect);
    const charControlsHost = el('div');
    charBody.append(charSelectLabel, charControlsHost);
    charDetails.append(charBody);

    const mPromptDetails = el('details'); mPromptDetails.className = 'ig-tracker-prompt-details ig-adv';
    mPromptDetails.append(el('summary', 'Advanced Prompt Templates (Mental State)'));
    const mPromptBody = el('div');
    const mPromptArea = el('textarea'); mPromptArea.className = 'text_pole'; mPromptArea.rows = 6; mPromptArea.maxLength = 6000;
    mPromptArea.addEventListener('change', () => updateTrackerConfig('mental', { promptTemplate: mPromptArea.value }));
    const mPromptLabel = el('label', 'Mental State system prompt'); mPromptLabel.append(mPromptArea);
    const mResetPrompt = el('button', 'Restore default Mental prompt'); mResetPrompt.type = 'button'; mResetPrompt.className = 'menu_button';
    mResetPrompt.addEventListener('click', () => updateTrackerConfig('mental', { promptTemplate: DEFAULT_MENTAL_PROMPT }));
    mPromptBody.append(mPromptLabel, mResetPrompt);
    mPromptDetails.append(mPromptBody);

    mentalHost.append(mEnable.label, mUser.label, mGrid, globalPresetDetails, charDetails, mPromptDetails);

    // 3. Prompt Injection section
    injectionHost.append(el('h4', 'Tracker Prompt Injection'));
    injectionHost.append(el('small', 'Injects a compact natural-language prose cue into the main chat prompt (never raw JSON).'));
    const iGroup = checkbox('Inject Group State (Present / Away & locations)', true, v => updateTrackerConfig('injection', { injectGroupState: v }));
    const iMental = checkbox('Inject Mental State (mood & translated threshold cues)', true, v => updateTrackerConfig('injection', { injectMentalState: v }));
    const iGrid = el('div'); iGrid.className = 'ig-tracker-grid ig-adv';
    const iPosLabel = el('label', 'Placement');
    const iPos = el('select'); iPos.className = 'text_pole';
    for (const [val, lbl] of [['1', 'In-chat @ Depth'], ['0', 'After Main Prompt'], ['2', 'Before Main Prompt']]) iPos.append(new Option(lbl, val));
    iPos.addEventListener('change', () => updateTrackerConfig('injection', { position: Number(iPos.value) }));
    iPosLabel.append(iPos);
    const iDepth = numberField('Depth (in-chat)', 1, 0, 1000, v => updateTrackerConfig('injection', { depth: v }));
    const iRoleLabel = el('label', 'Role');
    const iRole = el('select'); iRole.className = 'text_pole';
    for (const [val, lbl] of [['0', 'System'], ['1', 'User'], ['2', 'Assistant']]) iRole.append(new Option(lbl, val));
    iRole.addEventListener('change', () => updateTrackerConfig('injection', { role: Number(iRole.value) }));
    iRoleLabel.append(iRole);
    iGrid.append(iPosLabel, iDepth.label, iRoleLabel);

    const previewDetails = el('details'); previewDetails.className = 'ig-tracker-prompt-details';
    previewDetails.append(el('summary', 'Preview Injected Prose'));
    const previewPre = el('pre');
    previewDetails.append(previewPre);
    injectionHost.append(iGroup.label, iMental.label, iGrid, previewDetails);

    // 4. Compact stage toolbar Quick Override floating panel (glassmorphic header + prototype layout)
    let stageToggle = null, stagePopoverBody = null, stagePopup = null;
    let stageStatusPill = null, stageStatusText = null, stageSubtext = null, stageRerunBtn = null;
    const toolsHost = document.getElementById('ig-stage-tools');
    if (toolsHost && !document.getElementById('ig-tracker-quick-toggle')) {
        stageToggle = el('button');
        stageToggle.type = 'button';
        stageToggle.id = 'ig-tracker-quick-toggle';
        stageToggle.className = 'prome-stage-button';
        stageToggle.title = 'Presence & Mental State overrides';
        stageToggle.setAttribute('aria-label', 'Presence and Mental State overrides');
        stageToggle.innerHTML = '<i class="fa-solid fa-eye" aria-hidden="true"></i>';
        stageToggle.hidden = true;
        toolsHost.append(stageToggle);

        const pop = el('section');
        pop.className = 'ig-tracker-popover';
        pop.setAttribute('aria-label', 'Presence and Mental State overrides');

        const popHeader = el('header');
        popHeader.className = 'ig-tracker-modal-header';

        const headerLeft = el('div');
        headerLeft.className = 'ig-tracker-header-left';
        const eyeBadge = el('div');
        eyeBadge.className = 'ig-tracker-eye-badge';
        eyeBadge.innerHTML = '<i class="fa-solid fa-eye" aria-hidden="true"></i>';

        const headerMeta = el('div');
        headerMeta.className = 'ig-tracker-header-meta';
        headerMeta.append(el('h4', 'Presence & Mental State'));
        const subRow = el('div');
        subRow.className = 'ig-tracker-header-sub';
        stageStatusPill = el('span');
        stageStatusPill.className = 'ig-tracker-active-pill';
        stageStatusPill.dataset.state = 'off';
        const dot = el('span'); dot.className = 'ig-tracker-dot';
        stageStatusText = el('span', 'Off');
        stageStatusPill.append(dot, stageStatusText);
        stageSubtext = el('span', '');
        stageSubtext.className = 'ig-tracker-subtext';
        subRow.append(stageStatusPill, stageSubtext);
        headerMeta.append(subRow);
        headerLeft.append(eyeBadge, headerMeta);

        const headerActions = el('div');
        headerActions.className = 'ig-tracker-header-actions';
        stageRerunBtn = el('button');
        stageRerunBtn.type = 'button';
        stageRerunBtn.className = 'ig-tracker-rerun-btn';
        stageRerunBtn.title = 'Re-run Tracker on Last Turn';
        const rerunIcon = el('i'); rerunIcon.className = 'fa-solid fa-rotate-right'; rerunIcon.setAttribute('aria-hidden', 'true');
        stageRerunBtn.append(rerunIcon, el('span', 'Re-run'));
        stageRerunBtn.addEventListener('click', () => { void rerunLastTurn(); });

        const closeBtn = el('button', '×');
        closeBtn.type = 'button';
        closeBtn.className = 'ig-tracker-close-btn';
        closeBtn.setAttribute('aria-label', 'Close tracker panel');
        headerActions.append(stageRerunBtn, closeBtn);

        popHeader.append(headerLeft, headerActions);
        stagePopoverBody = el('div');
        stagePopoverBody.className = 'ig-tracker-quick-panel';
        pop.append(popHeader, stagePopoverBody);

        stagePopup = floatingPanel(stageToggle, pop, { allowOverlap: true });
        closeBtn.addEventListener('click', () => stagePopup.close(true));
        stageToggle.addEventListener('click', () => {
            if (stagePopup.isOpen) { stagePopup.close(); return; }
            renderQuickPanel(stagePopoverBody, { showDrawerToolbar: false });
            stagePopup.open();
        });
    }

    function renderCharacterOverride(mental) {
        charControlsHost.replaceChildren();
        const chars = (getContext().characters || []).filter(c => c?.avatar);
        const sig = JSON.stringify(chars.map(c => [c.avatar, c.name]));
        if (charSelect.dataset.signature !== sig && document.activeElement !== charSelect) {
            charSelect.replaceChildren(new Option('Choose a character…', ''), ...chars.map(c => new Option(c.name, c.avatar)));
            charSelect.dataset.signature = sig;
        }
        if (selectedChar && !chars.some(c => c.avatar === selectedChar)) selectedChar = '';
        if (document.activeElement !== charSelect) charSelect.value = selectedChar;
        if (!selectedChar) {
            charControlsHost.append(el('small', 'Select a character to customize whether tracking is enabled or define character-specific stats and threshold labels.'));
            return;
        }
        const cfg = characterMentalConfig(mental, selectedChar);
        const saveChar = next => {
            const configs = { ...(mental.characterConfigs || {}) };
            configs[selectedChar] = next;
            updateTrackerConfig('mental', { characterConfigs: configs });
        };
        const en = checkbox('Enable Mental State Tracking for this character', cfg.enabled, v => saveChar({ ...cfg, enabled: v }));
        const custom = checkbox('Use custom stat list (override global preset)', cfg.useCustomStats, v => {
            saveChar({ ...cfg, useCustomStats: v, stats: v && !cfg.stats.length ? structuredClone(mental.defaultStats) : cfg.stats });
        });
        charControlsHost.append(en.label, custom.label);

        if (cfg.useCustomStats) {
            const statHost = el('div');
            renderStatEditor(statHost, cfg.stats, nextStats => saveChar({ ...cfg, useCustomStats: true, stats: nextStats }));
            charControlsHost.append(statHost);
        }

        const resetChar = el('button', 'Reset character to global defaults');
        resetChar.type = 'button';
        resetChar.className = 'menu_button';
        resetChar.addEventListener('click', () => {
            const configs = { ...(mental.characterConfigs || {}) };
            delete configs[selectedChar];
            updateTrackerConfig('mental', { characterConfigs: configs });
        });
        charControlsHost.append(resetChar);
    }

    charSelect.addEventListener('change', () => {
        selectedChar = charSelect.value;
        renderCharacterOverride(getTrackerState().mental);
    });

    function sync() {
        const state = getTrackerState();
        const { group, mental, injection } = state;
        gEnable.input.checked = group.enabled;
        gUser.input.checked = group.runOnUserMessage;
        gMute.input.checked = group.syncNativeMute;
        gStage.input.checked = group.hideAwayOnStage;
        if (document.activeElement !== gRecent.input) gRecent.input.value = String(group.recentMessages);
        if (document.activeElement !== gTokens.input) gTokens.input.value = String(group.maxTokens);
        if (document.activeElement !== gPromptArea) gPromptArea.value = group.promptTemplate;
        if (document.activeElement !== cPromptArea) cPromptArea.value = group.combinedPromptTemplate;

        mEnable.input.checked = mental.enabled;
        mUser.input.checked = mental.runOnUserMessage;
        if (document.activeElement !== mRecent.input) mRecent.input.value = String(mental.recentMessages);
        if (document.activeElement !== mTokens.input) mTokens.input.value = String(mental.maxTokens);
        if (document.activeElement !== mPromptArea) mPromptArea.value = mental.promptTemplate;
        renderStatEditor(globalStatHost, mental.defaultStats, nextStats => updateTrackerConfig('mental', { defaultStats: nextStats }));
        renderCharacterOverride(mental);

        iGroup.input.checked = injection.injectGroupState;
        iMental.input.checked = injection.injectMentalState;
        if (document.activeElement !== iPos) iPos.value = String(injection.position);
        if (document.activeElement !== iDepth.input) iDepth.input.value = String(injection.depth);
        if (document.activeElement !== iRole) iRole.value = String(injection.role);
        previewPre.textContent = buildTrackerPrompt(state.snapshot, state.members, { groupTracking: group, mentalTracking: mental, injection }) || 'No tracker prompt is currently injected (enable Group or Mental tracking above).';

        const anyTracking = group.enabled || mental.enabled;
        if (stageToggle) {
            const rootSettings = extension_settings[extensionName] || {};
            stageToggle.hidden = !rootSettings.enableVN_UI || rootSettings.sheldCharacterControls === false || !anyTracking;
            if (stageToggle.hidden) stagePopup?.close();
        }
        if (stageStatusPill && stageStatusText && stageSubtext && stageRerunBtn) {
            stageStatusPill.dataset.state = state.busy ? 'busy' : anyTracking ? 'on' : 'off';
            stageStatusText.textContent = state.busy ? 'Running…' : anyTracking ? 'Active' : 'Off';
            const turns = (getContext().chat || []).filter(m => m && !m.is_system).length;
            const firstLoc = state.members.map(m => state.snapshot.group?.[m.avatar]?.location).find(Boolean) || '';
            stageSubtext.textContent = [firstLoc, turns ? `Turn ${turns}` : ''].filter(Boolean).join(' · ') || state.status;
            stageRerunBtn.disabled = state.busy || !anyTracking;
            stageRerunBtn.classList.toggle('is-spinning', state.busy);
        }
        if (drawerQuickHost) renderQuickPanel(drawerQuickHost, { showDrawerToolbar: true });
        if (stagePopup?.isOpen && stagePopoverBody) renderQuickPanel(stagePopoverBody, { showDrawerToolbar: false });
    }

    window.addEventListener('ig-tracker-state-change', sync);
    window.addEventListener('ig-layout-change', sync);
    sync();
}
