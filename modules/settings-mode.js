// SPDX-License-Identifier: AGPL-3.0-only
// Simple / Advanced detail level for the settings drawer. Advanced-only controls carry `.ig-adv`;
// hiding them is presentation only, so their saved values stay active and untouched.
import { extension_settings } from '../../../../extensions.js';
import { saveSettingsDebounced } from '../../../../../script.js';
import { extensionName, defaultSettings } from '../constants.js';
import { layoutSettings } from './responsive.js';
import { automationSettings } from './scene-automation-model.js';

const SELECTOR = '[data-prome-stage-setting],[data-animation-setting],[data-scene-setting],[data-ig-setting]';
const settings = () => extension_settings[extensionName];
const same = (a, b) => (typeof a === 'number' || typeof b === 'number') ? Number(a) === Number(b) : a === b;

/** Names of saved settings behind hidden Advanced controls that differ from their defaults. */
export function customizedHiddenSettings(shell) {
    const s = settings(), scene = automationSettings(s.sceneAutomation), sceneDefaults = automationSettings({});
    const controls = new Set();
    for (const box of shell.querySelectorAll('.ig-adv')) {
        if (box.matches(SELECTOR)) controls.add(box);
        for (const control of box.querySelectorAll(SELECTOR)) controls.add(control);
    }
    const changed = new Set();
    for (const control of controls) {
        const d = control.dataset;
        if (d.promeStageSetting) {
            const key = d.promeStageSetting, base = defaultSettings[key];
            if (base !== undefined && ['desktop', 'mobile'].some(layout => !same(layoutSettings(layout)[key], base))) changed.add(key);
        } else if (d.animationSetting) {
            const key = d.animationSetting;
            if (defaultSettings[key] !== undefined && !same(s[key], defaultSettings[key])) changed.add(key);
        } else if (d.sceneSetting) {
            const key = d.sceneSetting;
            if (sceneDefaults[key] !== undefined && !same(scene[key], sceneDefaults[key])) changed.add(`scene:${key}`);
        } else if (d.igSetting) {
            const key = d.igSetting;
            if (defaultSettings[key] !== undefined && !same(s[key], defaultSettings[key])) changed.add(key);
        }
    }
    // Per-character corrections live in height profiles rather than flat settings.
    const profiles = [s.heightProfiles, s.mobileHeightProfiles].flatMap(map => Object.values(map || {}));
    if (shell.querySelector('.ig-adv #prome-profile-fine-slider') && profiles.some(p => Number(p?.fineTuneOffset) || 0)) changed.add('fineTuneOffset');
    if (shell.querySelector('.ig-adv #prome-profile-y-slider') && profiles.some(p => Number(p?.offsetY) || 0)) changed.add('offsetY');
    return [...changed];
}

export function setupSettingsMode(shell, host, toolbar) {
    const switches = [...host.querySelectorAll('[data-ig-mode]')];
    const notice = shell.querySelector('[data-ig-mode-notice]');
    const indicator = document.createElement('button');
    indicator.type = 'button'; indicator.className = 'ig-hidden-customized'; indicator.hidden = true;
    const callout = toolbar?.querySelector('.ig-layout-status');
    if (callout) callout.after(indicator); else toolbar?.append(indicator);
    const mode = () => settings().uiMode === 'simple' ? 'simple' : 'advanced';
    function refresh() {
        const simple = mode() === 'simple';
        const autoDrawer = document.getElementById('ig-automation-drawer');
        for (const target of [shell, host, autoDrawer].filter(Boolean)) target.dataset.uiMode = mode();
        for (const button of switches) button.setAttribute('aria-pressed', String(button.dataset.igMode === mode()));
        // Idle effect checkboxes live inside collapsed disclosures, so open them while detail is hidden.
        if (simple) for (const box of shell.querySelectorAll('.ig-motion-controls')) box.open = true;
        if (notice) notice.hidden = settings().uiModeNoticeDismissed !== false;
        const count = simple ? customizedHiddenSettings(shell).length : 0;
        indicator.hidden = !count;
        if (count) indicator.textContent = `${count} customized setting${count === 1 ? '' : 's'} hidden · Switch to Advanced`;
    }
    function setMode(next) {
        settings().uiMode = next === 'simple' ? 'simple' : 'advanced';
        saveSettingsDebounced();
        refresh();
        window.dispatchEvent(new Event('ig-ui-mode-change'));
    }
    for (const button of switches) button.addEventListener('click', () => setMode(button.dataset.igMode));
    indicator.addEventListener('click', () => setMode('advanced'));
    notice?.querySelector('[data-ig-mode-notice-dismiss]')?.addEventListener('click', () => { settings().uiModeNoticeDismissed = true; saveSettingsDebounced(); refresh(); });
    let timer;
    const later = () => { clearTimeout(timer); timer = setTimeout(refresh, 150); };
    for (const name of ['ig-layout-change', 'ig-editor-layout-change', 'ig-automation-state-change', 'ig-gallery-change']) window.addEventListener(name, later);
    shell.addEventListener('change', later); shell.addEventListener('input', later);
    refresh();
    return { refresh, setMode, mode };
}
