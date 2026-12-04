// SPDX-License-Identifier: AGPL-3.0-only
import { diagnosticOperation } from './diagnostics.js';
import { bindBackgroundDiagnostic } from './scene-animations.js';
// Scene subsystem derived from Prome by Bronya-Rand / Prometheus; modified for ImmersiveGroups, 2026-10-15. See CREDITS.md.
import { extension_settings, getContext } from '../../../../extensions.js';
import { getRequestHeaders, saveSettingsDebounced, chat_metadata } from '../../../../../script.js';
import { mountMediaGrid } from './media-grid.js';
import { backgroundIsEligible, matchingBindingGroups } from './binding-groups-model.js';
import { floatingPanel } from './floating-panel.js';
import { layoutSettings } from './responsive.js';
import { setupBackgroundDefaults } from './background-defaults.js';
import { backgroundChoices, nextLinkedBackground } from './background-model.js';
import { commonOutfitKey } from './common-outfits-model.js';
import { bindingGroups } from './binding-groups-model.js';
import { knownBackgrounds, forgetBackground, relinkBackground } from './background-catalog-model.js';
import * as backgrounds from '../../../../backgrounds.js';
import { extensionName } from '../constants.js';

let linkedOutfitEpoch=0;
let imageMenu, mediaPane='backgrounds',linkedNav,linkedCursor='',linkedScope='',lastNativeCurrent='';
let backgroundGrid,backgroundPool='linked',backgroundView='grid',pickerScope='',backgroundPoolTouched=false;
let api, panel, picker, popup, dialog, files = [], loading = false, filesLoaded = false, backgroundRevision = 0, defaultController;
const settings = () => extension_settings[extensionName];
export const getBackgroundPath = file => backgrounds.getBackgroundPath?.(file) || `backgrounds/${encodeURIComponent(file)}`;
const own = (o,k) => Object.prototype.hasOwnProperty.call(o || {},k);
const bindings = file => own(settings().backgroundBindings,file) && Array.isArray(settings().backgroundBindings[file]) ? settings().backgroundBindings[file] : [];
const description = file => own(settings().backgroundDescriptions,file) && typeof settings().backgroundDescriptions[file] === 'string' ? settings().backgroundDescriptions[file] : '';
function matchBackgroundUrl(url) {
    if (typeof url !== 'string' || !url) return null;
    let decoded = url;
    try { decoded = decodeURIComponent(url); } catch { /* Keep raw URL when not percent-encoded. */ }
    return files.find(file => url.includes(getBackgroundPath(file)) || url.includes(`backgrounds/${file}`) || decoded.includes(`backgrounds/${file}`)) || null;
}
function isIgnoredBackgroundClick(event, node) {
    if (!node) return true;
    if (node.dataset.igLinkedManaged === 'true') return false;
    const control = event.target.closest?.('.jg-button,.mobile-only-menu-toggle');
    if (control && node.contains(control)) return true;
    return Boolean(document.getElementById('Backgrounds')?.classList.contains('bg-selection-mode') && node.getAttribute('custom') !== 'true');
}
function currentBackground(context = backgroundSceneContext()) {
    const nativeCurrent = context.current || '';
    if (nativeCurrent && nativeCurrent !== lastNativeCurrent) {
        lastNativeCurrent = nativeCurrent;
        linkedCursor = nativeCurrent;
    } else if (!nativeCurrent) {
        lastNativeCurrent = '';
    }
    return linkedCursor || nativeCurrent || null;
}
function loadBackgroundsIfNeeded() {
    if (filesLoaded || loading || (!settings().stageShowBackground && !layoutSettings().stageShowBackgroundArrows)) return;
    loading = true;
    readBackgrounds().then(favorites).catch(error => console.warn('[ImmersiveGroups]', error.message)).finally(() => { loading = false; });
}
export function backgroundSceneContext() {
    const lockedUrl = typeof chat_metadata?.custom_background === 'string' ? chat_metadata.custom_background : '';
    const activeUrl = lockedUrl || backgrounds.background_settings?.url || '';
    const current = lockedUrl ? matchBackgroundUrl(activeUrl) : backgrounds.background_settings?.name || matchBackgroundUrl(activeUrl);
    const known = knownBackgrounds(files,settings());
    return { current,outfitsEnabled:Boolean(settings().backgroundOutfitsEnabled), locked: Boolean(lockedUrl), automationLocked: Boolean(settings().backgroundAutomationLocked), url: activeUrl,
        library: known.map(file => ({file, available:files.includes(file), description:description(file),outfitPreset:own(settings().backgroundOutfitLinks,file)?settings().backgroundOutfitLinks[file]:'', characterBindings:[...bindings(file)], presetBindings:own(settings().backgroundGroupBindings,file)&&Array.isArray(settings().backgroundGroupBindings[file])?[...settings().backgroundGroupBindings[file]]:[], favorite:(settings().backgroundFavorites || []).includes(file)})) };
}
const el = (tag,text='') => {const n=document.createElement(tag);n.textContent=text;return n;};
function status(text) { dialog.querySelector('[data-bg-status]').textContent=text; }
function saveLibrary(){saveSettingsDebounced();window.dispatchEvent(new Event('ig-background-catalog-change'));}
export function discardBackground(file){
    if(!filesLoaded)throw new Error('Refresh the background library first.');
    if(files.includes(file))throw new Error('Only missing entries can be discarded. Delete files through SillyTavern first.');
    forgetBackground(settings(),file);saveLibrary();favorites();refreshLinkedArrows();
}
export function relinkBackgroundEntry(oldFile,newFile){
    if(!filesLoaded||files.includes(oldFile)||!files.includes(newFile))throw new Error('Refresh the library and select an available replacement for a missing entry.');
    relinkBackground(settings(),oldFile,newFile);saveLibrary();favorites();refreshLinkedArrows();
}
export function updateBackground(file,patch){
    if(!backgroundSceneContext().library.some(entry=>entry.file===file))throw new Error('Background is no longer in the library.');
    if(typeof patch.description==='string')Object.defineProperty(settings().backgroundDescriptions,file,{value:patch.description.slice(0,12000),enumerable:true,writable:true,configurable:true});
    if(Array.isArray(patch.characterBindings))Object.defineProperty(settings().backgroundBindings,file,{value:[...new Set(patch.characterBindings.filter(a=>typeof a==='string'))],enumerable:true,writable:true,configurable:true});
    if(Array.isArray(patch.presetBindings))Object.defineProperty(settings().backgroundGroupBindings,file,{value:[...new Set(patch.presetBindings.filter(id=>bindingGroups(settings().bindingGroups).some(g=>g.id===id)))],enumerable:true,writable:true,configurable:true});
    if(typeof patch.outfitPreset==='string')Object.defineProperty(settings().backgroundOutfitLinks||={},file,{value:commonOutfitKey(patch.outfitPreset),writable:true,enumerable:true,configurable:true});
    if(typeof patch.favorite==='boolean'){const list=settings().backgroundFavorites||[];settings().backgroundFavorites=patch.favorite?[...new Set([...list,file])]:list.filter(f=>f!==file);}
    saveLibrary();favorites();refreshLinkedArrows();
}
export async function readBackgrounds() {
    const response=await fetch('/api/backgrounds/all',{method:'POST',headers:getRequestHeaders(),body:JSON.stringify({})});
    if(!response.ok)throw new Error(`Could not load backgrounds (${response.status})`);
    const data=await response.json();
    // Support older ST arrays as well as the current { images } response.
    const images=Array.isArray(data)?data:data.images;
    if(!Array.isArray(images))throw new Error('Invalid background list');
    files=[...new Set(images.map(x=>typeof x==='string'?x:x?.filename).filter(x=>typeof x==='string'&&x.length>0))].sort((a,b)=>a.localeCompare(b));
    filesLoaded=true;refreshLinkedArrows();return files;
}
export function ensureBackgrounds(){return filesLoaded?Promise.resolve(files):readBackgrounds();}
export function pickBackground(file,{automatic=false,isCurrent=()=>true,excludeAvatars=[]}={}) {
    const trace=diagnosticOperation('background.select',{source:automatic?'automatic':'manual'});
    try {
    if(!files.includes(file))throw new Error('This background is no longer available. Refresh the library.');
    // Use the native selection handler so chat locks and existing native UI
    // behavior stay consistent, without constructing/executing slash commands.
    const proxy=document.createElement('div');proxy.className='bg_example';proxy.hidden=true;proxy.setAttribute('bgfile',file);proxy.setAttribute('custom','false');proxy.dataset.igAutomatic=String(automatic);proxy.dataset.igLinkedManaged='true';
    $(proxy).data('url',`url("${getBackgroundPath(file)}")`);
    document.body.append(proxy);
    try {proxy.click();bindBackgroundDiagnostic(document.getElementById('bg1'),trace);linkedCursor=file;refreshLinkedArrows();} finally {$(proxy).remove();if(proxy.isConnected)proxy.remove();}
    const result=applyLinkedBackgroundOutfits(file,{isCurrent,excludeAvatars});
    trace.finish({outcome:'requested'});
    return result;
    }catch(error){trace.finish({outcome:'failed'});throw error;}
}
async function applyLinkedBackgroundOutfits(file,{isCurrent=()=>true,excludeAvatars=[]}={}){
    const epoch=++linkedOutfitEpoch,s=settings(),theme=own(s.backgroundOutfitLinks,file)?s.backgroundOutfitLinks[file]:'',ctx=getContext(),chat=ctx.getCurrentChatId?.(),group=ctx.groupId;
    const allowed=()=>s.backgroundOutfitsEnabled&&!(s.sceneAutomation?.commandless&&s.sceneAutomation?.mode!=='api');
    if(!theme||!allowed()||!api.applyCommonOutfit)return;
    const valid=()=>epoch===linkedOutfitEpoch&&isCurrent()&&allowed()&&settings().backgroundOutfitLinks?.[file]===theme&&getContext().getCurrentChatId?.()===chat&&getContext().groupId===group;
    return api.applyCommonOutfit(theme,{automatic:true,isCurrent:valid,excludeAvatars});
}
function refreshLinkedArrows(){
    if(!linkedNav)return;
    const ctx=getContext(),scope=JSON.stringify([ctx.groupId??null,ctx.getCurrentChatId?.(),api.characters().map(c=>c.avatar)]);
    if(scope!==linkedScope){linkedScope=scope;linkedCursor='';lastNativeCurrent='';}
    const layout=layoutSettings(),pool=backgroundChoices(files,settings(),api.characters().map(c=>c.avatar)).linked;
    linkedNav.hidden=!settings().enableVN_UI||settings().sheldCharacterControls===false||!layout.stageShowBackgroundArrows;
    if(!linkedNav.hidden)loadBackgroundsIfNeeded();
    const current=currentBackground(),index=pool.indexOf(current);
    for(const button of linkedNav.querySelectorAll('button'))button.disabled=!pool.length||(pool.length===1&&index===0);

}
export async function requestAutomaticBackground({file,chatId,groupId,isCurrent=()=>true,excludeAvatars=[]}={}){
    const trace=diagnosticOperation('background.automatic',{source:'automatic'});
    let outcome='cancelled';
    try {
    const revision=backgroundRevision;
    const valid=()=>isCurrent()&&String(getContext().getCurrentChatId?.())===String(chatId)&&String(getContext().groupId??'')===String(groupId??'')&&!chat_metadata?.custom_background&&!settings().backgroundAutomationLocked&&backgroundRevision===revision;
    if(!valid())return false;await ensureBackgrounds();if(!files.includes(file)||!valid())return false;
    await new Promise((resolve,reject)=>{const image=new Image(),timer=setTimeout(()=>done(new Error('Background image load timed out')),15000);function done(error){clearTimeout(timer);image.onload=image.onerror=null;error?reject(error):resolve();}image.onload=()=>done();image.onerror=()=>done(new Error('Background image could not load'));image.src=getBackgroundPath(file);});
    if(!valid())return false;defaultController?.cancel();const pending=pickBackground(file,{automatic:true,isCurrent:valid,excludeAvatars});defaultController?.remember(file);await pending;outcome='completed';return true;
    }catch(error){outcome='failed';throw error;}finally{trace.finish({outcome});}
}
function favorites() {
    if(!picker||!backgroundGrid)return;
    const character=picker.querySelector('[data-bg-character]'),search=picker.querySelector('[data-bg-quick-search]'),characters=api.characters(),ctx=getContext();
    const scope=JSON.stringify([ctx.groupId??null,ctx.getCurrentChatId?.(),characters.map(c=>c.avatar)]),groups=matchingBindingGroups(settings().bindingGroups,characters.map(c=>c.avatar));
    if(scope!==pickerScope){pickerScope=scope;character.value='';search.value='';backgroundPoolTouched=false;backgroundPool=backgroundChoices(files,settings(),characters.map(c=>c.avatar)).linked.length?'linked':'starred';}
    const signature=JSON.stringify([characters.map(c=>[c.avatar,c.name]),groups]);
    if(character!==document.activeElement&&character.dataset.signature!==signature){const previous=character.value;character.replaceChildren(new Option('Current chat',''));for(const c of characters)character.append(new Option(c.name,c.avatar));for(const g of groups)character.append(new Option(`Group: ${g.name}`,`preset:${g.id}`));character.value=[...character.options].some(o=>o.value===previous)?previous:'';character.dataset.signature=signature;}
    const preset=groups.find(g=>`preset:${g.id}`===character.value),avatars=preset?preset.members:characters.map(c=>c.avatar),filter=preset?'':character.value;
    const context=backgroundSceneContext(),byFile=new Map(context.library.map(b=>[b.file,b]));
    const pools=backgroundChoices(files,settings(),avatars,filter),all=files.filter(file=>!character.value||backgroundIsEligible(byFile.get(file),filter?[filter]:avatars,settings().bindingGroups,false));
    const choices={...pools,all};if(!backgroundPoolTouched)backgroundPool=pools.linked.length?'linked':pools.starred.length?'starred':'all';for(const button of picker.querySelectorAll('[data-bg-pool]')){const key=button.dataset.bgPool;button.textContent=`${key==='linked'?'Linked':key==='starred'?'Starred':'All'} (${choices[key].length})`;button.setAttribute('aria-pressed',String(backgroundPool===key));}
    const words=search.value.toLowerCase().trim().split(/\s+/).filter(Boolean),entries=choices[backgroundPool].filter(file=>words.every(w=>`${file} ${description(file)}`.toLowerCase().includes(w))).map(file=>({id:file,name:file,description:description(file),src:getBackgroundPath(file)}));
    backgroundGrid.render(entries,{selected:currentBackground(context),view:backgroundView,emptyText:search.value?'No backgrounds match this search.':backgroundPool==='linked'?'No shared links for this selection.':backgroundPool==='starred'?'No starred backgrounds for this selection.':'No backgrounds available.'});
    const lock=picker.querySelector('[data-bg-model-lock]');lock.setAttribute('aria-pressed',String(Boolean(settings().backgroundAutomationLocked)));lock.innerHTML=settings().backgroundAutomationLocked?'<i class="fa-solid fa-lock" aria-hidden="true"></i>':'<i class="fa-solid fa-lock-open" aria-hidden="true"></i>';lock.title=settings().backgroundAutomationLocked?'Model background changes locked':'Model background changes allowed';
    const memory=picker.querySelector('[data-bg-memory]'),memorySummary=picker.querySelector('[data-bg-memory-summary]');if(memory&&defaultController){memory.textContent=settings().backgroundAutoLoad?'Turn off chat-load background':'Turn on chat-load background';memory.setAttribute('aria-pressed',String(Boolean(settings().backgroundAutoLoad)));memorySummary.textContent=`Chat-load: ${defaultController.summary()}`;}const memoryDetail=picker.querySelector('[data-bg-memory-detail]');if(memoryDetail)memoryDetail.textContent=defaultController?.detail()||'Restores a saved or matching background when opening a chat.';
}
export function refreshBackgrounds(layout) {
    if(!panel)return;
    refreshLinkedArrows();
    const showImages=window.ImmersiveGroupsGallery?.getShortcutState?.().showInScene===true;
    panel.hidden=!settings().enableVN_UI||settings().sheldCharacterControls===false||(!settings().stageShowBackground&&!showImages);
    if(!imageMenu&&window.ImmersiveGroupsGallery?.mountQuickSend)imageMenu=window.ImmersiveGroupsGallery.mountQuickSend(picker.querySelector('[data-media-pane="images"]'));
    const available={backgrounds:settings().stageShowBackground===true,images:showImages};
    if(!available[mediaPane])mediaPane=available.backgrounds?'backgrounds':'images';
    picker.querySelector('[data-media-tabs]').hidden=!(available.backgrounds&&available.images);
    for(const tab of picker.querySelectorAll('[data-media-tab]')){tab.hidden=!available[tab.dataset.mediaTab];tab.setAttribute('aria-selected',String(mediaPane===tab.dataset.mediaTab));tab.tabIndex=mediaPane===tab.dataset.mediaTab?0:-1;}
    for(const pane of picker.querySelectorAll('[data-media-pane]'))pane.hidden=pane.dataset.mediaPane!==mediaPane;
    imageMenu?.refresh();
    const target=layout.stageBackgroundPlacement==='bottom'?api.bottom:api.top;
    if(panel.parentElement!==target)target.append(panel);
    if(panel.hidden)popup.close();
    picker.querySelector('[data-bg-model-lock]').hidden=mediaPane!=='backgrounds';favorites();
}
function renderLibrary() {
    const list=dialog.querySelector('[data-bg-list]'),search=dialog.querySelector('[data-bg-search]').value.toLocaleLowerCase();list.replaceChildren();
    for(const file of files.filter(f=>f.toLocaleLowerCase().includes(search))){
        const row=el('div');row.className='ig-background-row';
        const image=el('img');image.src=getBackgroundPath(file);image.loading='lazy';image.alt='';
        const star=el('button',(settings().backgroundFavorites||[]).includes(file)?'★':'☆');star.type='button';star.className='menu_button ig-star';star.setAttribute('aria-label',`Star ${file}`);star.setAttribute('aria-pressed',String((settings().backgroundFavorites||[]).includes(file)));
        star.addEventListener('click',()=>{const saved=settings().backgroundFavorites||[];settings().backgroundFavorites=saved.includes(file)?saved.filter(f=>f!==file):[...saved,file];saveLibrary();renderLibrary();favorites();});
        const label=el('span',file);label.className='ig-background-name';
        const use=el('button','Use');use.type='button';use.className='menu_button';use.dataset.bgUse='';use.addEventListener('click',()=>{try{pickBackground(file);status(`Selected ${file}`);}catch(e){status(e.message);}});
        const bound=el('details');bound.append(el('summary','Character bindings'));
        bound.append(el('small','Linked backgrounds appear for their characters even without a star. No characters selected: available to everyone when starred. Optional chat-load defaults can select a bound scene; configure them under Backgrounds → On chat load.'));
        for(const c of api.characters()) {const item=el('label'),check=el('input');check.type='checkbox';check.checked=bindings(file).includes(c.avatar);check.addEventListener('change',()=>{const avatars=bindings(file).filter(a=>a!==c.avatar);if(check.checked)avatars.push(c.avatar);Object.defineProperty(settings().backgroundBindings,file,{value:avatars,writable:true,enumerable:true,configurable:true});saveLibrary();favorites();});item.append(check,document.createTextNode(c.name));bound.append(item);}
        const notes=el('label');notes.className='ig-background-description';notes.append(document.createTextNode('Scene description'));
        const input=el('textarea');input.className='text_pole';input.rows=2;input.maxLength=12000;input.value=description(file);input.placeholder='Location, atmosphere and useful scene details for Automation context';input.setAttribute('aria-label',`Scene description for ${file}`);
        input.addEventListener('input',()=>{Object.defineProperty(settings().backgroundDescriptions,file,{value:input.value.slice(0,12000),writable:true,enumerable:true,configurable:true});saveLibrary();});notes.append(input);
        row.append(image,star,label,use,notes,bound);list.append(row);
    }
}
async function openLibrary(view={}) {
    if(window.ImmersiveGroupsGallery?.openLibrary)return window.ImmersiveGroupsGallery.openLibrary({type:'background',...view});
    if(!dialog.open)dialog.showModal();status('Loading backgrounds…');
    if(loading)return;loading=true;
    try{await readBackgrounds();renderLibrary();favorites();status(`${files.length} backgrounds. Star favorites to show them on the Sheld.`);}catch(error){status(error.message);}finally{loading=false;}
}
export function setupBackgrounds(services) {
    api=services;const s=settings();
    document.addEventListener('click',event=>{const node=event.target.closest?.('.bg_example');if(!node||node.dataset.igLinkedManaged==='true'||isIgnoredBackgroundClick(event,node))return;const file=node.getAttribute('bgfile');queueMicrotask(()=>applyLinkedBackgroundOutfits(file).catch(error=>console.warn('[ImmersiveGroups] Linked outfits:',error.message)));},true);if(!Array.isArray(s.backgroundFavorites))s.backgroundFavorites=[];if(!s.backgroundBindings||typeof s.backgroundBindings!=='object'||Array.isArray(s.backgroundBindings))s.backgroundBindings={};
    if(!s.backgroundDescriptions||typeof s.backgroundDescriptions!=='object'||Array.isArray(s.backgroundDescriptions))s.backgroundDescriptions={};
    if(!s.backgroundGroupBindings||typeof s.backgroundGroupBindings!=='object'||Array.isArray(s.backgroundGroupBindings))s.backgroundGroupBindings={};
    panel=el('div');panel.className='ig-background-controls';
    linkedNav=el('div');linkedNav.id='ig-linked-background-nav';linkedNav.setAttribute('aria-label','Linked background navigation');linkedNav.hidden=true;
    for(const [direction,label] of [[-1,'Previous linked background'],[1,'Next linked background']]){const button=el('button',direction<0?'‹':'›');button.type='button';button.className='prome-stage-button';button.dataset[direction<0?'bgPrevious':'bgNext']='';button.setAttribute('aria-label',label);button.title=label;button.addEventListener('click',()=>{const file=nextLinkedBackground(files,settings(),api.characters().map(c=>c.avatar),currentBackground(),direction);if(file)try{pickBackground(file);}catch(error){console.warn('[ImmersiveGroups]',error.message);}});linkedNav.append(button);}
    document.getElementById('prome-stage-manage').after(linkedNav);
    window.addEventListener('ig-background-catalog-change',()=>{favorites();refreshLinkedArrows();});
    window.addEventListener('ig-binding-groups-change',()=>{favorites();refreshLinkedArrows();});
    document.addEventListener('click',event=>{const node=event.target.closest?.('.bg_example');if(node&&!isIgnoredBackgroundClick(event,node)){linkedCursor=node.getAttribute('bgfile')||'';requestAnimationFrame(refreshLinkedArrows);}},true);
    const toggle=el('button');toggle.type='button';toggle.className='prome-stage-button';toggle.title='Backgrounds & images';toggle.setAttribute('aria-label','Backgrounds and images');toggle.innerHTML='<i class="fa-solid fa-image" aria-hidden="true"></i>';panel.append(toggle);api.top.append(panel);
    picker=el('section');picker.className='ig-background-popover';picker.setAttribute('aria-label','Backgrounds and images');picker.innerHTML=`<header><strong>Backgrounds &amp; images</strong><div class="ig-media-header-actions"><button type="button" data-bg-model-lock aria-label="Lock model background changes" aria-pressed="false">🔓</button><button type="button" data-media-close aria-label="Close backgrounds and images">×</button></div></header>
    <div class="ig-media-tabs" data-media-tabs role="tablist" aria-label="Scene media"><button type="button" role="tab" id="ig-media-backgrounds-tab" data-media-tab="backgrounds" aria-controls="ig-media-backgrounds">Backgrounds</button><button type="button" role="tab" id="ig-media-images-tab" data-media-tab="images" aria-controls="ig-media-images">Send image</button></div>
    <div id="ig-media-backgrounds" class="ig-media-content" data-media-pane="backgrounds" role="tabpanel" aria-labelledby="ig-media-backgrounds-tab"><div class="ig-media-search-row"><input type="search" class="text_pole" data-bg-quick-search placeholder="Find a background" aria-label="Search scene backgrounds"><button type="button" class="menu_button" data-bg-view aria-label="Use compact background list" aria-pressed="false">☷</button></div><div class="ig-media-pools" aria-label="Background pool"><button type="button" data-bg-pool="linked">Linked</button><button type="button" data-bg-pool="starred">Starred</button><button type="button" data-bg-pool="all">All</button></div><label class="ig-media-filter">For<select data-bg-character aria-label="Background character filter"></select></label><div class="ig-media-results" data-bg-results></div><footer class="ig-media-footer ig-background-footer"><details class="ig-background-memory"><summary data-bg-memory-summary>Chat-load: Off</summary><div class="ig-media-memory"><button type="button" class="menu_button" data-bg-memory aria-pressed="false">Turn on chat-load background</button><button type="button" class="menu_button" data-bg-memory-settings>Settings</button></div><small data-bg-memory-detail></small></details><button type="button" class="menu_button" data-bg-manage>Open library</button><small role="status" data-bg-quick-status>Choose a background to apply it.</small></footer></div>
    <div id="ig-media-images" data-media-pane="images" role="tabpanel" aria-labelledby="ig-media-images-tab" hidden></div>`;
    const libraryView=()=>({search:picker.querySelector('[data-bg-quick-search]').value,character:picker.querySelector('[data-bg-character]').value.startsWith('preset:')?'':picker.querySelector('[data-bg-character]').value,group:picker.querySelector('[data-bg-character]').value.startsWith('preset:')?picker.querySelector('[data-bg-character]').value.slice(7):''});
    backgroundGrid=mountMediaGrid(picker.querySelector('[data-bg-results]'),{label:'Available backgrounds',onEmptyAction:()=>{popup.close();openLibrary(libraryView());},onSelect:async entry=>{const notice=picker.querySelector('[data-bg-quick-status]');try{const pending=pickBackground(entry.id);favorites();notice.textContent=`Selected ${entry.name}`;await pending;}catch(error){notice.textContent=error.message;}}});
    picker.querySelector('[data-bg-model-lock]').addEventListener('click',()=>{settings().backgroundAutomationLocked=!settings().backgroundAutomationLocked;favorites();saveSettingsDebounced();window.dispatchEvent(new Event('ig-layout-change'));});
    picker.querySelector('[data-bg-quick-search]').addEventListener('input',favorites);
    for(const button of picker.querySelectorAll('[data-bg-pool]'))button.addEventListener('click',()=>{backgroundPool=button.dataset.bgPool;backgroundPoolTouched=true;favorites();});
    picker.querySelector('[data-bg-view]').addEventListener('click',event=>{backgroundView=backgroundView==='grid'?'list':'grid';event.currentTarget.setAttribute('aria-pressed',String(backgroundView==='list'));event.currentTarget.setAttribute('aria-label',backgroundView==='list'?'Use background thumbnails':'Use compact background list');favorites();});
    document.addEventListener('click',event=>{const node=event.target.closest?.('.bg_example');if(node&&!isIgnoredBackgroundClick(event,node)&&node.dataset.igAutomatic!=='true')backgroundRevision++;},true);
    popup=floatingPanel(toggle,picker,{allowOverlap:true});
    picker.querySelector('[data-media-close]').addEventListener('click',()=>popup.close(true));
    for(const tab of picker.querySelectorAll('[data-media-tab]')){
        tab.addEventListener('click',()=>{mediaPane=tab.dataset.mediaTab;refreshBackgrounds(layoutSettings());popup.position();});
        tab.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const tabs=[...picker.querySelectorAll('[data-media-tab]')].filter(n=>!n.hidden);const next=tabs[event.key==='Home'?0:event.key==='End'?tabs.length-1:(tabs.indexOf(tab)+1)%tabs.length];next?.click();next?.focus();});
    }
    window.addEventListener('ig-gallery-change',()=>refreshBackgrounds(layoutSettings()));
    toggle.addEventListener('click',async()=>{if(popup.isOpen){popup.close();return;}refreshBackgrounds(layoutSettings());popup.open();if(!files.length&&!loading){loading=true;try{await readBackgrounds();favorites();popup.position();}catch(error){console.warn('[ImmersiveGroups]',error.message);}finally{loading=false;}}});
    picker.querySelector('[data-bg-character]').addEventListener('change',favorites);
    picker.querySelector('[data-bg-character]').addEventListener('blur',favorites);
    picker.querySelector('[data-bg-manage]').addEventListener('click',()=>{popup.close();openLibrary(libraryView());});
    picker.querySelector('[data-bg-memory]').addEventListener('click',()=>{defaultController?.setEnabled(!settings().backgroundAutoLoad);favorites();popup.position();});
    picker.querySelector('[data-bg-memory-settings]').addEventListener('click',()=>{popup.close();defaultController?.openSettings();});
    window.addEventListener('ig-background-default-status',favorites);
    dialog=el('dialog');dialog.className='prome-outfit-dialog ig-background-dialog';dialog.innerHTML='<div class="prome-outfit-dialog-header"><h3>Background library</h3><button type="button" class="menu_button" data-bg-close>Close</button></div><div class="prome-outfit-dialog-body"><input type="search" class="text_pole" data-bg-search placeholder="Find a background" aria-label="Find a background"><p data-bg-status role="status"></p><div data-bg-list></div></div>';document.body.append(dialog);
    dialog.querySelector('[data-bg-close]').addEventListener('click',()=>dialog.close());dialog.querySelector('[data-bg-search]').addEventListener('input',renderLibrary);
    document.getElementById('ig-open-backgrounds')?.addEventListener('click',openLibrary);
    defaultController=setupBackgroundDefaults({settings,characters:api.characters,readFiles:readBackgrounds,pick:pickBackground,matchUrl:matchBackgroundUrl});
    // Load once only if the selector is enabled; otherwise the library loads on demand.
    loadBackgroundsIfNeeded();
    window.addEventListener('ig-layout-change',loadBackgroundsIfNeeded);
}
