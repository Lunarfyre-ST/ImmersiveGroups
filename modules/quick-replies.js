// SPDX-License-Identifier: AGPL-3.0-only
// Scene subsystem derived from Prome by Bronya-Rand / Prometheus; modified for ImmersiveGroups, 2026-10-15. See CREDITS.md.
import { extension_settings } from '../../../../extensions.js';
import { saveSettingsDebounced } from '../../../../../script.js';
import { extensionName } from '../constants.js';
import { mobileLayout } from './responsive.js';

const ACTIVE_CLASS = 'prome-limit-quick-replies';
const HEIGHT_PROPERTY = '--prome-quick-replies-height';
const SHELD_CLASS = 'prome-custom-sheld-height';
const SHELD_HEIGHT_PROPERTY = '--prome-sheld-height';
let frame = null;
let currentBar = null;
let barObserver = null;
let resizeObserver = null;
let initialized = false;

function rowCount(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(6, Math.max(0, Math.round(number))) : fallback;
}

function boundedNumber(value, min, max, fallback) {
    if (value === '' || value === null || value === undefined) return fallback;
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
}

function viewportHeight() {
    return window.visualViewport?.height || window.innerHeight;
}

function applySheldHeight(config) {
    const percent = boundedNumber(config?.sheldHeightPercent, 0, 100, 0);
    const active = Boolean(config && percent > 0 && document.body.classList.contains('waifuMode'));
    document.body.classList.toggle(SHELD_CLASS, active);
    const rootStyle = document.documentElement.style;
    if (!active) {
        rootStyle.removeProperty(SHELD_HEIGHT_PROPERTY);
        return;
    }
    const height = `${Math.round(viewportHeight() * percent / 100)}px`;
    if (rootStyle.getPropertyValue(SHELD_HEIGHT_PROPERTY) !== height) {
        rootStyle.setProperty(SHELD_HEIGHT_PROPERTY, height);
    }
}

function settings() {
    return extension_settings[extensionName];
}

function scheduleLayout() {
    if (frame !== null) return;
    frame = window.requestAnimationFrame(() => {
        frame = null;
        applyQuickReplyLayout();
    });
}

