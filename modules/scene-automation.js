// SPDX-License-Identifier: AGPL-3.0-only
import { diagnostic, diagnosticOperation } from './diagnostics.js';
import { extension_settings, getContext } from '../../../../extensions.js';
import { eventSource, event_types, saveSettingsDebounced, isGenerating } from '../../../../../script.js';
import { extensionName } from '../constants.js';
import { getSceneContext, stageCharacters, requestAutomaticOutfit } from './stage-controls.js';
import { onCatalogChange } from './outfit-catalog.js';
import { ensureBackgrounds, requestAutomaticBackground } from './scene-backgrounds.js';
import { automationSettings, isCommandless, SCENE_PROMPT_KEY, buildSceneInventory, buildScenePrompt, messageSpeaker, parseSceneCommands, allowedSceneCommand, sceneCommandRejection, stripSceneCommands, stripSceneHistoryPrompt, plannerMessages, recentPlannerMessages, DEFAULT_ALL_INSTRUCTIONS, DEFAULT_SPEAKER_INSTRUCTIONS } from './scene-automation-model.js';
import { renderSceneCommandText } from './scene-command-view.js';
import { callScenePlanner } from './scene-api.js';
import { routingSettings, availableProfiles, resolveTaskProfile, shouldCombineTrackers } from './llm-routing.js';

const root=()=>extension_settings[extensionName],settings=()=>automationSettings(root().sceneAutomation);
let epoch=0,ticket=null,drafted='',previewSpeaker='',apiBusy=false,apiAbort=null,previewTimer,domFrame=null,panel,statusText='Scene automation is off.',apiKey='',tokenSerial=0;
let pendingApi=null,autoTimer=null,groupRunning=false;
let streamTimer=null;
const chatKey=()=>{const c=getContext();return JSON.stringify([c.groupId??null,c.getCurrentChatId?.()??null,c.groupId==null?c.characters?.[c.characterId]?.avatar||'':null]);};
function lastReply(){const chat=getContext().chat||[];for(let i=chat.length-1;i>=0;i--)if(!chat[i].is_user&&!chat[i].is_system)return {message:chat[i],index:i};return null;}
function speaker({force_chid}={}){
    const c=getContext(),members=stageCharacters(),forced=c.characters?.[force_chid]?.avatar,current=c.characters?.[c.characterId]?.avatar;
    return [forced,drafted,current,messageSpeaker(lastReply()?.message,members)].find(avatar=>members.some(member=>member.avatar===avatar))||'';
}
function inventory(avatar){return buildSceneInventory(getSceneContext(),avatar,settings());}
const OFF_STATUS='Scene automation is off.';
// The "off" line only applies while the master switch is off.
const shownStatus=()=>statusText===OFF_STATUS&&settings().enabled?'':statusText;
function status(text){statusText=text;const node=panel?.querySelector('[data-scene-status]');if(node)node.textContent=shownStatus();}
function cancel(){epoch++;ticket=null;pendingApi=null;clearTimeout(autoTimer);autoTimer=null;clearTimeout(streamTimer);streamTimer=null;apiAbort?.abort();}
let commandObserver=null,commandChat=null,allCommandRows=false;
const commandRows=new Set();
function renderCommands(rows){
    if(rows===undefined)allCommandRows=true;else for(const row of rows)commandRows.add(row);
    if(domFrame!==null)return;
    domFrame=requestAnimationFrame(()=>{
        domFrame=null;const s=settings(),chat=document.getElementById('chat');
        if(commandChat!==chat){commandObserver?.disconnect();commandChat=chat;allCommandRows=true;}
        const targets=allCommandRows?chat?.querySelectorAll('.mes_text')||[]:[...commandRows];
        allCommandRows=false;commandRows.clear();commandObserver?.disconnect();
        try{for(const row of targets)if(row.isConnected)renderSceneCommandText(row,s.enabled&&!isCommandless(s)&&s.hideCommands);}
        finally{if(commandChat?.isConnected)commandObserver?.observe(commandChat,{childList:true,subtree:true,characterData:true});}
    });
}
function changedCommandRows(records){
    const rows=new Set();
    for(const record of records){
        const element=record.target.nodeType===Node.ELEMENT_NODE?record.target:record.target.parentElement,row=element?.closest('.mes_text');
        if(row)rows.add(row);
        for(const node of record.addedNodes||[])if(node.nodeType===Node.ELEMENT_NODE){if(node.matches('.mes_text'))rows.add(node);for(const child of node.querySelectorAll('.mes_text'))rows.add(child);}
    }
    if(rows.size){renderCommands(rows);scheduleStreaming();}
}

