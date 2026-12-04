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

function renderQuickPanel(host) {
    if (!host) return;
    const state = getTrackerState();
    host.replaceChildren();

    const wrap = el('div');
    wrap.className = 'ig-tracker-quick-panel';

    const toolbar = el('div');
    toolbar.className = 'ig-tracker-quick-toolbar';
    const rerun = el('button', state.busy ? 'Running…' : 'Re-run Tracker on Last Turn');
    rerun.type = 'button';
    rerun.className = 'menu_button';
    rerun.disabled = state.busy || (!state.group.enabled && !state.mental.enabled);
    rerun.addEventListener('click', () => { void rerunLastTurn(); });
    toolbar.append(rerun);
    wrap.append(toolbar);

    const statusEl = el('small', state.lastError ? `${state.status} (${state.lastError})` : state.status);
    statusEl.setAttribute('role', 'status');
    wrap.append(statusEl);

    if (!state.members.length) {
        wrap.append(el('small', 'Open a character or group chat to view or adjust presence and mental states.'));
        host.append(wrap);
        return;
    }

    const isGroupChat = getContext().groupId != null;

    for (const member of state.members) {
        const gEntry = state.snapshot.group?.[member.avatar] || { status: 'present', location: '', reason: '' };
        const mEntry = state.snapshot.mental?.[member.avatar] || { mood: 'Neutral', note: '', stats: {} };
        const mCfg = characterMentalConfig(state.mental, member.avatar);

        const card = el('div');
        card.className = 'ig-tracker-quick-card';
        card.dataset.status = gEntry.status;

        const head = el('div');
        head.className = 'ig-tracker-quick-head';
        head.append(el('strong', member.name));

        if (isGroupChat) {
            const toggleBtn = el('button', gEntry.status === 'away' ? 'Away → Mark Present' : 'Present → Mark Away');
            toggleBtn.type = 'button';
            toggleBtn.className = 'menu_button ig-tracker-presence-btn';
            toggleBtn.dataset.status = gEntry.status;
            toggleBtn.addEventListener('click', () => {
                setManualPresence(member.avatar, { status: gEntry.status === 'away' ? 'present' : 'away' });
            });
            head.append(toggleBtn);
        }
        card.append(head);

        if (isGroupChat) {
            const locRow = el('div');
            locRow.className = 'ig-tracker-quick-row';
            const locInput = el('input');
            locInput.type = 'text';
            locInput.className = 'text_pole';
            locInput.maxLength = 80;
            locInput.placeholder = 'Location (e.g. Lounge, Courtyard)';
            locInput.value = gEntry.location || '';
            locInput.setAttribute('aria-label', `${member.name} location`);
            locInput.addEventListener('change', () => setManualPresence(member.avatar, { location: locInput.value }));
            locRow.append(locInput);
            card.append(locRow);
            if (gEntry.reason) card.append(el('small', gEntry.reason));
        }

        if (mCfg.enabled) {
            const moodRow = el('div');
            moodRow.className = 'ig-tracker-quick-row';
            const moodInput = el('input');
            moodInput.type = 'text';
            moodInput.className = 'text_pole';
            moodInput.maxLength = 60;
            moodInput.placeholder = 'Mood';
            moodInput.value = mEntry.mood || '';
            moodInput.setAttribute('aria-label', `${member.name} mood`);
            moodInput.addEventListener('change', () => setManualMental(member.avatar, { mood: moodInput.value }));
            moodRow.append(el('span', 'Mood:'), moodInput);
            card.append(moodRow);

            const nudges = el('div');
            nudges.className = 'ig-tracker-nudge-list';
            for (const stat of mCfg.stats) {
                const val = Number(mEntry.stats?.[stat.name] ?? stat.baseline);
                const step = Math.max(1, Math.min(stat.maxIncreasePerTurn || 1, stat.maxDecreasePerTurn || 1, 5));
                const row = el('div');
                row.className = 'ig-tracker-nudge-row';
                const labelWrap = el('span');
                labelWrap.append(document.createTextNode(`${stat.name} `));
                const badge = el('span', statThresholdLabel(stat, val));
                badge.className = 'ig-tracker-badge';
                labelWrap.append(badge);

                const dec = el('button', '−');
                dec.type = 'button';
                dec.className = 'menu_button';
                dec.setAttribute('aria-label', `Decrease ${member.name} ${stat.name}`);
                dec.addEventListener('click', () => nudgeManualStat(member.avatar, stat.name, -step));

                const valEl = el('span', String(Math.round(val)));
                valEl.className = 'ig-tracker-stat-val';

                const inc = el('button', '+');
                inc.type = 'button';
                inc.className = 'menu_button';
                inc.setAttribute('aria-label', `Increase ${member.name} ${stat.name}`);
                inc.addEventListener('click', () => nudgeManualStat(member.avatar, stat.name, step));

                row.append(labelWrap, dec, valEl, inc);
                nudges.append(row);
            }
            card.append(nudges);
            if (mEntry.note) card.append(el('small', mEntry.note));
        }

        wrap.append(card);
    }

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

    // 4. Compact stage toolbar Quick Override floating panel
    let stageToggle = null, stagePopoverBody = null, stagePopup = null;
    const toolsHost = document.getElementById('ig-stage-tools');
    if (toolsHost && !document.getElementById('ig-tracker-quick-toggle')) {
        stageToggle = el('button');
        stageToggle.type = 'button';
        stageToggle.id = 'ig-tracker-quick-toggle';
        stageToggle.className = 'prome-stage-button';
        stageToggle.title = 'Presence & Mental State overrides';
        stageToggle.setAttribute('aria-label', 'Presence and Mental State overrides');
        stageToggle.innerHTML = '<i class="fa-solid fa-brain" aria-hidden="true"></i>';
        stageToggle.hidden = true;
        toolsHost.append(stageToggle);

        const pop = el('section');
        pop.className = 'ig-tracker-popover';
        pop.setAttribute('aria-label', 'Presence and Mental State overrides');
        const popHeader = el('header');
        popHeader.append(el('strong', 'Presence & Mental State'));
        const closeBtn = el('button', '×');
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', 'Close tracker panel');
        popHeader.append(closeBtn);
        stagePopoverBody = el('div');
        pop.append(popHeader, stagePopoverBody);

        stagePopup = floatingPanel(stageToggle, pop, { allowOverlap: true });
        closeBtn.addEventListener('click', () => stagePopup.close(true));
        stageToggle.addEventListener('click', () => {
            if (stagePopup.isOpen) { stagePopup.close(); return; }
            renderQuickPanel(stagePopoverBody);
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
        if (drawerQuickHost) renderQuickPanel(drawerQuickHost);
        if (stagePopup?.isOpen && stagePopoverBody) renderQuickPanel(stagePopoverBody);
    }

    window.addEventListener('ig-tracker-state-change', sync);
    window.addEventListener('ig-layout-change', sync);
    sync();
}