function observeBar(bar) {
    if (bar === currentBar) return;
    barObserver?.disconnect();
    resizeObserver?.disconnect();
    currentBar = bar;
    if (!bar) return;
    barObserver ??= new MutationObserver(scheduleLayout);
    barObserver.observe(bar, { childList: true, subtree: true, characterData: true,
        attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    if (typeof ResizeObserver !== 'undefined') {
        resizeObserver ??= new ResizeObserver(scheduleLayout);
        resizeObserver.observe(bar);
    }
}

export function applyQuickReplyLayout() {
    const config = settings();
    applySheldHeight(config);
    const bar = document.getElementById('qr--bar');
    observeBar(bar);
    const active = Boolean(config?.limitQuickReplyRows !== false && config &&
        document.body.classList.contains('waifuMode'));
    document.body.classList.toggle(ACTIVE_CLASS, active);
    if (!active) document.body.classList.remove('ig-hide-quick-replies');
    if (!active || !bar) {
        document.documentElement.style.removeProperty(HEIGHT_PROPERTY);
        return;
    }

    const rows = mobileLayout()
        ? rowCount(config.quickReplyRowsMobile, 1)
        : rowCount(config.quickReplyRowsDesktop, 2);
    document.body.classList.toggle('ig-hide-quick-replies', active && rows === 0);
    // Measure the active theme/font instead of assuming a fixed button height.
    let rowHeight = 0;
    for (const button of bar.querySelectorAll('.qr--button')) {
        const rect = button.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const style = getComputedStyle(button);
        const outerHeight = rect.height + (parseFloat(style.marginTop) || 0) +
            (parseFloat(style.marginBottom) || 0);
        rowHeight = Math.max(rowHeight, outerHeight);
    }
    if (!rowHeight) rowHeight = 36;
    let gap = 0;
    for (const container of bar.querySelectorAll('.qr--buttons')) {
        gap = Math.max(gap, parseFloat(getComputedStyle(container).rowGap) || 0);
    }
    const style = getComputedStyle(bar);
    const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0) +
        (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
    const height = `${Math.ceil(rows * rowHeight + (rows - 1) * gap + padding)}px`;
    const rootStyle = document.documentElement.style;
    if (rootStyle.getPropertyValue(HEIGHT_PROPERTY) !== height) {
        rootStyle.setProperty(HEIGHT_PROPERTY, height);
    }
}

export function setupQuickReplyLayout() {
    if (initialized) return;
    initialized = true;
    const config = settings();
    config.quickReplyRowsDesktop = rowCount(config.quickReplyRowsDesktop, 2);
    config.quickReplyRowsMobile = rowCount(config.quickReplyRowsMobile, 1);
    const enabled = document.getElementById('prome-limit-quick-replies');
    enabled.checked = config.limitQuickReplyRows !== false;
    enabled.addEventListener('change', () => {
        config.limitQuickReplyRows = enabled.checked;
        saveSettingsDebounced();
        scheduleLayout();
    });
    for (const [id, key] of [
        ['prome-quick-reply-desktop', 'quickReplyRowsDesktop'],
        ['prome-quick-reply-mobile', 'quickReplyRowsMobile'],
    ]) {
        const control = document.getElementById(id);
        const output = document.getElementById(`${id}-value`);
        const number = document.getElementById(`${id}-number`);
        control.value = config[key];
        if (number) number.value = config[key];
        output.textContent = config[key];
        const update = source => {
            config[key] = rowCount(source.value, key === 'quickReplyRowsMobile' ? 1 : 2);
            output.textContent = config[key];
            control.value = config[key];
            if (source !== number && number) number.value = config[key];
            saveSettingsDebounced();
            scheduleLayout();
        };
        control.addEventListener('input', () => update(control));
        // Typed values apply on change so intermediate digits are not clamped.
        number?.addEventListener('change', () => { update(number); number.value = config[key]; });
    }
    for (const [prefix, key, min, max, fallback] of [
        ['prome-mobile-layout-width', 'mobileLayoutWidth', 100, 3000, 1000],
        ['prome-sheld-height', 'sheldHeightPercent', 0, 100, 0],
    ]) {
        const slider = document.getElementById(`${prefix}-slider`);
        const number = document.getElementById(`${prefix}-number`);
        const reset = document.getElementById(`${prefix}-reset`);
        const status = document.getElementById(`${prefix}-status`);
        config[key] = boundedNumber(config[key], min, max, fallback);
        const sync = () => {
            slider.value = number.value = config[key];
            if (status) status.textContent = config[key] === 0 ? 'Automatic (default)' : `${config[key]}% of visible window`;
        };
        const update = value => {
            config[key] = boundedNumber(value, min, max, fallback);
            sync();
            saveSettingsDebounced();
            scheduleLayout();
            window.dispatchEvent(new Event('ig-layout-change'));
        };
        slider.addEventListener('input', () => update(slider.value));
        // Apply typed values on change/blur so intermediate digits aren't clamped.
        number.addEventListener('change', () => update(number.value));
        number.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); number.blur(); }
        });
        reset.addEventListener('click', () => update(fallback));
        window.addEventListener('ig-layout-change', sync);
        sync();
    }
    // Theme/VN changes and a replaced Quick Reply bar need no page reload.
    new MutationObserver(scheduleLayout).observe(document.body, {
        attributes: true, attributeFilter: ['class'],
    });
    new MutationObserver(() => {
        if (document.getElementById('qr--bar') !== currentBar) scheduleLayout();
    }).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', scheduleLayout);
    window.addEventListener('ig-layout-change', scheduleLayout);
    window.visualViewport?.addEventListener('resize', scheduleLayout);
    document.fonts?.ready.then(scheduleLayout);
    applyQuickReplyLayout();
}