function updateInjection(avatar=speaker(),skip=false){
    const s=settings(),text=!skip&&s.enabled&&s.mode==='prompt'?buildScenePrompt(inventory(avatar),s):'';
    getContext().setExtensionPrompt?.(SCENE_PROMPT_KEY,text,1,s.depth,false,0);
    diagnostic('context.injection',{enabled:Boolean(text),promptCharacters:text.length,depth:Number(s.depth),mode:s.mode});
    return text;
}
async function prepare(avatar){if(settings().backgrounds)await ensureBackgrounds();return inventory(avatar);}
function snapshot(message,index,offered,automatic=false){return {key:chatKey(),epoch,message,index,automatic,text:message.mes,swipe:message.swipe_id,inventory:offered,chatId:getContext().getCurrentChatId?.(),groupId:getContext().groupId};}
function validSnapshot(snap){const c=getContext(),s=settings();return s.enabled&&!isCommandless(s)&&(!snap.recent||snap.recent.every(r=>c.chat?.includes(r.message)&&r.message.mes===r.text&&r.message.swipe_id===r.swipe))&&(!snap.automatic||(s.mode==='api'&&s.apiAutoAfterReply&&c.chat?.at(-1)===snap.message))&&snap.epoch===epoch&&snap.key===chatKey()&&c.chat?.[snap.index]===snap.message&&(snap.streaming?String(snap.message.mes).startsWith(snap.text):snap.message.mes===snap.text)&&snap.message.swipe_id===snap.swipe;}
async function execute(text,snap,seen=null){
    const parsed=parseSceneCommands(text),results=[];
    if(seen&&parsed.commands.length&&parsed.commands.every((command,index)=>seen.has(index+':'+JSON.stringify(command))))return {results,issues:parsed.issues};
    const trace=diagnosticOperation('automation.execute',{commands:parsed.commands.length,issues:parsed.issues.length,streaming:Boolean(snap.streaming)});
    for(const [commandIndex,command] of parsed.commands.entries()){
        const identity=commandIndex+':'+JSON.stringify(command);if(seen?.has(identity))continue;
        if(!validSnapshot(snap)){results.push({type:command.type,applied:false,reason:'Chat, message or settings changed.',diagnosticReason:'stale'});break;}
        seen?.add(identity);
        const scene=getSceneContext();
        const rejected=sceneCommandRejection(command,snap.inventory,scene,settings());
        if(rejected){const messages={locked:'Automatic changes are locked.',scope:'Outside the permitted character or background scope.',unavailable:'Outfit or background is no longer available in the offered catalog.',disabled:'This type of automatic change is disabled.',invalid:'Invalid scene command.'};results.push({type:command.type,applied:false,reason:messages[rejected],diagnosticReason:rejected});continue;}
        try{
            let applied=false;
            const isCurrent=()=>validSnapshot(snap)&&allowedSceneCommand(command,snap.inventory,getSceneContext(),settings());
            if(command.type==='outfit'){
                const current=scene.characters.find(c=>c.avatar===command.avatar);
                if(current.currentOutfit===command.folder){results.push({type:'outfit',applied:false,reason:'Already wearing this outfit.',diagnosticReason:'unchanged'});continue;}
                applied=await requestAutomaticOutfit({...command,chatId:snap.chatId,groupId:snap.groupId,allowDuringGeneration:true,isCurrent});
            }else{
                if(scene.backgrounds.current===command.file){results.push({type:'background',applied:false,reason:'Background already selected.',diagnosticReason:'unchanged'});continue;}
                applied=await requestAutomaticBackground({...command,chatId:snap.chatId,groupId:snap.groupId,isCurrent,excludeAvatars:parsed.commands.filter(c=>c.type==='outfit'&&allowedSceneCommand(c,snap.inventory,scene,settings())).map(c=>c.avatar)});
            }
            results.push({type:command.type,applied,reason:applied?'Applied.':'Change cancelled.',diagnosticReason:applied?undefined:'other'});
        }catch(error){results.push({type:command.type,applied:false,reason:error.message,diagnosticReason:'error'});}
    }
    const changed=results.filter(r=>r.applied).length;
    for(const result of results) {
        const reason=result.diagnosticReason;
        trace.step({kind:result.type,outcome:result.applied?'applied':reason==='error'?'failed':['stale','other'].includes(reason)?'cancelled':'skipped',reason});
    }
    trace.finish({outcome:'completed',applied:changed,skipped:results.length-changed});
    status(`${changed} scene change${changed===1?'':'s'} applied.${results.length>changed?' '+results.filter(r=>!r.applied).map(r=>r.reason).join(' '):''}${parsed.issues.length?' '+parsed.issues.join(' '):''}${!results.length&&!parsed.issues.length?' No applicable scene commands.':''}`);
    updateInjection();renderCommands();return {results,issues:parsed.issues};
}
async function begin(type,options={},dryRun=false){
    if(['quiet','impersonate'].includes(type)||(apiBusy&&!apiAbort?.signal.aborted)){updateInjection('',true);return;}
    const avatar=speaker(options),s=settings();
    if(!dryRun){cancel();ticket=null;}
    if(!s.enabled){updateInjection();return;}
    const marker=epoch,key=chatKey(),chat=getContext().chat||[],last=chat.at(-1);
    const initial={length:chat.length,message:last,text:last?.mes,swipe:last?.swipe_id};
    let offered;
    try{offered=await prepare(avatar);}catch(error){status(`Could not load scene context: ${error.message}`);updateInjection('',true);return;}
    if(marker!==epoch||key!==chatKey())return;
    updateInjection(avatar);
    if(!dryRun&&!isCommandless(s)&&(s.mode==='prompt'||s.apiAutoAfterReply))ticket={epoch:marker,key,mode:s.mode,inventory:offered,initial};
    if(dryRun)status('Prompt preview prepared; scene commands will not execute for a dry run.');
}
async function completed(id,type){
    renderCommands();const current=ticket;if(!current||['quiet','impersonate','first_message'].includes(type))return;
    const index=Number(id),chat=getContext().chat||[],message=chat[index];
    if(!Number.isInteger(index)||index!==chat.length-1||!message||message.is_user||message.is_system)return;
    if(current.epoch!==epoch||current.key!==chatKey())return;
    if(index<current.initial.length-1)return;
    if(message===current.initial.message&&message.mes===current.initial.text&&message.swipe_id===current.initial.swipe)return;
    current.finishing=true;clearTimeout(streamTimer);streamTimer=null;
    await current.streamWork;
    if(current.epoch!==epoch||current.key!==chatKey()||getContext().chat?.[index]!==message)return;
    ticket=null;
    const actualSpeaker=messageSpeaker(message,stageCharacters());
    // In speaker-only mode a generation cannot retarget itself by naming someone else.
    if(current.inventory.scope==='speaker'&&(!actualSpeaker||actualSpeaker!==current.inventory.speakerAvatar)){status('Ignored scene commands: reply speaker did not match the drafted character.');return;}
    if(current.mode==='api'){
        if(!settings().apiAutoAfterReply||settings().mode!=='api')return;
        pendingApi={...snapshot(message,index,current.inventory,true),queuedAt:Date.now()};
        status(groupRunning?'API analysis queued for the end of the group round…':'API analysis queued until roleplay generation finishes…');syncUi();scheduleAutomaticApi();return;
    }
    return execute(message.mes,snapshot(message,index,current.inventory),current.seen);
}
function scheduleStreaming(){
    if(streamTimer!==null||!ticket||ticket.finishing||ticket.mode!=='prompt')return;
    streamTimer=setTimeout(()=>{
        streamTimer=null;const current=ticket;if(!current||current.finishing||!isGenerating())return;
        if(current.streamBusy){current.streamAgain=true;return;}current.streamBusy=true;
        current.streamWork=(current.streamWork||Promise.resolve()).then(async()=>{
            if(ticket!==current||current.finishing||current.epoch!==epoch||current.key!==chatKey())return;
            const chat=getContext().chat||[],index=chat.length-1,message=chat[index];
            if(!message||message.is_user||message.is_system||index<current.initial.length-1||message===current.initial.message&&message.mes===current.initial.text&&message.swipe_id===current.initial.swipe)return;
            if(current.inventory.scope==='speaker'&&messageSpeaker(message,stageCharacters())!==current.inventory.speakerAvatar)return;
            const text=String(message.mes||''),prefix=text.slice(0,text.lastIndexOf('\n')+1);
            if(!prefix)return;
            if(current.streamMessage&&(message!==current.streamMessage||message.swipe_id!==current.streamSwipe||!text.startsWith(current.streamPrefix))){cancel();status('Streaming reply was revised; further scene changes cancelled. Already applied changes remain.');return;}
            current.streamMessage=message;current.streamSwipe=message.swipe_id;current.streamPrefix=prefix;current.seen||=new Set();
            if(!parseSceneCommands(prefix).commands.some((command,index)=>!current.seen.has(index+':'+JSON.stringify(command))))return;
            await execute(prefix,{...snapshot(message,index,current.inventory),streaming:true,text:prefix},current.seen);
        }).catch(()=>{if(ticket===current)status('Streaming scene command could not be applied.');}).finally(()=>{current.streamBusy=false;if(current.streamAgain&&ticket===current&&!current.finishing){current.streamAgain=false;scheduleStreaming();}});
    },60);
}
async function applyLastReply(){
    if(isGenerating()||apiBusy)throw new Error('Wait for the current generation to finish.');
    if(!settings().enabled||isCommandless(settings()))throw new Error('Enable scene commands and turn off descriptions-only mode first.');
    const last=lastReply();if(!last)throw new Error('No assistant reply is available.');
    const marker=epoch,key=chatKey(),offered=await prepare(messageSpeaker(last.message,stageCharacters()));
    if(marker!==epoch||key!==chatKey())throw new Error('Chat changed.');return execute(last.message.mes,snapshot(last.message,last.index,offered));
}
function scheduleAutomaticApi(){
    clearTimeout(autoTimer);autoTimer=null;
    if(!pendingApi||groupRunning)return;
    autoTimer=setTimeout(runAutomaticApi,100);
}
async function runAutomaticApi(){
    autoTimer=null;const pending=pendingApi,s=settings();if(!pending)return;
    if(!s.enabled||s.mode!=='api'||!s.apiAutoAfterReply||!validSnapshot(pending)||lastReply()?.message!==pending.message){pendingApi=null;syncUi();return;}
    if(groupRunning)return;
    if(isGenerating()||apiBusy){
        if(Date.now()-pending.queuedAt>120000){pendingApi=null;status('Automatic API analysis skipped: generation did not become idle. You can retry manually.');syncUi();return;}
        scheduleAutomaticApi();return;
    }
    pendingApi=null;
    try{await analyzeLastReply(pending);}catch(error){status(`Automatic API analysis: ${error.message}`);}
}
async function analyzeLastReply(automatic=null){
    if(isGenerating()||apiBusy)throw new Error('Wait for the current generation or automation request to finish.');
    const s=settings();if(!s.enabled||isCommandless(s))throw new Error('Enable scene commands and turn off descriptions-only mode first.');
    if(automatic&&(!s.apiAutoAfterReply||s.mode!=='api'||!validSnapshot(automatic)||lastReply()?.message!==automatic.message))return;
    pendingApi=null;clearTimeout(autoTimer);autoTimer=null;
    const last=lastReply();if(!last)throw new Error('No assistant reply is available.');
    const marker=epoch,key=chatKey(),text=last.message.mes,swipe=last.message.swipe_id,controller=new AbortController();
    // Reserve the request before any await so a double-click cannot bill twice.
    apiAbort=controller;apiBusy=true;panel.querySelector('[data-scene-api-response]').textContent='';syncUi();status(automatic?'Automatically analyzing the last assistant reply…':'Analyzing the last assistant reply…');
    const trace=diagnosticOperation('automation.api',{automatic:Boolean(automatic),transport:s.apiTransport});
    let diagnosticOutcome='failed';
    const timeout=setTimeout(()=>controller.abort(),90000);
    const aborted=new Promise((_,reject)=>{controller.signal.addEventListener('abort',()=>reject(new Error('Automation request cancelled.')),{once:true});});
    try{
        const offered=await Promise.race([prepare(messageSpeaker(last.message,stageCharacters())),aborted]);
        if(controller.signal.aborted||marker!==epoch||key!==chatKey()||text!==last.message.mes||swipe!==last.message.swipe_id||(automatic&&!validSnapshot(automatic)))throw new Error('Chat or reply changed.');
        const prompt=buildScenePrompt(offered,s,{api:true});if(!prompt)throw new Error('No unlocked outfits or eligible backgrounds are available.');
        const snap=snapshot(last.message,last.index,offered,Boolean(automatic));
        const recent=recentPlannerMessages(getContext().chat||[],last.index,s.apiRecentMessages);
        snap.recent=recent.map(message=>({message,text:message.mes,swipe:message.swipe_id}));
        const effectiveSettings=s.apiTransport==='profile'?{...s,apiProfile:resolveTaskProfile(root().automationRouting,'scene')||s.apiProfile}:s;
        const request=callScenePlanner(getContext(),effectiveSettings,plannerMessages(prompt,last.message,recent),{signal:controller.signal,apiKey});
        request.catch(()=>{});
        // Main-API requests have no extension-owned abort signal; late results
        // are discarded. Profile/custom transports also receive our signal.
        const response=await Promise.race([request,aborted]);
        if(!validSnapshot(snap)||controller.signal.aborted)throw new Error('Chat or reply changed; response discarded.');
        panel.querySelector('[data-scene-api-response]').textContent=response;
        const result=await execute(response,snap);
        diagnosticOutcome='completed';
        return result;
    }finally{trace.finish({outcome:controller.signal.aborted?'cancelled':diagnosticOutcome});clearTimeout(timeout);apiBusy=false;if(apiAbort===controller)apiAbort=null;updateInjection();syncUi();}
}

