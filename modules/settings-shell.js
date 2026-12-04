// SPDX-License-Identifier: AGPL-3.0-only
// Scene subsystem derived from Prome by Bronya-Rand / Prometheus; modified for ImmersiveGroups, 2026-10-15. See CREDITS.md.
import { extension_settings } from '../../../../extensions.js';
import { eventSource, event_types } from '../../../../../script.js';
import { automationSettings, isCommandless } from './scene-automation-model.js';
import { mountAnimationControls } from './animation-controls.js';
import { setupSceneAnimations } from './scene-animations.js';
import { setupSceneMotion } from './scene-motion.js';
import { mountPresetControls, resetVisualSettings } from './preset-controls.js';
import { extensionName } from '../constants.js';
import { EXTENSION_VERSION } from '../version.js';
import { setupSettingsMode } from './settings-mode.js';
import { setupResponsive, mobileLayout, editingLayout, layoutKeys, writeLayoutSetting } from './responsive.js';

export function setupSettingsShell() {
    for(const label of document.querySelectorAll('[data-ig-version]'))label.textContent=EXTENSION_VERSION;
    setupResponsive();
    setupSceneAnimations();
    setupSceneMotion();
    mountAnimationControls(document.querySelector('[data-ig-animation-controls]'));
    mountPresetControls(document.querySelector('[data-ig-presets]'),{profile:editingLayout});
    for(const button of document.querySelectorAll('[data-ig-reset]'))button.addEventListener('click',()=>resetVisualSettings(button.dataset.igReset,editingLayout()));
    for(const link of document.querySelectorAll('[data-ig-document]')){link.href=new URL('../'+link.dataset.igDocument,import.meta.url).href;link.rel='noopener noreferrer';}
    const live=document.createElement('small');live.className='ig-layout-status ig-profile-callout';live.setAttribute('role','note');document.querySelector('.ig-settings-toolbar')?.append(live);
    const status=document.createElement('div');status.className='ig-automation-summary';status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.setAttribute('aria-label','Automation configuration');live.after(status);
    function openAutomationDrawer(focusTarget){
        const drawer=document.getElementById('ig-automation-drawer');if(!drawer)return;
        const body=drawer.querySelector('.inline-drawer-content');
        if(body&&getComputedStyle(body).display==='none')drawer.querySelector('.inline-drawer-toggle')?.click();
        (focusTarget||drawer).scrollIntoView({block:'nearest'});
    }
    function showAutomation(){
        const root=extension_settings[extensionName],s=automationSettings(root.sceneAutomation),g=root.gallery||{};
        const gt=root.groupTracking||{},mt=root.mentalTracking||{};
        const placement={auto:'Auto',before:'Start of message',after:'End of message'}[g.prompt?.placement]||'End of message';
        const fields=[
            ['automation',`Automation: ${s.enabled?'On':'Off'}`,s.enabled,'Master switch for outfit and background automation. Opens Automation & Tracking drawer.'],
            ['mode',`Mode: ${s.mode==='api'?'API':'Prompt'}`,s.enabled,'Configured scene automation mode.'],
            ['outfits',`Outfits: ${s.enabled&&s.outfits?s.scope==='speaker'?'Speaker':'All':'Off'}`,s.enabled&&s.outfits,'Active outfit automation scope.'],
            ['background',`Background: ${s.enabled&&s.backgrounds?'On':'Off'}`,s.enabled&&s.backgrounds,'Background automation.'],
            ['gallery',`Gallery: ${g.enabled!==false&&g.prompt?.enabled?'On':'Off'} | ${placement}`,g.enabled!==false&&g.prompt?.enabled,'Gallery image instructions and requested command placement. Image rendering has its own switch in Gallery.'],
            ['groupTrack',`Group Track: ${gt.enabled?'On':'Off'}`,Boolean(gt.enabled),'Group presence & away tracking.'],
            ['mentalTrack',`Mental Track: ${mt.enabled?'On':'Off'}`,Boolean(mt.enabled),'Mental state & stat nudge tracking.'],
        ];
        const hosts=[status,document.querySelector('[data-ig-auto-drawer-summary]')].filter(Boolean);
        for(const host of hosts){
            for(const [key,text,on,title] of fields){let pill=host.querySelector(`[data-ig-summary="${key}"]`);if(!pill){pill=document.createElement('button');pill.type='button';pill.dataset.igSummary=key;pill.dataset.igGoto={automation:'context',mode:'context',outfits:'outfits',background:'backgrounds',gallery:'gallery',groupTrack:'group-track',mentalTrack:'mental-track'}[key];host.append(pill);}if(pill.textContent!==text)pill.textContent=text;pill.dataset.enabled=String(Boolean(on));pill.title=title;}
            if(s.enabled&&isCommandless(s))for(const [key,text,on] of [['automation','Automation: Off (context only)',false],['mode','Mode: Descriptions only',true],['outfits',`Outfits: ${s.outfits?'Current descriptions':'Off'}`,s.outfits],['background',`Background: ${s.backgrounds?'Current description':'Off'}`,s.backgrounds]]){const pill=host.querySelector(`[data-ig-summary="${key}"]`);if(pill){pill.textContent=text;pill.dataset.enabled=String(on);pill.title='Scene reference only. Model outfit and background changes are disabled.';}}
        }
    }
    for(const name of ['ig-automation-state-change','ig-gallery-change','ig-layout-change','ig-tracker-state-change','ig-routing-change'])window.addEventListener(name,showAutomation);
    eventSource.on(event_types.SETTINGS_UPDATED,showAutomation);showAutomation();
    document.querySelector('[data-ig-auto-drawer-summary]')?.addEventListener('click',event=>{
        const pill=event.target.closest('[data-ig-goto]');if(!pill)return;
        const target=pill.dataset.igGoto;
        if(target==='group-track')document.getElementById('ig-group-tracking-host')?.scrollIntoView({block:'nearest'});
        else if(target==='mental-track')document.getElementById('ig-mental-tracking-host')?.scrollIntoView({block:'nearest'});
        else if(target==='context')document.getElementById('ig-pane-context')?.scrollIntoView({block:'nearest'});
        else document.getElementById(`ig-tab-${target}`)?.click();
    });
    const showLayout=()=>{
        const s=extension_settings[extensionName], active=mobileLayout()?'mobile':'desktop';
        const forced=s.layoutMode==='desktop'||s.layoutMode==='mobile';
        const mismatch=editingLayout()!==active;
        const edited=editingLayout()==='mobile'?'Mobile':'PC';
        live.textContent=`Editing the ${edited} profile · live layout: ${active==='mobile'?'Mobile':'PC'} (${forced?'forced':`automatic · ${Math.round(window.innerWidth)} CSS px`}). ${mismatch?'You are editing the other profile; use Preview layout to see it in the chat. ':''}Controls belong to this profile unless marked Shared.`;
        live.classList.toggle('ig-profile-mismatch',mismatch);
    };
    // Profile-scoped controls are the unmarked default (see the profile note); only shared exceptions get a badge.
    const profileControls=[...document.querySelectorAll('[data-prome-stage-setting]')].filter(control=>layoutKeys.has(control.dataset.promeStageSetting));
    profileControls.push(...['prome-sprite-spacing','prome-profile-fine-slider','prome-profile-y-slider'].map(id=>document.getElementById(id)).filter(Boolean));
    const marked=new Set();
    for(const control of profileControls){
        const label=control.closest('label')||(control.parentElement.previousElementSibling?.matches('label')?control.parentElement.previousElementSibling:control.parentElement);
        if(marked.has(label))continue;marked.add(label);
    }
    // Shared scope is explicit, so a Mobile profile never implies every toggle is mobile-only. The badge sits inline after the label text.
    const addShared=(label,badge)=>{if(label.classList.contains('prome-number-setting'))label.firstElementChild.append(badge);else{const text=[...label.childNodes].find(n=>n.nodeType===3&&n.nodeValue.trim());if(text&&!label.matches('.checkbox_label,:has(> input[type=checkbox])'))(label.querySelector(':scope > .ig-hint')||text).after(badge);else if(text&&label.matches('.checkbox_label,:has(> input[type=checkbox])')){
        // Keep the badge inline with wrapped checkbox text instead of becoming its own flex column.
        const span=document.createElement('span');span.className='ig-label-text';span.append(...[...label.childNodes].filter(n=>!(n.nodeName==='INPUT'&&n.type==='checkbox')),' ',badge);label.append(span);}else label.append(badge);}};
    for(const control of document.querySelectorAll('[data-prome-stage-setting]')){
        if(layoutKeys.has(control.dataset.promeStageSetting))continue;
        const label=control.closest('label');if(!label||marked.has(label))continue;marked.add(label);if(label.classList.contains('ig-no-shared-badge'))continue;
        const badge=document.createElement('small');badge.className='ig-profile-badge ig-shared-badge';badge.textContent='Shared';addShared(label,badge);
    }
    for(const id of ['prome-profile-cm','prome-stage-enabled','prome-stable-slots','prome-profiles-enabled','prome-sprite-defocus-tint','prome-sprite-shadow','prome-limit-quick-replies','prome-sheld-height-number','prome-mobile-layout-width-number']){
        const control=document.getElementById(id),label=control?.closest('label')||document.querySelector(`label[for="${id}"]`);if(!label||marked.has(label))continue;marked.add(label);
        const badge=document.createElement('small');badge.className='ig-profile-badge ig-shared-badge';badge.textContent='Shared';addShared(label,badge);
    }
    for(const button of document.querySelectorAll('[data-ig-reset-setting]'))button.addEventListener('click',()=>writeLayoutSetting(button.dataset.igResetSetting,Number(button.dataset.igResetValue),editingLayout()));
    window.addEventListener('resize',showLayout);window.visualViewport?.addEventListener('resize',showLayout);window.addEventListener('ig-layout-change',showLayout);window.addEventListener('ig-editor-layout-change',showLayout);showLayout();
    const shell=document.querySelector('.ig-settings-shell');if(!shell)return;
    const buttons=()=>[...shell.querySelectorAll('[data-ig-tab]')];
    function select(key,focus=false){
        for(const button of buttons()){const active=button.dataset.igTab===key;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;if(active&&focus)button.focus();}
        for(const pane of shell.querySelectorAll('[data-ig-pane]'))pane.hidden=pane.dataset.igPane!==key;
        shell.dataset.activeTab=key;if(typeof syncCredits==='function')syncCredits();
    }
    shell.addEventListener('click',event=>{const button=event.target.closest('[data-ig-tab]');if(button)select(button.dataset.igTab);const pill=event.target.closest('[data-ig-goto]');if(pill){const target=pill.dataset.igGoto;if(['context','group-track','mental-track'].includes(target))openAutomationDrawer(target==='group-track'?document.getElementById('ig-group-tracking-host'):target==='mental-track'?document.getElementById('ig-mental-tracking-host'):document.getElementById('ig-pane-context'));else document.getElementById(`ig-tab-${target}`)?.click();}});
    // The footer link jumps to System → About and hides itself while About is open.
    const about=document.getElementById('ig-pane-about'),credits=document.querySelector('[data-ig-goto-about]');
    const syncCredits=()=>{if(credits)credits.parentElement.hidden=shell.dataset.activeTab==='system'&&Boolean(about?.open);};
    credits?.addEventListener('click',event=>{event.preventDefault();select('system');if(about)about.open=true;syncCredits();about?.scrollIntoView({block:'start'});});
    about?.addEventListener('toggle',syncCredits);
    shell.querySelector('[role=tablist]').addEventListener('keydown',event=>{
        if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
        const tabs=buttons();let index=tabs.indexOf(document.activeElement);if(index<0)return;
        event.preventDefault();index=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;select(tabs[index].dataset.igTab,true);
    });
    setupSettingsMode(shell,shell.closest('.prome-vn-settings')||shell,document.querySelector('.ig-settings-toolbar'));
    select('interface');
}
