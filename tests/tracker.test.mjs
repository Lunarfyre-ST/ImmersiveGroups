// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    routingSettings,
    resolveTaskProfile,
    shouldCombineTrackers,
    stripReasoningAndFences,
    parseSidecarJson,
} from '../modules/llm-routing.js';
import {
    DEFAULT_MENTAL_STATS,
    mentalTrackingSettings,
    normalizeSnapshot,
    applyGroupDelta,
    applyMentalDelta,
    statThresholdLabel,
    buildTrackerPrompt,
    writeMessageSnapshot,
    readMessageSnapshot,
    baselineSnapshotForIndex,
    latestSnapshot,
} from '../modules/tracker-model.js';

const members = [
    { avatar: 'alex.png', name: 'Alex' },
    { avatar: 'bea.png', name: 'Bea' },
];

test('LLM routing migrates legacy sceneProfile, resolves defaults, and detects combine eligibility', () => {
    const r = routingSettings({ defaultProfile: 'fast-local' }, 'legacy-scene-prof');
    assert.equal(resolveTaskProfile(r, 'scene'), 'legacy-scene-prof');
    assert.equal(resolveTaskProfile(r, 'group'), 'fast-local');
    assert.equal(resolveTaskProfile(r, 'mental'), 'fast-local');
    assert.equal(shouldCombineTrackers(r, true, true), true);

    const split = routingSettings({ defaultProfile: 'fast-local', mentalTrackingProfile: 'smart-cloud' });
    assert.equal(shouldCombineTrackers(split, true, true), false);
    assert.equal(shouldCombineTrackers({ ...r, combineTrackersWhenSameProfile: false }, true, true), false);
});

test('stripReasoningAndFences and parseSidecarJson handle <think> blocks and markdown fences', () => {
    const raw = `<think>Let me analyze the turn carefully.\n{"fake":true}\n</think>\n\`\`\`json\n{"presence_changes":[{"character":"Alex","status":"away","location":"kitchen"}]}\n\`\`\``;
    const stripped = stripReasoningAndFences(raw);
    assert.equal(stripped.startsWith('{'), true);
    const parsed = parseSidecarJson(raw);
    assert.equal(parsed.presence_changes.length, 1);
    assert.equal(parsed.presence_changes[0].location, 'kitchen');
});

test('applyGroupDelta updates only changed members and preserves unchanged state', () => {
    const base = normalizeSnapshot(null, members, {});
    const { group, applied } = applyGroupDelta(base.group, {
        presence_changes: [
            { character: 'Alex', status: 'away', location: 'Garden', reason: 'Stepped outside for air' },
            { character: 'Unknown', status: 'away', location: 'Nowhere' },
        ],
    }, members);
    assert.equal(applied, 1);
    assert.equal(group['alex.png'].status, 'away');
    assert.equal(group['alex.png'].location, 'Garden');
    assert.equal(group['bea.png'].status, 'present');
});

test('applyMentalDelta strictly clamps excessive LLM nudges and applies soft decay', () => {
    const mt = mentalTrackingSettings({
        enabled: true,
        defaultStats: DEFAULT_MENTAL_STATS,
    });
    const base = normalizeSnapshot(null, members, mt);
    // Trust starts at 50 (maxIncreasePerTurn=5, maxDecreasePerTurn=8).
    // Stress starts at 20 (maxIncreasePerTurn=10, decayAfterTurns=3, decayStep=2).
    const turn1 = applyMentalDelta(base.mental, {
        mental_changes: [
            { character: 'Alex', mood: 'Elated', note: 'Big reveal', stat_deltas: { Trust: 50, Stress: 99 } },
            { character: 'Bea', mood: 'Furious', stat_deltas: { Trust: -40 } },
        ],
    }, members, mt);
    assert.equal(turn1.applied, 2);
    assert.equal(turn1.mental['alex.png'].stats.Trust, 55); // clamped +50 -> +5
    assert.equal(turn1.mental['alex.png'].stats.Stress, 30); // clamped +99 -> +10
    assert.equal(turn1.mental['bea.png'].stats.Trust, 42); // clamped -40 -> -8

    // 3 turns with no Stress delta should soft-decay Alex's Stress (30 -> 28 toward baseline 20).
    let state = turn1.mental;
    for (let i = 0; i < 3; i++) {
        state = applyMentalDelta(state, { mental_changes: [] }, members, mt).mental;
    }
    assert.equal(state['alex.png'].stats.Stress, 28);
});

test('swipe-safe snapshots rewind cleanly on swipe and branch changes', () => {
    const mt = mentalTrackingSettings({ enabled: true });
    const msg0 = { mes: 'Hello', swipe_id: 0, extra: {} };
    const msg1 = { mes: 'Alex leaves', swipe_id: 0, extra: {} };
    const base0 = normalizeSnapshot(null, members, mt);
    writeMessageSnapshot(msg0, base0);

    // Swipe 0: Alex goes away
    const swipe0 = { ...base0, group: applyGroupDelta(base0.group, { presence_changes: [{ character: 'Alex', status: 'away', location: 'Hall' }] }, members).group };
    writeMessageSnapshot(msg1, swipe0);
    assert.equal(readMessageSnapshot(msg1).group['alex.png'].status, 'away');

    // User swipes msg1 to swipe_id = 1 (no snapshot yet): baseline from msg0 is still 'present'.
    msg1.swipe_id = 1;
    assert.equal(readMessageSnapshot(msg1), null);
    const baseline = baselineSnapshotForIndex([msg0, msg1], 1, members, mt);
    assert.equal(baseline.group['alex.png'].status, 'present');
    assert.equal(latestSnapshot([msg0, msg1], members, mt).group['alex.png'].status, 'present');
});

test('buildTrackerPrompt emits compact prose using threshold labels and no raw JSON', () => {
    const mt = mentalTrackingSettings({ enabled: true });
    const base = normalizeSnapshot(null, members, mt);
    base.group['alex.png'] = { status: 'away', location: 'Kitchen', reason: 'Making tea' };
    base.mental['bea.png'].mood = 'Wary';
    base.mental['bea.png'].stats.Trust = 20;
    assert.equal(statThresholdLabel(mt.defaultStats[0], 20), 'Guarded');

    const prompt = buildTrackerPrompt(base, members, {
        groupTracking: { enabled: true },
        mentalTracking: mt,
        injection: { injectGroupState: true, injectMentalState: true },
    });
    assert.match(prompt, /\[Scene & Character State\]/);
    assert.match(prompt, /Away: Alex \(at Kitchen — Making tea\)/);
    assert.match(prompt, /Bea: mood Wary; Trust: Guarded/);
    assert.equal(prompt.includes('{"'), false);
});