function syncUi(){
    if(!panel)return;const s=settings();
    for(const input of panel.querySelectorAll('[data-scene-setting]')){
        const key=input.dataset.sceneSetting;
        if(document.activeElement!==input){if(input.type==='checkbox')input.checked=Boolean(s[key]);else input.value=s[key];}
        if(key!=='enabled')input.disabled=!s.enabled||(key==='backgroundLinkedOnly'&&!s.backgrounds)||(isCommandless(s)&&['backgroundLinkedOnly','hideCommands','includeDescriptions','commandPlacement','instructionsAll','instructionsSpeaker'].includes(key));
        if(key==='commandless')input.disabled=!s.enabled||s.mode!=='prompt';
    }
    panel.querySelector('[data-scene-outfits-label]').textContent=isCommandless(s)?' Include current outfit descriptions':' Allow outfit changes';
    panel.querySelector('[data-scene-backgrounds-label]').textContent=isCommandless(s)?' Include current background description':' Allow background changes';
    panel.querySelector('[data-scene-commandless-options]').hidden=s.mode!=='prompt';
    panel.querySelector('[data-scene-setting=scope] option[value=all]').textContent=isCommandless(s)?'All active characters':'All active, unlocked characters';
    const offered=inventory(previewSpeaker||speaker()),background=getSceneContext().backgrounds;
    panel.querySelector('[data-scene-background-status]').textContent=isCommandless(s)?'Descriptions only: current outfit and background details are included when selected. Locks prevent changes, not scene reference.':!s.backgrounds?'Background changes are off.':background.locked||background.automationLocked?'Background changes are locked; no background commands are offered.':`${offered.backgrounds.length} background${offered.backgrounds.length===1?'':'s'} in context${s.backgroundLinkedOnly?' — linked to every active character.':' — shared links and unlinked backgrounds.'}${!offered.backgrounds.length&&s.backgroundLinkedOnly?' No shared links found. Add character bindings in the background library; unlinked backgrounds are not used as a fallback.':''}`;
    panel.querySelector('[data-scene-prompt-options]').hidden=s.mode!=='prompt';
    panel.querySelector('[data-scene-api-options]').hidden=s.mode!=='api';
    panel.querySelector('[data-scene-custom-options]').hidden=s.apiTransport!=='custom';
    panel.querySelector('[data-scene-profile-options]').hidden=s.apiTransport!=='profile';
    for(const button of panel.querySelectorAll('[data-scene-run],[data-scene-apply]'))button.disabled=!s.enabled||isCommandless(s)||apiBusy;
    panel.querySelector('[data-scene-cancel]').disabled=!apiBusy&&!pendingApi;
    panel.querySelector('[data-scene-api-state]').textContent=s.apiAutoAfterReply?`Automatic analysis is on: one call after each solo reply or completed group round, using up to ${s.apiRecentMessages} recent message${s.apiRecentMessages===1?'':'s'}.`:'Automatic analysis is off. Use Analyze & apply last reply to test manually.';
    const select=panel.querySelector('[data-scene-profile]'),profiles=availableProfiles(extension_settings),signature=JSON.stringify(profiles.map(p=>[p.id,p.name]));
    if(select.dataset.signature!==signature&&document.activeElement!==select){select.replaceChildren(new Option('Use Default Automation Profile',''),...profiles.map(p=>new Option(p.name,p.id)));select.dataset.signature=signature;select.value=s.apiProfile;}
    syncRoutingUi(profiles,signature);
    const preview=panel.querySelector('[data-scene-speaker]'),characters=stageCharacters(),members=JSON.stringify(characters.map(c=>[c.avatar,c.name]));
    if(preview.dataset.signature!==members){preview.replaceChildren(new Option('Automatic (current / last speaker)',''),...characters.map(c=>new Option(c.name,c.avatar)));preview.value=characters.some(c=>c.avatar===previewSpeaker)?previewSpeaker:'';previewSpeaker=preview.value;preview.dataset.signature=members;}
    panel.querySelector('[data-scene-status]').textContent=shownStatus();
}
function syncRoutingUi(profiles=availableProfiles(extension_settings),signature=JSON.stringify(profiles.map(p=>[p.id,p.name]))){
    const host=document.getElementById('ig-llm-routing');if(!host)return;
    const r=routingSettings(root().automationRouting,settings().apiProfile);
    root().automationRouting=r;
    for(const control of host.querySelectorAll('[data-ig-routing]')){
        const key=control.dataset.igRouting;
        if(control.type==='checkbox'){control.checked=Boolean(r[key]);continue;}
        if(control.dataset.signature!==signature&&document.activeElement!==control){
            const emptyLabel=key==='defaultProfile'?'None (must pick per task)':'Use Default Profile';
            control.replaceChildren(new Option(emptyLabel,''),...profiles.map(p=>new Option(p.name,p.id)));
            control.dataset.signature=signature;
        }
        if(document.activeElement!==control)control.value=r[key]||'';
    }
    const note=host.querySelector('[data-ig-routing-status]');
    if(note){
        const groupOn=Boolean(root().groupTracking?.enabled),mentalOn=Boolean(root().mentalTracking?.enabled);
        const combined=shouldCombineTrackers(r,groupOn,mentalOn);
        note.textContent=!profiles.length?'No Connection Manager profiles found yet. Create one in SillyTavern’s Connection Profile manager to route sidecar calls.':combined?'Group Tracking and Mental State share a profile and will run in a single combined post-turn request.':'Each enabled task uses its assigned profile (or the Default Automation Profile).';
    }
}
function setupRoutingUi(){
    const host=document.getElementById('ig-llm-routing');if(!host)return;
    for(const control of host.querySelectorAll('[data-ig-routing]')){
        control.addEventListener('change',()=>{
            const key=control.dataset.igRouting,value=control.type==='checkbox'?control.checked:control.value;
            const next=routingSettings({...root().automationRouting,[key]:value});
            root().automationRouting=next;
            if(key==='sceneProfile'){
                root().sceneAutomation=automationSettings({...settings(),apiProfile:value});
            }
            saveSettingsDebounced();syncUi();
            window.dispatchEvent(new Event('ig-routing-change'));
        });
    }
}
async function previewPrompt(){
    syncUi();const serial=++tokenSerial,s=settings(),key=chatKey();
    try{
        const offered=await prepare(previewSpeaker||speaker());if(serial!==tokenSerial||key!==chatKey())return;
        const text=buildScenePrompt(offered,s,{api:s.mode==='api'}),output=panel.querySelector('[data-scene-preview]');output.textContent=text||'No unlocked outfits or eligible backgrounds for this scope.';
        const counter=panel.querySelector('[data-scene-tokens]'),ctx=getContext();let count,approx=false;
        counter.textContent='Counting tokens…';
        if(typeof ctx.getTokenCountAsync==='function'){try{count=await ctx.getTokenCountAsync(text,0);}catch{approx=true;}}
        if(!Number.isFinite(count)){count=Math.ceil(text.length/4);approx=true;}
        if(serial!==tokenSerial||key!==chatKey())return;counter.textContent=`${approx?'Approximately ':''}${count} tokens${approx?' (character estimate)':' (current SillyTavern tokenizer)'}. ${isCommandless(s)?`${offered.descriptionContext?.characters.length||0} current outfits; ${offered.descriptionContext?.background?1:0} current backgrounds (reference only)`: `${offered.characters.length} outfit targets; ${offered.backgrounds.length} backgrounds` }.${s.enabled?'':' Preview only — automation is off.'}`;
    }catch(error){if(serial===tokenSerial)panel.querySelector('[data-scene-preview]').textContent=error.message;}
}
function schedulePreview(){clearTimeout(previewTimer);previewTimer=setTimeout(()=>{syncUi();if(panel.querySelector('[data-scene-preview-section]').open)previewPrompt();},120);}
function loadBackgroundContext(){if(settings().enabled&&settings().backgrounds)ensureBackgrounds().then(()=>{updateInjection();syncUi();schedulePreview();}).catch(error=>status(`Background context: ${error.message}`));}
function setupUi(){
    panel=document.createElement('section');panel.id='ig-scene-automation';panel.className='ig-gallery-section ig-scene-automation';
    panel.innerHTML=`<h4>Scene commands &amp; context</h4><label><input type="checkbox" data-scene-setting="enabled"> Enable scene context / automation</label><small>Only fresh replies execute commands automatically; opening a chat does not replay its history. Manual outfit and background selectors keep working.</small>
    <div class="ig-settings-grid ig-adv"><label>Mode<select data-scene-setting="mode"><option value="prompt">Prompt — commands in the RP reply</option><option value="api">API — separate scene analysis</option></select></label><label>Outfit context<select data-scene-setting="scope"><option value="all">All active, unlocked characters</option><option value="speaker">Speaking character only</option></select></label></div>
    <div data-scene-commandless-options class="ig-adv"><label><input type="checkbox" data-scene-setting="commandless"> Descriptions only — no automation commands (Prompt mode)</label><small>Shares current worn outfits, current background and matching named groups as scene reference. The outfit/background selections below control what is included. Locked characters remain described. No scene commands execute in this mode. Gallery image instructions keep their own switch.</small></div><label><input type="checkbox" data-scene-setting="outfits"><span data-scene-outfits-label> Allow outfit changes</span></label><label><input type="checkbox" data-scene-setting="backgrounds"><span data-scene-backgrounds-label> Allow background changes</span></label>
    <div data-scene-background-options class="ig-adv"><label><input type="checkbox" data-scene-setting="backgroundLinkedOnly"> Linked backgrounds only (default)</label><small>Offer backgrounds with individual links covering every active character, or a named group whose saved members are all present. This also applies in speaking-character-only outfit mode. Uncheck to also include unlinked backgrounds. Stars affect sorting, not eligibility. Manual background choices remain available.</small><small data-scene-background-status role="status"></small><button type="button" class="menu_button" data-scene-background-library>Manage background links &amp; descriptions</button></div>
    <label class="ig-adv"><input type="checkbox" data-scene-setting="hideCommands"> Hide scene commands in displayed messages</label><label class="ig-adv"><input type="checkbox" data-scene-setting="includeDescriptions"> Include outfit / background descriptions</label>
    <div data-scene-prompt-options class="ig-adv"><label>Scene command placement<select data-scene-setting="commandPlacement"><option value="before">Always before</option><option value="after">Always after</option><option value="auto">Automatic — let the LLM decide</option></select></label><label>Injection depth<input class="text_pole" type="number" min="0" max="10000" step="1" data-scene-setting="depth"></label><small>Inserted as a system message through SillyTavern’s extension-prompt hook. Depth 0 is nearest the reply; default 1. The preview below shows the injected text and token count.</small></div>
    <details class="ig-adv"><summary>Prompt instructions &amp; catalog size</summary><label>All-character outfit instructions<textarea class="text_pole" rows="3" maxlength="6000" data-scene-setting="instructionsAll"></textarea></label><label>Speaker-only outfit instructions<textarea class="text_pole" rows="3" maxlength="6000" data-scene-setting="instructionsSpeaker"></textarea></label><label>Outfits per character<input type="number" class="text_pole" min="1" max="100" data-scene-setting="maxOutfits"></label><label>Backgrounds in context<input type="number" class="text_pole" min="1" max="100" data-scene-setting="maxBackgrounds"></label><button type="button" class="menu_button" data-scene-reset-instructions>Restore scene instructions</button></details>
    <details data-scene-preview-section class="ig-adv"><summary>Preview context &amp; token count</summary><label>Preview speaker<select data-scene-speaker aria-label="Scene preview speaker"></select></label><small>Preview only. Actual group generations use the member SillyTavern drafted; API trials use the last reply’s author.</small><button type="button" class="menu_button" data-scene-preview-refresh>Refresh preview</button><small data-scene-tokens></small><pre data-scene-preview></pre></details>
    <div data-scene-api-options class="ig-adv"><h4>Separate API analysis</h4><small class="ig-api-cache-note">API mode can disrupt prompt caching and substantially increase request costs, depending on the provider and request setup.</small><small>Sends the selected number of recent messages and the scene catalog, then applies valid returned commands. The final assistant reply determines the resulting scene. Your active connection profile stays unchanged.</small><label><input type="checkbox" data-scene-setting="apiAutoAfterReply"> Automatically analyze new replies</label><small data-scene-api-state></small><small>Waits for roleplay generation to finish; runs once per group round. Opening chats, selecting existing swipes, quiet generations and prompt previews do not trigger a call. Uses the destination configured below.</small>
    <label>Destination<select data-scene-setting="apiTransport"><option value="main">Current main API</option><option value="profile">Connection profile</option><option value="custom">Custom OpenAI-compatible URL</option></select></label>
    <label data-scene-profile-options>Connection profile<select data-scene-setting="apiProfile" data-scene-profile></select></label>
    <div data-scene-custom-options><label>Full chat-completions URL<input type="url" class="text_pole" data-scene-setting="apiUrl" placeholder="http://localhost:8080/v1/chat/completions"></label><label>Model name<input class="text_pole" type="text" data-scene-setting="apiModel"></label><label>API key (this page session only)<input class="text_pole" type="password" data-scene-api-key autocomplete="off"></label><small>The browser must be allowed to reach this URL. Custom servers may need CORS enabled. Cancel discards every response; a main-API request may continue on the server.</small></div>
    <label>Recent messages sent to API (default 1)<input type="range" min="1" max="5" step="1" data-scene-setting="apiRecentMessages"><input aria-label="Recent API messages value" class="text_pole" type="number" min="1" max="1000" data-scene-setting="apiRecentMessages"></label><small>The slider covers 1–5; type up to 1000. Includes user and assistant messages in order, omitting system messages. Larger windows use more input tokens.</small><label>Maximum output tokens<input class="text_pole" type="number" min="32" max="2048" data-scene-setting="apiMaxTokens"></label><div class="ig-tool-actions"><button type="button" class="menu_button" data-scene-run>Analyze &amp; apply last reply</button><button type="button" class="menu_button" data-scene-cancel>Cancel API analysis</button></div><details><summary>Last API response</summary><pre data-scene-api-response></pre></details></div>
    <details class="ig-adv"><summary>Command reference &amp; manual test</summary><p>Put exact commands on separate lines before, between paragraphs, or after the RP text:</p><code>::outfit &quot;character-avatar.png&quot; &quot;Character/outfit2&quot;::<br>::background &quot;estate.jpg&quot;::</code><small>Use actual IDs / folders from the preview. Only listed visible outfits and eligible backgrounds are accepted. Outfit locks and background locks apply to model commands; manual selectors remain available. Existing swipe selections are not replayed automatically.</small><button type="button" class="menu_button" data-scene-apply>Apply commands from last reply</button></details><small role="status" data-scene-status></small>`;
    const parent=document.getElementById('ig-pane-context');parent.prepend(panel);
    for(const input of panel.querySelectorAll('[data-scene-setting]'))input.addEventListener(input.type==='range'?'input':'change',()=>{
        const key=input.dataset.sceneSetting,value=input.type==='checkbox'?input.checked:['number','range'].includes(input.type)?Number(input.value):input.value;
        root().sceneAutomation=automationSettings({...settings(),[key]:value});
        if(key==='apiProfile')root().automationRouting=routingSettings({...root().automationRouting,sceneProfile:value});
        saveSettingsDebounced();cancel();syncUi();updateInjection();renderCommands();schedulePreview();
        window.dispatchEvent(new Event('ig-automation-state-change'));
        if(['enabled','backgrounds'].includes(key))loadBackgroundContext();
        if(['enabled','commandless','mode'].includes(key))status(!settings().enabled?OFF_STATUS:isCommandless(settings())?'Descriptions-only scene context enabled. No scene commands will execute.':'');
    });
    panel.querySelector('[data-scene-background-library]').addEventListener('click',()=>document.getElementById('ig-open-backgrounds')?.click());
    panel.querySelector('[data-scene-speaker]').addEventListener('change',event=>{previewSpeaker=event.target.value;previewPrompt();});
    panel.querySelector('[data-scene-preview-refresh]').addEventListener('click',previewPrompt);
    panel.querySelector('[data-scene-preview-section]').addEventListener('toggle',event=>{if(event.target.open)previewPrompt();});
    panel.querySelector('[data-scene-reset-instructions]').addEventListener('click',()=>{root().sceneAutomation={...settings(),instructionsAll:DEFAULT_ALL_INSTRUCTIONS,instructionsSpeaker:DEFAULT_SPEAKER_INSTRUCTIONS};saveSettingsDebounced();cancel();syncUi();updateInjection();schedulePreview();});
    panel.querySelector('[data-scene-api-key]').addEventListener('input',event=>{apiKey=event.target.value;});
    panel.querySelector('[data-scene-run]').addEventListener('click',()=>analyzeLastReply().catch(error=>status(error.message)));
    panel.querySelector('[data-scene-apply]').addEventListener('click',()=>applyLastReply().catch(error=>status(error.message)));
    panel.querySelector('[data-scene-cancel]').addEventListener('click',()=>{cancel();status('Automation request cancelled.');});syncUi();
}
export function setupSceneAutomation(){
    root().sceneAutomation=automationSettings(root().sceneAutomation);
    root().automationRouting=routingSettings(root().automationRouting,root().sceneAutomation.apiProfile);
    setupRoutingUi();setupUi();
    if(event_types.GENERATION_AFTER_COMMANDS)eventSource.on(event_types.GENERATION_AFTER_COMMANDS,begin);
    if(event_types.GENERATION_STARTED)eventSource.on(event_types.GENERATION_STARTED,(type,options,dryRun)=>{if(['quiet','impersonate'].includes(type)){updateInjection('',true);return;}if(!dryRun)cancel();updateInjection(speaker(options),['quiet','impersonate'].includes(type)||apiBusy);});
    if(event_types.GROUP_WRAPPER_STARTED)eventSource.on(event_types.GROUP_WRAPPER_STARTED,()=>{groupRunning=true;});
    if(event_types.GROUP_MEMBER_DRAFTED)eventSource.on(event_types.GROUP_MEMBER_DRAFTED,id=>{drafted=getContext().characters?.[id]?.avatar||'';updateInjection();schedulePreview();});
    if(event_types.GROUP_WRAPPER_FINISHED)eventSource.on(event_types.GROUP_WRAPPER_FINISHED,()=>{groupRunning=false;drafted='';updateInjection();scheduleAutomaticApi();});
    if(event_types.CHARACTER_MESSAGE_RENDERED)eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED,completed);
    if(event_types.STREAM_TOKEN_RECEIVED)eventSource.on(event_types.STREAM_TOKEN_RECEIVED,scheduleStreaming);
    if(event_types.GENERATION_ENDED)eventSource.on(event_types.GENERATION_ENDED,()=>{const pending=ticket;setTimeout(()=>{if(ticket===pending&&pending?.mode==='prompt')completed((getContext().chat?.length||0)-1);scheduleAutomaticApi();},0);});
    if(event_types.GENERATION_STOPPED)eventSource.on(event_types.GENERATION_STOPPED,()=>{cancel();status('Generation stopped; pending scene changes cancelled.');});
    for(const name of ['CHAT_CHANGED','GROUP_CHAT_CHANGED','GROUP_UPDATED'])if(event_types[name])eventSource.on(event_types[name],()=>{cancel();groupRunning=false;drafted='';updateInjection();renderCommands();schedulePreview();});
    for(const name of ['MESSAGE_SWIPED','MESSAGE_EDITED','MESSAGE_DELETED'])if(event_types[name])eventSource.on(event_types[name],()=>{cancel();renderCommands();updateInjection();schedulePreview();});
    if(event_types.SETTINGS_UPDATED)eventSource.on(event_types.SETTINGS_UPDATED,()=>{updateInjection();schedulePreview();renderCommands();});
    if(event_types.CHAT_COMPLETION_PROMPT_READY)eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY,data=>{
        if(!settings().enabled||isCommandless(settings())||apiBusy)return;
        const key=Array.isArray(data?.chat)?'chat':Array.isArray(data?.messages)?'messages':null;if(!key)return;
        diagnostic('context.history_cleanup',{mode:'prompt',messageCount:data[key].length});
        data[key]=data[key].map(message=>{
            if(message.role==='system'||message.role==='developer')return message;
            return {...message,content:typeof message.content==='string'?stripSceneCommands(message.content):Array.isArray(message.content)?message.content.map(part=>part?.type==='text'?{...part,text:stripSceneCommands(part.text)}:part):message.content};
        });
    });
    if(event_types.GENERATE_AFTER_COMBINE_PROMPTS)eventSource.on(event_types.GENERATE_AFTER_COMBINE_PROMPTS,data=>{if(settings().enabled&&!isCommandless(settings())&&!apiBusy&&typeof data?.prompt==='string'){const size=data.prompt.length;data.prompt=stripSceneHistoryPrompt(data.prompt);diagnostic('context.history_cleanup',{mode:'prompt',changed:size!==data.prompt.length});}});
    onCatalogChange(()=>{updateInjection();schedulePreview();});
    for(const event of ['ig-background-catalog-change','ig-binding-groups-change'])window.addEventListener(event,()=>{cancel();updateInjection();schedulePreview();});
    window.addEventListener('ig-layout-change',()=>{updateInjection();schedulePreview();renderCommands();});
    commandObserver=new MutationObserver(changedCommandRows);
    updateInjection();renderCommands();loadBackgroundContext();
    return Object.freeze({preview:()=>buildScenePrompt(inventory(previewSpeaker||speaker()),settings()),getStatus:()=>({enabled:settings().enabled,mode:settings().mode,scope:settings().scope,automatic:settings().apiAutoAfterReply,pending:Boolean(pendingApi),busy:apiBusy,status:statusText}),applyLastReply,analyzeLastReply:()=>analyzeLastReply()});
}
