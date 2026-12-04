// SPDX-License-Identifier: AGPL-3.0-only
import { getContext } from '../../../../extensions.js';
import { saveSettingsDebounced, eventSource, event_types, chat_metadata } from '../../../../../script.js';
import { chooseBackgroundDefault, rememberBackgroundChoice } from './background-model.js';
const el=(tag,text='')=>{const n=document.createElement(tag);n.textContent=text;return n;};
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o||{},k);
// Only extension settings are saved here. Never save, reload, or edit chat messages.
export function setupBackgroundDefaults({settings,characters,readFiles,pick,matchUrl}) {
    let timer,epoch=0,stoppedScope='',lastScope='',pendingScope='',appliedScope='',lastResult='',applying=false,dirtySave=false;
    const avatars=()=>characters().map(c=>c.avatar).sort();
    const chatKey=()=>{const ctx=getContext(),id=ctx.getCurrentChatId?.();if(!id)return '';if(ctx.groupId!=null)return JSON.stringify([`group:${ctx.groupId}`,String(id)]);const avatar=ctx.characters?.[ctx.characterId]?.avatar||'';return avatar?JSON.stringify([`character:${avatar}`,String(id)]):'';};
    const scope=()=>JSON.stringify([chatKey(),avatars()]);
    const report=text=>{if(status)status.textContent=text;lastResult=text;window.dispatchEvent(new Event('ig-background-default-status'));};
    const flushSave=()=>{if(!dirtySave)return;dirtySave=false;saveSettingsDebounced.flush?.();};
    function saveChoice(file,{recent=true}={}){
        const key=chatKey();
        if(!key||typeof file!=='string'||!file)return false;
        Object.defineProperty(settings().backgroundChatChoices||={},key,{value:file,writable:true,enumerable:true,configurable:true});
        if(recent)rememberBackgroundChoice(settings(),file);
        dirtySave=true;saveSettingsDebounced();
        return true;
    }
    function cancel(){clearTimeout(timer);epoch++;pendingScope='';}
    function manual(file){cancel();stoppedScope=scope();saveChoice(file,{recent:true});report('Manual background choice kept for this chat.');}
    function remember(file){cancel();stoppedScope=scope();if(saveChoice(file,{recent:false}))report(`Saved ${file} for this chat.`);}
    async function apply(token,expected){
        const valid=()=>token===epoch&&scope()===expected&&settings().backgroundAutoLoad&&stoppedScope!==expected&&!chat_metadata?.custom_background;
        if(token===epoch&&scope()===expected&&settings().backgroundAutoLoad&&stoppedScope!==expected&&chat_metadata?.custom_background){pendingScope='';report('Blocked by native chat background lock.');return;}
        if(!valid())return;
        try{
            const files=await readFiles();
            if(token===epoch&&scope()===expected&&settings().backgroundAutoLoad&&stoppedScope!==expected&&chat_metadata?.custom_background){pendingScope='';report('Blocked by native chat background lock.');return;}
            if(!valid())return;
            const s=settings(),key=chatKey(),saved=s.backgroundRestoreChat&&own(s.backgroundChatChoices,key)?s.backgroundChatChoices[key]:'';
            const choice=files.includes(saved)?{file:saved,reason:'saved chat background'}:chooseBackgroundDefault(files,s,avatars());
            if(!choice){pendingScope='';appliedScope=expected;report('No matching default or shared linked background.');return;}
            if(!valid())return;
            applying=true;
            try{pick(choice.file,{automatic:true,isCurrent:valid});}finally{applying=false;}
            pendingScope='';appliedScope=expected;
            report(`Requested ${choice.file} (${choice.reason}).`);
        }catch(error){if(token===epoch)pendingScope='';report(error.message);console.warn('[ImmersiveGroups] Background default:',error.message);}
    }
    function schedule({force=false}={}){
        const current=scope();
        if(current!==lastScope){lastScope=current;stoppedScope='';appliedScope='';lastResult='';window.dispatchEvent(new Event('ig-background-default-status'));}
        if(!force&&(current===pendingScope||current===appliedScope))return;
        cancel();
        if(!settings().backgroundAutoLoad||!chatKey()||!avatars().length)return;
        pendingScope=current;
        const token=epoch,delay=Math.max(0,Math.min(10000,Number(settings().backgroundAutoDelay)||0));
        timer=setTimeout(()=>apply(token,current),delay);
    }
    // Native user choices also cancel in-flight fetches and pending delayed defaults.
    document.addEventListener('click',event=>{
        const node=event.target.closest?.('.bg_example');
        if(!node||node.dataset.igAutomatic==='true')return;
        const managed=node.dataset.igLinkedManaged==='true';
        const control=!managed&&event.target.closest?.('.jg-button,.mobile-only-menu-toggle');
        const selecting=!managed&&document.getElementById('Backgrounds')?.classList.contains('bg-selection-mode')&&node.getAttribute('custom')!=='true';
        if(!(control&&node.contains(control))&&!selecting)manual(node.getAttribute('bgfile'));
    },true);
    window.addEventListener('pagehide',flushSave);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)flushSave();});
    if(event_types.CHAT_CHANGED)eventSource.on(event_types.CHAT_CHANGED,()=>{refreshCharacters();schedule({force:true});});
    if(event_types.GROUP_UPDATED)eventSource.on(event_types.GROUP_UPDATED,()=>{refreshCharacters();schedule();});
    for(const key of ['APP_READY','SETTINGS_UPDATED'])if(event_types[key])eventSource.on(event_types[key],()=>{if(scope()!==lastScope){refreshCharacters();schedule();}});
    if(event_types.FORCE_SET_BACKGROUND)eventSource.on(event_types.FORCE_SET_BACKGROUND,payload=>{
        if(applying||chat_metadata?.custom_background||!chatKey()||pendingScope===scope())return;
        const raw=typeof payload==='string'?payload:payload?.path||payload?.url||'';
        const file=matchUrl?.(raw)||(typeof payload?.path==='string'&&!payload.path.includes('/')&&!payload.path.includes('(')?payload.path:null);
        if(file)remember(file);
    });
    const pane=document.getElementById('ig-pane-backgrounds'),section=el('details');section.className='ig-advanced ig-background-defaults';section.append(el('summary','On chat load'));
    const enabled=el('input');enabled.type='checkbox';enabled.checked=Boolean(settings().backgroundAutoLoad);enabled.dataset.bgAuto='';const enabledLabel=el('label');enabledLabel.append(enabled,document.createTextNode(' Load a matching background when opening a chat'));section.append(enabledLabel,el('small','Off by default. Enable this to restore saved and linked backgrounds when you open a chat.'));
    const delay=el('input');delay.type='number';delay.className='text_pole';delay.min=0;delay.max=10000;delay.step=100;delay.value=settings().backgroundAutoDelay??1000;delay.setAttribute('aria-label','Background load delay (ms)');const delayLabel=el('label','Delay (milliseconds, 0–10000)');delayLabel.append(delay);section.append(delayLabel);
    const restore=el('input');restore.type='checkbox';restore.checked=settings().backgroundRestoreChat!==false;const restoreLabel=el('label');restoreLabel.append(restore,document.createTextNode(' Restore the last background chosen for this chat first'));section.append(restoreLabel);
    const fallback=el('select');fallback.setAttribute('aria-label','Global default background');const fallbackLabel=el('label','Global fallback');fallbackLabel.append(fallback);section.append(fallbackLabel);
    const loadingOptions=el('fieldset');loadingOptions.className='ig-background-loading-options';loadingOptions.append(el('legend','Loading behavior'),delayLabel,restoreLabel,fallbackLabel);section.append(loadingOptions);
    const syncLoading=()=>{loadingOptions.disabled=!enabled.checked;};syncLoading();
    const priority=el('details');priority.append(el('summary','How background priority works'),el('small','Priority: saved chat choice → exact group → shared character rule → individual character rule → global fallback → most recently selected matching linked background → first shared linked background. Rules of the same kind use the order below. Native chat background locks always take precedence. A manual choice cancels pending loading.'));section.append(priority);
    const toolbar=el('div');toolbar.className='ig-tool-actions';const refresh=el('button','Refresh backgrounds');refresh.type='button';refresh.className='menu_button';const forget=el('button','Forget saved background for this chat');forget.type='button';forget.className='menu_button';toolbar.append(refresh,forget);section.append(toolbar);
    const list=el('div');list.dataset.bgRules='';section.append(list);
    const form=el('details');form.append(el('summary','Add default rule'));
    const title=el('input');title.type='text';title.className='text_pole';title.maxLength=80;title.placeholder='Optional rule name';title.setAttribute('aria-label','Background rule name');form.append(title);
    const match=el('select');match.setAttribute('aria-label','Background rule matching');for(const [value,label] of [['exact','Exactly these chat members'],['all','Chat includes all selected members'],['character','A single character is present']])match.append(new Option(label,value));form.append(match);
    const members=el('div');members.className='ig-background-rule-members';form.append(members);
    const file=el('select');file.setAttribute('aria-label','Rule default background');form.append(file);
    const add=el('button','Add rule');add.type='button';add.className='menu_button';form.append(add);section.append(form);
    const status=el('small');status.setAttribute('role','status');status.dataset.bgDefaultStatus='';section.append(status);pane?.append(section);
    let files=[];
    function refreshCharacters(){const selected=[...members.querySelectorAll('input:checked')].map(n=>n.value);members.replaceChildren();for(const c of characters()){const label=el('label'),check=el('input');check.type='checkbox';check.value=c.avatar;check.checked=!selected.length||selected.includes(c.avatar);label.append(check,document.createTextNode(c.name));members.append(label);}renderRules();}
    function renderRules(){list.replaceChildren();const rules=settings().backgroundDefaultRules||[];if(!rules.length)list.append(el('small','No explicit rules. Add one for a character or for the current group.'));for(const [index,rule] of rules.entries()){
        const row=el('div');row.className='ig-background-rule';
        const names=(rule.characters||[]).map(avatar=>characters().find(c=>c.avatar===avatar)?.name||avatar).join(', ');
        row.append(el('strong',rule.label||rule.file),el('small',`${rule.match==='exact'?'Exactly':rule.match==='all'?'Includes all':'Character'}: ${names} → ${rule.file}`));
        const enabled=el('input');enabled.type='checkbox';enabled.checked=rule.enabled!==false;const enabledLabel=el('label');enabledLabel.append(enabled,document.createTextNode(' Enabled'));enabled.addEventListener('change',()=>{rule.enabled=enabled.checked;saveSettingsDebounced();});row.append(enabledLabel);
        const actions=el('div');actions.className='ig-tool-actions';for(const [label,direction] of [['↑',-1],['↓',1],['Delete',0]]){const button=el('button',label);button.type='button';button.className='menu_button';button.setAttribute('aria-label',`${label==='Delete'?'Delete':direction<0?'Move up':'Move down'} ${rule.label||rule.file}`);button.disabled=direction<0?index===0:direction>0?index===rules.length-1:false;button.addEventListener('click',()=>{if(direction){[rules[index],rules[index+direction]]=[rules[index+direction],rules[index]];}else rules.splice(index,1);saveSettingsDebounced();renderRules();});actions.append(button);}row.append(actions);list.append(row);
    }}
    async function load(){try{files=await readFiles();for(const select of [fallback,file]){const previous=select===fallback?settings().backgroundGlobalDefault:select.value;select.replaceChildren(new Option(select===fallback?'None — use linked backgrounds':'Choose background',''),...files.map(f=>new Option(f,f)));select.value=previous||'';}report(`${files.length} backgrounds available.`);}catch(error){report(error.message);}}
    enabled.addEventListener('change',()=>{settings().backgroundAutoLoad=enabled.checked;syncLoading();saveSettingsDebounced();schedule({force:true});window.dispatchEvent(new Event('ig-background-default-status'));});
    delay.addEventListener('change',()=>{const value=Number(delay.value);settings().backgroundAutoDelay=Number.isFinite(value)?Math.max(0,Math.min(10000,value)):1000;delay.value=settings().backgroundAutoDelay;saveSettingsDebounced();schedule({force:true});});
    restore.addEventListener('change',()=>{settings().backgroundRestoreChat=restore.checked;saveSettingsDebounced();});
    fallback.addEventListener('change',()=>{settings().backgroundGlobalDefault=fallback.value;saveSettingsDebounced();});
    refresh.addEventListener('click',load);section.addEventListener('toggle',()=>{if(section.open&&!files.length)load();});
    forget.addEventListener('click',()=>{const key=chatKey();if(key)delete settings().backgroundChatChoices?.[key];saveSettingsDebounced();report('Saved choice forgotten. A linked fallback may still select the same background.');});
    add.addEventListener('click',()=>{const selected=[...members.querySelectorAll('input:checked')].map(n=>n.value);if(!file.value||!selected.length){report('Choose a background and at least one character.');return;}if(match.value==='character'&&selected.length!==1){report('A single-character rule needs exactly one selected character.');return;}(settings().backgroundDefaultRules||=[]).push({label:title.value.trim(),file:file.value,characters:selected,match:match.value,enabled:true});saveSettingsDebounced();renderRules();report('Default rule added.');});
    const summary=()=>!settings().backgroundAutoLoad?'Off':chat_metadata?.custom_background?'Blocked by chat background lock':!chatKey()?'Open a chat':'On';
    const setEnabled=value=>{if(enabled.checked!==Boolean(value)){enabled.checked=Boolean(value);enabled.dispatchEvent(new Event('change',{bubbles:true}));}};
    const openSettings=()=>{const outer=document.getElementById('rm_extensions_block');if(outer&&getComputedStyle(outer).display==='none')document.querySelector('#extensions-settings-button > .drawer-toggle')?.click();const tab=document.getElementById('ig-tab-backgrounds'),drawer=document.querySelector('.prome-vn-settings .inline-drawer-content');if(drawer&&getComputedStyle(drawer).display==='none')drawer.previousElementSibling?.click();tab?.click();section.open=true;section.scrollIntoView({block:'nearest'});enabled.focus({preventScroll:true});};
    refreshCharacters();schedule();return {cancel,manual,remember,schedule,summary,detail:()=>lastResult,setEnabled,openSettings};
}
