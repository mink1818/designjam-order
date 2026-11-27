(function(){
'use strict';
const $=id=>document.getElementById(id);
const ADMIN_SESSION_KEY='designjam_admin_session';
let customers=[],items=[],proxyPartyHistory=[],proxySavedParties=[],proxySavedDestinations=[],currentAdminId=null,activeCustomerPrices=new Map(),selectedPriceLoadToken=0,directPriceTimer=null;
let draftSaveTimer=null,draftSubmissionComplete=false;
let pendingProxyPasteAnalysis=null;
let selectedProxyPhotoFiles=[];
// V6.6.61: 저장 납품처 선택값을 거래처 UUID와 함께 주문 접수까지 별도로 고정한다.
let selectedProxyDeliverySnapshot=null;
let selectedProxyDeliveryCustomerId='';
const PROXY_ITEM_CHOICE_KEY='designjam_proxy_item_choices_v1';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const normalizeItem=v=>String(v||'').trim().normalize('NFKC').toUpperCase();
const priceKey=v=>normalizeItem(v).replace(/^([SBI])[-_\s]+(?=[A-Z0-9])/,'');
const normalizeCustomerPriceName=value=>String(value||'').trim().normalize('NFKC').toLowerCase().replace(/[\s_.·,()\[\]{}\-/]+/g,'');
function showError(message=''){const box=$('proxyError');if(!box)return;box.textContent=message;box.classList.toggle('show',Boolean(message));}
async function guard(){
 const {data:{user}}=await supabaseClient.auth.getUser();
 const stored=sessionStorage.getItem(ADMIN_SESSION_KEY)||localStorage.getItem(ADMIN_SESSION_KEY);
 if(!user||(stored&&stored!==user.id)){location.replace('admin.html');return false}
 const {data:p}=await supabaseClient.from('customers').select('is_admin,blocked').eq('id',user.id).maybeSingle();
 if(!(p?.is_admin===true&&p?.blocked!==true)){location.replace('admin.html');return false}
 currentAdminId=user.id;document.body.classList.add('auth-ready');document.body.classList.remove('auth-pending');return true;
}
async function fetchAll(table,select,order='created_at'){
 const out=[];for(let from=0;;from+=1000){let query=supabaseClient.from(table).select(select).range(from,from+999);if(order)query=query.order(order,{ascending:true});const {data,error}=await query;if(error)throw error;out.push(...(data||[]));if(!data||data.length<1000)break}return out;
}
async function fetchAdminCustomerPrices(){const rpc=await supabaseClient.rpc('get_admin_customer_item_prices');if(!rpc.error)return rpc.data||[];return fetchAll('customer_item_prices','customer_id,item_number,price','item_number').catch(()=>[])}
async function fetchProxyPartyHistory(){
 const out=[];for(let from=0;;from+=1000){const {data,error}=await supabaseClient.from('orders').select('customer_id,customer_name,delivery_name,delivery_phone,delivery_address,created_at,order_number').like('order_number','ADMIN-%').order('created_at',{ascending:false}).range(from,from+999);if(error)throw error;out.push(...(data||[]));if(!data||data.length<1000)break}return out;
}
async function fetchSavedProxyParties(){
 const parties=await fetchAll('admin_proxy_parties','id,customer_name,normalized_name,linked_customer_id,is_hidden,last_used_at','customer_name');
 const destinations=await fetchAll('admin_proxy_party_destinations','id,party_id,delivery_name,delivery_phone,delivery_address,last_used_at','last_used_at');
 return{parties,destinations};
}
async function fetchSelectedCustomerPrices(customerId){
 if(!customerId)return[];
 const rows=[];let rpcError=null;
 for(let from=0;;from+=1000){const result=await supabaseClient.rpc('get_customer_item_prices_for_admin',{p_customer_id:customerId}).range(from,from+999);if(result.error){rpcError=result.error;break}rows.push(...(result.data||[]));if(!result.data||result.data.length<1000)return rows;}
 rows.length=0;
 for(let from=0;;from+=1000){const result=await supabaseClient.from('customer_item_prices').select('item_number,price').eq('customer_id',customerId).order('item_number',{ascending:true}).range(from,from+999);if(result.error)throw new Error(result.error.message||rpcError?.message||'전용단가 조회 실패');rows.push(...(result.data||[]));if(!result.data||result.data.length<1000)return rows;}
}
async function fetchCustomerPricesByName(customerName){
 if(!String(customerName||'').trim())return[];
 const rows=[];let rpcError=null;
 for(let from=0;;from+=1000){const result=await supabaseClient.rpc('get_customer_item_prices_by_name_for_admin',{p_customer_name:String(customerName).trim()}).range(from,from+999);if(result.error){rpcError=result.error;break}rows.push(...(result.data||[]));if(!result.data||result.data.length<1000)return rows;}
 rows.length=0;
 for(let from=0;;from+=1000){const result=await supabaseClient.from('customer_name_item_prices').select('item_number,price').eq('normalized_name',normalizeCustomerPriceName(customerName)).order('item_number',{ascending:true}).range(from,from+999);if(result.error)throw new Error(result.error.message||rpcError?.message||'직접입력 거래처 전용단가 조회 실패');rows.push(...(result.data||[]));if(!result.data||result.data.length<1000)return rows;}
}
function asItemNumbers(value){if(Array.isArray(value))return value.map(String);if(typeof value==='string'){try{const parsed=JSON.parse(value);if(Array.isArray(parsed))return parsed.map(String)}catch{}return value.split(/[\s,\/]+/).filter(Boolean)}return[]}
function rawPrice(item){return Number(item?.price??item?.sale_price??item?.unit_price??item?.product_price??0)||0}
function findItem(value){
 const key=priceKey(value),exact=items.find(x=>priceKey(x.item_number)===key);if(exact)return exact;
 // 숫자로 끝나는 기본 품번은 A/M 꼬리표 후보가 하나뿐일 때만 자동 연결합니다.
 if(!/\d$/.test(key))return null;
 const candidates=items.filter(x=>{const itemKey=priceKey(x.item_number);return /^[\s\S]*\d[AM]$/.test(itemKey)&&itemKey.slice(0,-1)===key});
 return candidates.length===1?candidates[0]:null;
}
function proxyItemKind(itemNumber){const key=priceKey(itemNumber);if(/A$/.test(key))return'아동양말';if(/M$/.test(key))return'무지양말';return'라코스테양말'}
function proxyChoiceStorageKey(){return`${PROXY_ITEM_CHOICE_KEY}:${currentAdminId||'guest'}`}
function loadProxyItemChoices(){try{return JSON.parse(localStorage.getItem(proxyChoiceStorageKey())||'{}')}catch{return{}}}
function proxyChoiceBase(value){return priceKey(value).replace(/[AM]$/,'')}
function rememberProxyItemChoice(baseNumber,actualNumber){const choices=loadProxyItemChoices();choices[proxyChoiceBase(baseNumber)]=priceKey(actualNumber);localStorage.setItem(proxyChoiceStorageKey(),JSON.stringify(choices))}
function forgetProxyItemChoice(baseNumber){const choices=loadProxyItemChoices();delete choices[proxyChoiceBase(baseNumber)];localStorage.setItem(proxyChoiceStorageKey(),JSON.stringify(choices))}
function resolveProxyItem(value){
 const key=priceKey(value);
 // 관리자가 A/M까지 입력한 경우에만 해당 품번을 즉시 확정합니다.
 // 숫자 기본 품번만 입력한 경우에는 일반·아동(A)·무지(M)를 모두 모아 선택창을 띄웁니다.
 if(/[AM]$/.test(key)){
  const exact=items.find(x=>priceKey(x.item_number)===key);
  return{item:exact||null,candidates:exact?[exact]:[]};
 }
 if(!/\d$/.test(key))return{item:null,candidates:[]};
 const candidates=items.filter(x=>priceKey(x.item_number).replace(/[AM]$/,'')===key);
 if(candidates.length<=1)return{item:candidates[0]||null,candidates,remembered:null};
 const rememberedKey=loadProxyItemChoices()[key];
 const remembered=rememberedKey?candidates.find(item=>priceKey(item.item_number)===rememberedKey)||null:null;
 return{item:null,candidates,remembered};
}
function chooseProxyItem(requested,candidates,remembered=null){
 return new Promise(resolve=>{
  const modal=document.createElement('div');modal.className='proxy-choice-modal';
  modal.innerHTML=`<div class="proxy-choice-card"><h3>${esc(requested)} 품번 종류 선택</h3><p>주문하려는 양말 종류를 선택하세요.</p><div class="proxy-choice-buttons">${candidates.map((item,index)=>`<button type="button" class="${remembered&&priceKey(remembered.item_number)===priceKey(item.item_number)?'remembered':''}" data-index="${index}"><strong>${esc(proxyItemKind(item.item_number))}</strong><small>${esc(item.item_number)}</small>${remembered&&priceKey(remembered.item_number)===priceKey(item.item_number)?'<em>기억된 선택</em>':''}</button>`).join('')}</div><label class="proxy-choice-remember"><input type="checkbox"${remembered?' checked':''}> 다음 주문에도 이 선택 기억</label><button type="button" class="proxy-choice-cancel">취소</button></div>`;
  const finish=value=>{modal.remove();resolve(value)};
  modal.querySelectorAll('[data-index]').forEach(button=>button.onclick=()=>{const selected=candidates[Number(button.dataset.index)]||null;if(selected&&modal.querySelector('.proxy-choice-remember input')?.checked)rememberProxyItemChoice(requested,selected.item_number);else forgetProxyItemChoice(requested);finish(selected)});
  modal.querySelector('.proxy-choice-cancel').onclick=()=>finish(null);modal.onclick=e=>{if(e.target===modal)finish(null)};document.body.appendChild(modal);
 });
}
function normalizeCustomer(value){return String(value||'').trim().normalize('NFKC').replace(/\s+/g,'').toLowerCase()}
const KOREAN_INITIALS='ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
function koreanInitialText(value){return[...String(value||'').normalize('NFKC')].map(char=>{const code=char.charCodeAt(0)-0xAC00;return code>=0&&code<=11171?KOREAN_INITIALS[Math.floor(code/588)]:char}).join('')}
function lookupMatches(label,query){const needle=normalizeCustomer(query);if(!needle)return true;const source=String(label||'');return normalizeCustomer(source).includes(needle)||normalizeCustomer(koreanInitialText(source)).includes(needle)}
function lookupRank(label,query){const needle=normalizeCustomer(query);if(!needle)return 0;const source=normalizeCustomer(label),initials=normalizeCustomer(koreanInitialText(label));if(source===needle)return 0;if(source.startsWith(needle))return 1;if(initials===needle)return 2;if(initials.startsWith(needle))return 3;if(source.includes(needle))return 4;if(initials.includes(needle))return 5;return 99}
function customerSearchCompare(nameA,nameB,query){const rank=lookupRank(nameA,query)-lookupRank(nameB,query);return rank||String(nameA||'').localeCompare(String(nameB||''),'ko',{numeric:true})}
function normalizeDeliveryLookup(value){return String(value||'').normalize('NFKC').toLowerCase().replace(/[\s\-().,·]/g,'')}
function findMatchingProxyDestination(destinations,fields={}){const name=normalizeDeliveryLookup(fields.deliveryName),phone=normalizeDeliveryLookup(fields.deliveryPhone),address=normalizeDeliveryLookup(fields.deliveryAddress);if(!name&&!phone&&!address)return null;const score=row=>{const rn=normalizeDeliveryLookup(row.delivery_name),rp=normalizeDeliveryLookup(row.delivery_phone),ra=normalizeDeliveryLookup(row.delivery_address);if(name&&address&&rn===name&&ra===address)return 100;if(address&&phone&&ra===address&&rp===phone)return 90;if(name&&phone&&rn===name&&rp===phone)return 80;if(address&&ra===address)return 70;if(name&&rn===name)return 60;if(phone&&rp===phone)return 50;return 0};const best=(destinations||[]).map(row=>({row,score:score(row)})).sort((a,b)=>b.score-a.score)[0];return best?.score?best.row:null}
let proxyDestinations=[],proxyDeliveryManuallyEdited=false;
function customerMetaText(customer){const parts=[];if(customer?.customer_code)parts.push(`[${customer.customer_code}]`);if(customer?.owner_name)parts.push(customer.owner_name);if(customer?.phone)parts.push(customer.phone);return parts.join(' · ')}
function directCustomerRows(){
 const rows=[];
 const hiddenNames=new Set(proxySavedParties.filter(party=>party.is_hidden).map(party=>normalizeCustomer(party.customer_name)));
 customers.forEach(customer=>{const name=String(customer.business_name||customer.owner_name||customer.email||'').trim();if(name)rows.push({name,customerId:String(customer.id),owner:customer.owner_name||'',phone:customer.phone||'',code:customer.customer_code||'',kind:'가입 거래처'})});
 const registeredNames=new Set(customers.map(c=>normalizeCustomer(c.business_name||c.owner_name||c.email)));
 proxySavedParties.forEach(party=>{const name=String(party.customer_name||'').trim(),key=normalizeCustomer(name);if(name&&!party.is_hidden&&!registeredNames.has(key))rows.push({name,customerId:String(party.linked_customer_id||''),partyId:String(party.id),owner:'',phone:'',code:'',kind:party.linked_customer_id?'가입 거래처':'미가입·저장 거래처'})});
 proxyPartyHistory.forEach(row=>{const name=String(row.customer_name||'').trim(),key=normalizeCustomer(name);if(name&&!hiddenNames.has(key)&&!registeredNames.has(key)&&!rows.some(x=>!x.customerId&&normalizeCustomer(x.name)===key))rows.push({name,customerId:'',owner:'',phone:'',code:'',kind:'미가입·이전 주문'})});
 return rows;
}
function renderDirectCustomerSuggestions(query=''){
 const box=$('proxyDirectCustomerSuggestions');if(!box)return;const value=String(query||'').trim();
 if(!value){box.hidden=true;box.innerHTML='';return}
 const rows=directCustomerRows().filter(row=>lookupMatches(row.name,query)).sort((a,b)=>customerSearchCompare(a.name,b.name,query)).slice(0,40);
 box.hidden=false;box.innerHTML=rows.length?rows.map((row,index)=>`<button type="button" data-direct-index="${index}"><b>${esc(row.name)}</b><small>${esc(row.kind)}${row.code?` · [${esc(row.code)}]`:''}${row.owner?` · ${esc(row.owner)}`:''}${row.phone?` · ${esc(row.phone)}`:''}</small></button>`).join(''):'<p>일치하는 거래처가 없습니다. 새 거래처명으로 입력할 수 있습니다.</p>';
 box.querySelectorAll('[data-direct-index]').forEach(button=>button.onclick=()=>selectDirectCustomer(rows[Number(button.dataset.directIndex)]));
}
function selectDirectCustomer(row){
 if(!row)return;$('proxyDirectName').value=row.name;$('proxyDirectOwner').value=row.owner||'';$('proxyDirectPhone').value=row.phone||'';$('proxyDirectAddress').value='';$('proxyDirectCustomerSuggestions').hidden=true;proxyDeliveryManuallyEdited=false;loadProxyDestinations();reloadSelectedCustomerPrices();calc();scheduleProxyDraftSave();
}
function renderProxyCustomerOptions(query=''){const select=$('proxyCustomer');if(!select)return;const selected=select.value;const rows=customers.filter(customer=>lookupMatches([customer.business_name,customer.owner_name,customer.email,customer.phone,customer.customer_code].filter(Boolean).join(' '),query)).sort((a,b)=>customerSearchCompare(a.business_name||a.owner_name||'',b.business_name||b.owner_name||'',query));select.innerHTML='<option value="">거래처 선택</option>'+rows.map(c=>`<option value="${c.id}">${esc(c.business_name||c.owner_name||'거래처')} · ${esc(customerMetaText(c)||c.email||String(c.id).slice(0,8))}</option>`).join('');if(rows.some(row=>String(row.id)===selected))select.value=selected}
function selectNewProxyPartyName(name){
 const value=String(name||'').trim();if(!value)return;
 document.querySelector('input[name="proxyCustomerMode"][value="direct"]').checked=true;
 $('proxyCustomer').value='';$('proxyDirectName').value=value;$('proxyDirectOwner').value='';$('proxyDirectPhone').value='';$('proxyDirectAddress').value='';
 $('proxyCustomerSearch').value=value;$('proxySelectedCustomerLabel').textContent=`새 미가입 거래처: ${value}`;
 $('proxyCustomerSuggestions').hidden=true;proxyDeliveryManuallyEdited=false;
 proxyDestinations=[];renderProxyDestinationOptions(null);$('proxyDeliveryName').value='';$('proxyDeliveryPhone').value='';$('proxyDeliveryAddress').value='';
 loadProxyDestinations();reloadSelectedCustomerPrices();calc();scheduleProxyDraftSave();
}
function renderProxyCustomerSuggestions(query=''){
 const box=$('proxyCustomerSuggestions');if(!box)return;
 const value=String(query||'').trim();if(!value){box.hidden=true;box.innerHTML='';return}
 const rows=directCustomerRows().filter(row=>lookupMatches([row.name,row.owner,row.phone,row.code].filter(Boolean).join(' '),value)).sort((a,b)=>customerSearchCompare(a.name,b.name,value)).slice(0,40);
 const hasExactName=directCustomerRows().some(row=>normalizeCustomer(row.name)===normalizeCustomer(value));
 box.hidden=false;
 box.innerHTML=(hasExactName?'':`<button type="button" class="proxy-party-new" data-new-party-name="1"><b>${esc(value)}</b><small>이 이름으로 직접 입력</small></button>`)+rows.map((row,index)=>`<div class="proxy-party-suggestion-row"><button type="button" class="proxy-party-select" data-party-index="${index}"><b>${esc(row.name)}</b><small>${esc(row.kind)}${row.code?` · [${esc(row.code)}]`:''}${row.owner?` · ${esc(row.owner)}`:''}${row.phone?` · ${esc(row.phone)}`:''}</small></button>${row.partyId&&!row.customerId?`<button type="button" class="proxy-party-delete" data-delete-party-id="${esc(row.partyId)}" data-delete-party-name="${esc(row.name)}">삭제</button>`:''}</div>`).join('');
 box.querySelector('[data-new-party-name]')?.addEventListener('click',()=>selectNewProxyPartyName(value));
 box.querySelectorAll('[data-party-index]').forEach(button=>button.onclick=()=>selectUnifiedProxyParty(rows[Number(button.dataset.partyIndex)]));
 box.querySelectorAll('[data-delete-party-id]').forEach(button=>button.onclick=event=>{event.stopPropagation();deleteSavedProxyParty(button.dataset.deletePartyId,button.dataset.deletePartyName)});
}
function selectProxyCustomer(id){const customer=customers.find(c=>String(c.id)===String(id));if(!customer)return;selectUnifiedProxyParty({name:customer.business_name||customer.owner_name||customer.email,customerId:String(customer.id),owner:customer.owner_name||'',phone:customer.phone||'',kind:'가입 거래처'})}
function selectUnifiedProxyParty(row){if(!row)return;const customer=customers.find(c=>String(c.id)===String(row.customerId||''));const mode=customer?'select':'direct';document.querySelector(`input[name="proxyCustomerMode"][value="${mode}"]`).checked=true;$('proxyCustomer').value=customer?String(customer.id):'';$('proxyDirectName').value=row.name||'';$('proxyDirectOwner').value=customer?.owner_name||row.owner||'';$('proxyDirectPhone').value=customer?.phone||row.phone||'';$('proxyDirectAddress').value=customer?.address||'';$('proxyCustomerSearch').value=row.name||'';$('proxySelectedCustomerLabel').textContent=`선택됨: ${row.name}${customer?' · 가입 거래처':' · 미가입 거래처'}`;$('proxyCustomerSuggestions').hidden=true;proxyDeliveryManuallyEdited=false;loadProxyDestinations();reloadSelectedCustomerPrices();calc();scheduleProxyDraftSave()}
function renderProxyDestinationOptions(customer,query=''){const select=$('proxyDeliverySelect');if(!select)return;const selected=select.value;const rows=proxyDestinations.filter(row=>lookupMatches([row.delivery_name,row.delivery_phone,row.delivery_address].filter(Boolean).join(' '),query)).sort((a,b)=>String(a.delivery_name||'').localeCompare(String(b.delivery_name||''),'ko',{numeric:true}));const customerName=customer?.business_name||customer?.owner_name||'거래처';select.innerHTML=(customer?`<option value="registered">${esc(customerName)} 기본 납품처</option>`:'')+rows.map(row=>`<option value="${esc(row.id)}">${esc(row.delivery_name)}${row.is_default?' · 기본':''}</option>`).join('')+'<option value="new">+ 새 납품처 입력</option>';if(selected==='registered'||selected==='new'||rows.some(row=>String(row.id)===selected))select.value=selected;else select.value=customer?'registered':(rows[0]?String(rows[0].id):'new')}
function renderProxyDeliverySuggestions(query=''){
 const box=$('proxyDeliverySuggestions');if(!box)return;const value=String(query||'').trim();if(!value){box.hidden=true;box.innerHTML='';return}
 const rows=proxyDestinations.filter(row=>lookupMatches([row.delivery_name,row.delivery_phone,row.delivery_address].filter(Boolean).join(' '),value)).sort((a,b)=>String(a.delivery_name||'').localeCompare(String(b.delivery_name||''),'ko',{numeric:true})).slice(0,40);
 box.hidden=false;box.innerHTML=rows.length?rows.map((row,index)=>`<button type="button" data-delivery-index="${index}"><b>${esc(row.delivery_name)}</b><small>${esc(row.delivery_phone||row.delivery_address||'저장 납품처')}</small></button>`).join(''):'<p>해당 거래처에 저장된 납품처가 없습니다.</p>';
 box.querySelectorAll('[data-delivery-index]').forEach(button=>button.onclick=()=>selectProxyDelivery(rows[Number(button.dataset.deliveryIndex)]));
}
function selectProxyDelivery(row){if(!row)return;proxyDeliveryManuallyEdited=false;selectedProxyDeliverySnapshot={id:String(row.id),delivery_name:row.delivery_name||'',delivery_phone:row.delivery_phone||'',delivery_address:row.delivery_address||''};selectedProxyDeliveryCustomerId=selectedCustomerId();$('proxyDeliveryName').value=row.delivery_name||'';$('proxyDeliveryPhone').value=row.delivery_phone||'';$('proxyDeliveryAddress').value=row.delivery_address||'';$('proxyDeliverySelect').value=String(row.id);$('proxyDeliverySuggestions').hidden=true;updateProxyDestinationActions();scheduleProxyDraftSave()}
function updateProxyDestinationActions(){const row=proxyDestinations.find(item=>String(item.id)===String($('proxyDeliverySelect')?.value));const editable=Boolean(row)&&row.source!=='history';if($('editProxyDestination'))$('editProxyDestination').disabled=!editable;if($('deleteProxyDestination'))$('deleteProxyDestination').disabled=!editable}
function isMobileDirectInput(){return window.matchMedia?.('(max-width: 700px), (pointer: coarse)')?.matches===true}
function configureDirectCustomerInput(){const input=$('proxyDirectName');if(input)input.removeAttribute('list')}
function matchedDirectCustomer(){const key=normalizeCustomer($('proxyDirectName')?.value);if(!key)return null;return customers.find(customer=>[customer.business_name,customer.owner_name,customer.email].some(value=>normalizeCustomer(value)===key))||null}
function selectedCustomerId(){const mode=document.querySelector('input[name="proxyCustomerMode"]:checked')?.value||'select';if(mode==='direct')return String(matchedDirectCustomer()?.id||'');return String($('proxyCustomer')?.value||'')}
function proxyDraftKey(){return currentAdminId?`designjam_proxy_order_draft_${currentAdminId}`:''}
function proxyDraftRows(){return[...document.querySelectorAll('.proxy-line')].map(row=>({item_number:row.querySelector('.proxy-item')?.value||'',qty:Number(row.querySelector('.proxy-qty')?.value||1),price:Number(row.querySelector('.proxy-price')?.value||0),price_manual:row.dataset.priceManual==='1'})).filter(row=>row.item_number.trim())}
function saveProxyDraft(){const key=proxyDraftKey();if(!key||draftSubmissionComplete)return;const draft={memo:$('proxyMemo')?.value||'',admin_tag:$('proxyAdminTag')?.value||'',rows:proxyDraftRows(),saved_at:new Date().toISOString()};localStorage.setItem(key,JSON.stringify(draft))}
function scheduleProxyDraftSave(){clearTimeout(draftSaveTimer);draftSaveTimer=setTimeout(saveProxyDraft,180)}
function clearProxyDraft(){const key=proxyDraftKey();if(key)localStorage.removeItem(key)}
function clearProxyPartyFields(){['proxyCustomer','proxyDirectName','proxyDirectOwner','proxyDirectPhone','proxyDirectAddress','proxyDeliveryName','proxyDeliveryPhone','proxyDeliveryAddress','proxyCustomerSearch','proxyDeliverySearch'].forEach(id=>{if($(id))$(id).value=''});if($('proxyDeliverySelect'))$('proxyDeliverySelect').innerHTML='<option value="">거래처 선택 후 불러오기</option>';proxyDestinations=[];proxyDeliveryManuallyEdited=false;selectedProxyDeliverySnapshot=null;selectedProxyDeliveryCustomerId='';activeCustomerPrices.clear();selectedPriceLoadToken++;updateRegisteredPriceStatus('');if($('proxyDirectPriceMatch'))$('proxyDirectPriceMatch').hidden=true}
function resetProxyParties(){if($('proxySelectedCustomerLabel'))$('proxySelectedCustomerLabel').textContent='거래처명을 검색하거나 새로 입력하세요';const selectMode=document.querySelector('input[name="proxyCustomerMode"][value="select"]');if(selectMode)selectMode.checked=true;clearProxyPartyFields();updateProxyDestinationActions()}
function renderSelectedProxyPhotos(){const list=$('proxySelectedPhotoList'),clear=$('clearProxyPhotos'),preview=$('proxyOrderPhotoPreview'),status=$('proxyPhotoStatus');if(list)list.innerHTML=selectedProxyPhotoFiles.map((file,index)=>`<div class="proxy-selected-photo-row"><span>${esc(file.name)} · ${(file.size/1024).toFixed(0)}KB</span><button type="button" data-remove-proxy-photo="${index}">삭제</button></div>`).join('');list?.querySelectorAll('[data-remove-proxy-photo]').forEach(button=>button.onclick=()=>{selectedProxyPhotoFiles.splice(Number(button.dataset.removeProxyPhoto),1);renderSelectedProxyPhotos()});if(clear)clear.hidden=!selectedProxyPhotoFiles.length;if(preview?.dataset.url)URL.revokeObjectURL(preview.dataset.url);if(preview){preview.dataset.url='';preview.removeAttribute('src');preview.classList.remove('show');if(selectedProxyPhotoFiles[0]){const url=URL.createObjectURL(selectedProxyPhotoFiles[0]);preview.dataset.url=url;preview.src=url;preview.classList.add('show')}}if(status)status.textContent=selectedProxyPhotoFiles.length?`사진 ${selectedProxyPhotoFiles.length}장이 선택되었습니다. 분석 전 필요 없는 사진은 삭제할 수 있습니다.`:'카톡에서 사진을 저장한 뒤 여기서 선택하세요.'}
function resetProxyPasteWorkspace(){pendingProxyPasteAnalysis=null;if($('proxyPasteInput'))$('proxyPasteInput').value='';if($('proxyPasteAnalysis')){$('proxyPasteAnalysis').hidden=true;$('proxyPasteAnalysis').innerHTML=''}if($('confirmProxyPaste'))$('confirmProxyPaste').hidden=true;if($('proxyPasteResult'))$('proxyPasteResult').textContent='';const photo=$('proxyOrderPhoto'),status=$('proxyPhotoStatus');if(photo)photo.value='';selectedProxyPhotoFiles=[];renderSelectedProxyPhotos();if(status)status.classList.remove('error')}
function restoreProxyDraft(){const key=proxyDraftKey();if(!key)return false;let draft=null;try{draft=JSON.parse(localStorage.getItem(key)||'null')}catch{}if(!draft)return false;resetProxyParties();resetProxyPasteWorkspace();$('proxyMemo').value=draft.memo||'';if($('proxyAdminTag'))$('proxyAdminTag').value=draft.admin_tag||'';$('proxyLines').innerHTML='';(Array.isArray(draft.rows)?draft.rows:[]).forEach(addLine);if(!document.querySelector('.proxy-line'))addLine();updateCustomerMode();calc();return true}
function effectiveProxyPrice(itemNumber,basePrice=0){return Number(activeCustomerPrices.get(priceKey(itemNumber))??basePrice??0)}
function mergeProxyPriceRows(target,rows,{overwrite=false}={}){
 const best=new Map();
 (rows||[]).forEach(row=>{const key=priceKey(row.item_number);if(!key)return;const raw=normalizeItem(row.item_number).replace(/\s+/g,''),priority=raw===key?0:1,previous=best.get(key);if(!previous||priority<previous.priority)best.set(key,{row,priority})});
 best.forEach(({row},key)=>{if(overwrite||!target.has(key))target.set(key,row)});
}
function updateRegisteredPriceStatus(message='',isError=false){const box=$('proxyRegisteredPriceStatus');if(!box)return;box.hidden=!message;box.textContent=message;box.classList.toggle('auth-error',Boolean(isError));}
async function reloadSelectedCustomerPrices(){
 const mode=document.querySelector('input[name="proxyCustomerMode"]:checked')?.value||'select',customerId=selectedCustomerId(),customerName=($('proxyDirectName')?.value||'').trim(),token=++selectedPriceLoadToken;
 activeCustomerPrices.clear();
 if(mode==='select'&&!customerId){updateRegisteredPriceStatus('등록 거래처를 선택하면 해당 거래처의 전용단가를 불러옵니다.');refreshAllLinePrices();return false;}
 if(mode==='direct'&&!customerName){updateRegisteredPriceStatus('직접입력 거래처명을 입력하면 엑셀에 등록된 전용단가를 찾습니다.');refreshAllLinePrices();return false;}
 updateRegisteredPriceStatus(mode==='direct'?'거래처명으로 전용단가를 찾는 중입니다...':'선택 거래처의 전용단가를 불러오는 중입니다...');
 try{
  const selectedCustomer=customers.find(customer=>String(customer.id)===String(customerId));
  const lookupName=mode==='direct'?customerName:String(selectedCustomer?.business_name||selectedCustomer?.owner_name||'').trim();
  const idRows=customerId?await fetchSelectedCustomerPrices(customerId):[];
  const nameRows=lookupName?await fetchCustomerPricesByName(lookupName).catch(()=>[]):[];
  const mergedRows=new Map();
  // 거래처명 단가가 운영 기준입니다. 중복 가입계정의 오래된 ID 단가가 이를 덮지 않게 순서를 바꾸지 마세요.
  mergeProxyPriceRows(mergedRows,idRows);
  mergeProxyPriceRows(mergedRows,nameRows,{overwrite:true});
  const rows=[...mergedRows.values()];
  if(token!==selectedPriceLoadToken)return;
  rows.forEach(row=>activeCustomerPrices.set(priceKey(row.item_number),Number(row.price)));
  const appliedName=mode==='direct'?customerName:String(selectedCustomer?.business_name||selectedCustomer?.owner_name||'등록 거래처');
  updateRegisteredPriceStatus(rows.length?`✅ ${appliedName} 전용단가 ${activeCustomerPrices.size.toLocaleString()}개 적용 · 거래처명 최신단가 우선`:`⚠ ${appliedName} 전용단가 0개 · 기본단가 적용`,!rows.length);
  refreshAllLinePrices();
  return true;
 }catch(error){if(token!==selectedPriceLoadToken)return false;updateRegisteredPriceStatus(`전용단가 조회 실패: ${error.message}`,true);refreshAllLinePrices();return false;}
}
function parsePastedItemLine(line){
 const source=normalizePastedItemKindWords(line).trim();if(findItem(source))return{item:source,qty:1};let match=source.match(/^(.+?)\s*[\(（]\s*(\d+)\s*(?:죽|족)?(?:씩)?\s*[\)）]\s*$/);
 if(!match)match=source.match(/^(.+?)\s*(?:[~～〜ㅡᅳ]|[,./:\-]|\s+)\s*(\d+)\s*(?:죽|족)?(?:씩)?\s*$/);
 if(!match)return{item:source.replace(/[,.\/~～〜]+$/,'').trim(),qty:1};
 return{item:match[1].trim(),qty:Math.max(1,Number(match[2]))};
}
function normalizePastedItemKindWords(value){
 let source=String(value||'').normalize('NFKC');
 const convert=(name,suffix)=>{
  source=source.replace(new RegExp(`((?:[SBI][-_]?)?\\d+)\\s*(?:${name})(?=\\s|[~～〜ㅡᅳ,./:\\-()（）]|\\d|$)`,'gi'),(_,number)=>number+suffix);
  source=source.replace(new RegExp(`(?:${name})\\s*((?:[SBI][-_]?)?\\d+)`,'gi'),(_,number)=>number+suffix);
 };
 convert('아동(?:용)?(?:\\s*양말)?','A');convert('무지(?:\\s*양말)?','M');convert('라코스테(?:\\s*양말)?|일반(?:\\s*양말)?','');
 return source.replace(/\s+(?=[AM](?:\s|[~～〜ㅡᅳ,./:\-()（）]|\d|$))/gi,'');
}
function parseCompactProxyItems(line){
 const source=normalizePastedItemKindWords(line);if(!/[（(]\s*\d+\s*[)）]/.test(source))return[];
 const pattern=/(?:^|[\s,;|]+)((?:[SBI][-_]?)?\d+[AM]?)(?:\s*[（(]\s*(\d+)\s*(?:죽|족)?\s*[)）])?(?=$|[\s,;|]+)/gi,rows=[];let match;
 while((match=pattern.exec(source))!==null)rows.push({item:match[1],qty:Math.max(1,Math.floor(Number(match[2])||1))});
 return rows;
}
function expandPastedItemRange(line){
 const source=String(line||'').trim().replace(/[～〜]/g,'~');
 // 4003~3족처럼 수량 단위가 붙은 기존 입력은 품번 범위가 아니라 수량 입력으로 유지합니다.
 if(!source||/[죽족]/.test(source))return[];
 const match=source.match(/^([^0-9~]*)(\d+)([^0-9~]*)~([^0-9~]*)(\d+)([^0-9~]*)$/);
 if(!match)return[];
 const startPrefix=match[1].trim(),startDigits=match[2],startSuffix=match[3].trim();
 const endPrefix=(match[4].trim()||startPrefix),endDigits=match[5],endSuffix=(match[6].trim()||startSuffix);
 if(startPrefix.toLowerCase()!==endPrefix.toLowerCase()||startSuffix.toLowerCase()!==endSuffix.toLowerCase())return[];
 const start=Number(startDigits),end=Number(endDigits),span=end-start;
 if(!Number.isInteger(start)||!Number.isInteger(end)||span<0||span>1000)return[];
 const width=Math.max(startDigits.length,endDigits.length),items=[];
 for(let number=start;number<=end;number++)items.push(`${startPrefix}${String(number).padStart(width,'0')}${startSuffix}`);
 return items;
}
function normalizeSmartPhone(value){const digits=String(value||'').replace(/\D/g,'');return digits.length===11?`${digits.slice(0,3)}-${digits.slice(3,7)}-${digits.slice(7)}`:digits.length===10?`${digits.slice(0,3)}-${digits.slice(3,6)}-${digits.slice(6)}`:String(value||'').trim()}
function smartPersonSection(text,label,nextLabel=''){
 const source=String(text||'').replace(/\r/g,''),labelRe=new RegExp(label+'\\s*[:：]?','i'),start=source.search(labelRe);if(start<0)return{};
 const after=source.slice(start).replace(new RegExp('^[ㆍ·●○◆◇▪■□★☆*\\s]*'+label+'\\s*[:：]?','i'),'');
 const end=nextLabel?after.search(new RegExp(nextLabel+'\\s*[:：]?','i')):-1,section=(end>=0?after.slice(0,end):after).trim();
 const phoneMatch=section.match(/0\d{1,2}[\s.-]*\d{3,4}[\s.-]*\d{4}/);if(!phoneMatch)return{name:section.replace(/^[ㆍ·●○◆◇▪■□★☆*\s]+|[ㆍ·●○◆◇▪■□★☆*\s]+$/g,'')};
 const before=section.slice(0,phoneMatch.index).replace(/^[ㆍ·●○◆◇▪■□★☆*\s]+|[ㆍ·●○◆◇▪■□★☆*\s]+$/g,'').trim();
 let tail=section.slice(phoneMatch.index+phoneMatch[0].length).replace(/^[ㆍ·●○◆◇▪■□★☆*,; \t]+/,'');let address='',memo='';
 const blankBreak=tail.search(/\n\s*\n/),memoLabel=tail.search(/(?:메모|요청사항|배송메모)\s*[:：]?/i),memoPhrase=tail.search(/(?:문\s*앞|문앞|경비실|부재\s*시|놓아\s*주세요|연락\s*(?:바랍니다|주세요)|배송\s*요청)/i);
 const splitAt=[blankBreak,memoLabel,memoPhrase].filter(index=>index>=0).sort((a,b)=>a-b)[0];
 if(Number.isInteger(splitAt)){address=tail.slice(0,splitAt);memo=tail.slice(splitAt).replace(/^[\sㆍ·|]*(?:메모|요청사항|배송메모)?\s*[:：]?\s*/i,'')}else address=tail;
 const clean=value=>String(value||'').replace(/[ \t]+/g,' ').replace(/\s*\n\s*/g,' ').replace(/^[ㆍ·●○◆◇▪■□★☆*\s]+|[ㆍ·●○◆◇▪■□★☆*~\s]+$/g,'').trim();
 return{name:clean(before.split(/\n/).filter(Boolean).pop()||before),phone:normalizeSmartPhone(phoneMatch[0]),address:clean(address),memo:clean(memo)};
}
function exactProxyRegistered(value){const key=priceKey(value);return items.find(row=>priceKey(row.item_number)===key)||null}
function smartProxyItems(text){
 let orderText=normalizePastedItemKindWords(text);const receiverIndex=orderText.search(/(?:받는\s*사람|받는\s*분|수령인|수취인|배송받는\s*분)/i);if(receiverIndex>=0)orderText=orderText.slice(0,receiverIndex);orderText=orderText.replace(/0\d{1,2}[\s.-]*\d{3,4}[\s.-]*\d{4}/g,' ');
 const tokens=orderText.match(/(?:[SBI][-_]?)?\d+[AM]?(?:[~～](?:[SBI][-_]?)?\d+[AM]?)?(?:\s*(?:죽|족))?(?:\s*(?:[-:/.xX×*=]|수량\s*[:：]?)\s*\d+\s*(?:죽|족)?)?/gi)||[],out=[];
 tokens.forEach(raw=>{let token=raw.trim().replace(/\s*(?:죽|족)$/i,''),qty=1;const exact=exactProxyRegistered(token);if(!exact){const quantity=token.match(/^(.+?)\s*(?:[-:/.xX×*=]|수량\s*[:：]?)\s*(\d+)$/i);if(quantity){token=quantity[1].trim();qty=Math.max(1,Number(quantity[2]))}}const range=expandPastedItemRange(token);if(range.length)range.forEach(item=>out.push({item,qty}));else if(/^(?:[SBI][-_]?)?\d+[AM]?$/i.test(normalizeItem(token)))out.push({item:token,qty})});return out;
}
function analyzeProxyPaste(text){
 const source=String(text||'').normalize('NFKC'),receiverLabel='(?:받는\\s*사람|받는\\s*분|수령인|수취인|배송받는\\s*분)',senderLabel='(?:보내는\\s*사람|보내는\\s*분|발송인|주문자)',receiver=smartPersonSection(source,receiverLabel,senderLabel),sender=smartPersonSection(source,senderLabel),fields={customer:sender.name||'',delivery:receiver.name||'',phone:receiver.phone||'',address:receiver.address||'',memo:receiver.memo||''};
 const labels=[['customer',/(?:거래처명?|업체명?)\s*[:：]\s*([^\n;|]+)/i],['delivery',/(?:납품처명?|배송처명?)\s*[:：]\s*([^\n;|]+)/i],['phone',/(?:연락처|전화(?:번호)?)\s*[:：]\s*([^\n;|]+)/i],['address',/(?:주소|납품주소|배송주소)\s*[:：]\s*([^\n;|]+)/i],['memo',/(?:메모|요청사항)\s*[:：]\s*([^\n;|]+)/i]];
 labels.forEach(([key,re])=>{const match=source.match(re);if(match)fields[key]=match[1].trim()});const lineItems=[];source.split(/\r?\n/).forEach(line=>{const compact=parseCompactProxyItems(line);if(compact.length)return lineItems.push(...compact);const range=expandPastedItemRange(line);if(range.length)return range.forEach(item=>lineItems.push({item,qty:1}));const parsed=parsePastedItemLine(line);if(/^(?:[SBI][-_]?)?\d+[AM]?$/i.test(normalizeItem(parsed.item)))lineItems.push(parsed)});return{fields,items:lineItems.length?lineItems:smartProxyItems(source)};
}
function renderProxyPasteAnalysis(){
 const text=String($('proxyPasteInput')?.value||'').trim();if(!text)return alert('붙여넣을 주문정보를 입력하세요.');if(!pendingProxyPasteAnalysis)pendingProxyPasteAnalysis=analyzeProxyPaste(text);const {fields,items:rows}=pendingProxyPasteAnalysis,box=$('proxyPasteAnalysis');
 const option=(key,label,value,wide='',defaultChecked=false)=>`<label class="${wide}"><input type="checkbox" data-smart-field="${key}" ${value&&defaultChecked?'checked':''} ${value?'':'disabled'}><span><b>${label}</b><br>${esc(value||'인식 안 됨')}</span></label>`;
 const itemRows=rows.map((row,index)=>{const resolution=resolveProxyItem(row.item);if(resolution.candidates.length<=1)return`<span>${esc(row.item)} ${Number(row.qty||1)}죽</span>`;return`<div class="smart-paste-item-choice"><b>${esc(row.item)} ${Number(row.qty||1)}죽</b><select data-smart-item-choice="${index}" aria-label="${esc(row.item)} 품번 종류 선택"><option value="">종류를 선택하세요</option>${resolution.candidates.map(item=>`<option value="${esc(item.item_number)}">${esc(proxyItemKind(item.item_number))} · ${esc(item.item_number)}</option>`).join('')}</select></div>`}).join('');
 const itemsOption=`<label class="smart-paste-items"><input type="checkbox" data-smart-field="items" ${rows.length?'checked':'disabled'}><span><b>품번·수량</b><br><span class="smart-paste-item-choice-list">${itemRows||'인식 안 됨'}</span></span></label>`;
 box.innerHTML=`<h3>자동 분석 결과 · 적용할 항목만 선택</h3><div class="smart-paste-options">${itemsOption}${option('customer','거래처명',fields.customer,'',true)}${option('delivery','실제 납품처명',fields.delivery,'',true)}${option('memo','메모',fields.memo)}</div>${rows.length?'':'<p class="smart-paste-warning">인식된 품번이 없습니다. 원문을 확인해 주세요.</p>'}`;box.hidden=false;$('confirmProxyPaste').hidden=false;$('proxyPasteResult').textContent='일반·아동·무지 후보가 함께 있는 품번은 종류를 선택한 뒤 적용해주세요.';
}
function normalizeProxyPhotoText(value){
 return String(value||'').normalize('NFKC').replace(/\b[0-9OQIL|]{2,8}[AM]?\b/gi,token=>{if(!/\d/.test(token))return token;const suffix=/[AM]$/i.test(token)?token.slice(-1).toUpperCase():'';const body=suffix?token.slice(0,-1):token;return body.replace(/[OQ]/gi,'0').replace(/[IL|]/gi,'1')+suffix}).replace(/[‐‑‒–—]/g,'-').replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();
}
async function preprocessProxyOrderPhoto(file){
 let bitmap;
 try{bitmap=await createImageBitmap(file)}catch{bitmap=await new Promise((resolve,reject)=>{const image=new Image(),url=URL.createObjectURL(file);image.onload=()=>{URL.revokeObjectURL(url);resolve(image)};image.onerror=()=>{URL.revokeObjectURL(url);reject(new Error('사진을 열 수 없습니다.'))};image.src=url})}
 const sourceWidth=bitmap.width||bitmap.naturalWidth,sourceHeight=bitmap.height||bitmap.naturalHeight,maxSide=Math.max(sourceWidth,sourceHeight),scale=Math.min(1,1800/Math.max(1,maxSide));
 const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(sourceWidth*scale));canvas.height=Math.max(1,Math.round(sourceHeight*scale));const context=canvas.getContext('2d');context.imageSmoothingEnabled=true;context.imageSmoothingQuality='high';context.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close?.();return canvas.toDataURL('image/jpeg',.88);
}
async function analyzeProxyOrderPhoto(){
 const files=[...selectedProxyPhotoFiles],status=$('proxyPhotoStatus'),button=$('analyzeProxyPhoto');
 if(!files.length)return alert('분석할 주문 사진을 먼저 선택하세요.');
 try{
  button.disabled=true;status.classList.remove('error');
  if(!window.FreeHandwritingOCR)throw new Error('무료 손글씨 분석기를 불러오지 못했습니다. 인터넷 연결 후 새로고침해 주세요.');
  const knownItems=[...new Set(items.map(row=>normalizeItem(row.item_number)).filter(Boolean))];
  const rows=await window.FreeHandwritingOCR.analyze(files,knownItems,message=>{status.textContent=message});
  const accepted=rows.filter(row=>row.registered&&!row.needs_review),review=rows.filter(row=>!row.registered||row.needs_review);
  if(!rows.length)throw new Error('사진에서 주문 품번을 찾지 못했습니다. 사진을 더 가까이 잘라서 다시 선택해주세요.');
  const lines=accepted.map(row=>`${row.item_number} - ${Math.max(1,Number(row.qty||1))}`),reviewLines=review.map(row=>`확인필요: ${row.observed_text||row.item_number} → ${row.item_number||'?'} / ${Math.round(Number(row.confidence||0)*100)}%`);
  $('proxyPasteInput').value=[...lines,...reviewLines].join('\n');pendingProxyPasteAnalysis={fields:{customer:'',delivery:'',phone:'',address:'',memo:''},items:accepted.map(row=>({item:row.item_number,qty:Math.max(1,Number(row.qty||1))}))};renderProxyPasteAnalysis();scheduleProxyDraftSave();status.textContent=`무료 분석 완료 · 자동확인 ${accepted.length}품번${review.length?` · 직접확인 필요 ${review.length}품번`:''}`;status.classList.toggle('error',Boolean(review.length));
 }catch(error){status.textContent='사진 분석 실패: '+(error?.message||error);status.classList.add('error')}
 finally{button.disabled=false}
}
async function applyPastedOrder(event){
 if(event?.currentTarget?.id==='applyProxyPaste'||!pendingProxyPasteAnalysis)return renderProxyPasteAnalysis();const checked=key=>Boolean($('proxyPasteAnalysis')?.querySelector(`[data-smart-field="${key}"]:checked`)),fields=pendingProxyPasteAnalysis.fields,raw=checked('items')?pendingProxyPasteAnalysis.items:[],merged=new Map(),unmatched=[];
 for(let index=0;index<raw.length;index++){const row=raw[index],resolution=resolveProxyItem(row.item),choice=$('proxyPasteAnalysis')?.querySelector(`[data-smart-item-choice="${index}"]`);let found=resolution.item;if(resolution.candidates.length>1){const selected=String(choice?.value||'').trim();if(!selected){alert(`${row.item} 품번의 일반·아동·무지 종류를 먼저 선택해주세요.`);choice?.focus();return}found=resolution.candidates.find(item=>priceKey(item.item_number)===priceKey(selected))||null}const itemNumber=found?.item_number||row.item;if(!found)unmatched.push(row.item);const key=normalizeItem(itemNumber),current=merged.get(key)||{item_number:itemNumber,qty:0};current.qty+=row.qty;merged.set(key,current)}
 if(checked('customer')&&fields.customer){const matched=customers.find(c=>normalizeCustomer(c.business_name)===normalizeCustomer(fields.customer));if(matched)selectUnifiedProxyParty({name:matched.business_name||matched.owner_name||matched.email,customerId:String(matched.id),owner:matched.owner_name||'',phone:matched.phone||'',kind:'가입 거래처'});else{document.querySelector('input[name="proxyCustomerMode"][value="direct"]').checked=true;$('proxyDirectName').value=fields.customer;$('proxyCustomerSearch').value=fields.customer;$('proxySelectedCustomerLabel').textContent=`새 미가입 거래처: ${fields.customer}`}updateCustomerMode();await loadProxyDestinations();await reloadSelectedCustomerPrices()}
 if(checked('delivery')&&fields.delivery)$('proxyDeliveryName').value=fields.delivery;if(checked('phone')&&fields.phone)$('proxyDeliveryPhone').value=fields.phone;if(checked('address')&&fields.address)$('proxyDeliveryAddress').value=fields.address;if(checked('memo')&&fields.memo)$('proxyMemo').value=fields.memo;
 if(selectedCustomerId())await loadProxyDestinations({deliveryName:checked('delivery')?fields.delivery:'',deliveryPhone:checked('phone')?fields.phone:'',deliveryAddress:checked('address')?fields.address:''});const parsed=[...merged.values()];if(parsed.length){$('proxyLines').innerHTML='';parsed.forEach(row=>addLine(row));refreshAllLinePrices()}$('proxyPasteResult').textContent=`선택 항목 적용 완료${parsed.length?` · ${parsed.length.toLocaleString()}품번`:''}${unmatched.length?` · 상품 미등록 확인 ${[...new Set(unmatched)].length}개`:''}`;pendingProxyPasteAnalysis=null;$('proxyPasteAnalysis').hidden=true;$('confirmProxyPaste').hidden=true;calc();scheduleProxyDraftSave();
}

async function loadProxyDestinations(preferredFields=null){
 const customerId=selectedCustomerId(),select=$('proxyDeliverySelect');if(!select)return[];proxyDestinations=[];
 const customer=customers.find(c=>String(c.id)===String(customerId));
 if(customerId){const {data,error}=await supabaseClient.from('customer_delivery_destinations').select('id,delivery_name,delivery_phone,delivery_address,is_default,last_used_at').eq('customer_id',customerId).order('is_default',{ascending:false}).order('last_used_at',{ascending:false}).limit(500);if(error)throw error;proxyDestinations=(data||[]).map(row=>({...row,source:'customer'}))}
 else {const directName=normalizeCustomer($('proxyDirectName')?.value),party=proxySavedParties.find(row=>normalizeCustomer(row.customer_name)===directName),unique=new Map();if(party)proxySavedDestinations.filter(row=>String(row.party_id)===String(party.id)).forEach(row=>{const key=normalizeDeliveryLookup(row.delivery_name)+'|'+normalizeDeliveryLookup(row.delivery_address);unique.set(key,{...row,source:'proxy'})});proxyPartyHistory.filter(row=>normalizeCustomer(row.customer_name)===directName&&String(row.delivery_name||'').trim()).forEach((row,index)=>{const key=normalizeDeliveryLookup(row.delivery_name)+'|'+normalizeDeliveryLookup(row.delivery_address);if(!unique.has(key))unique.set(key,{id:`history-${index}`,delivery_name:row.delivery_name,delivery_phone:row.delivery_phone||'',delivery_address:row.delivery_address||'',is_default:false,last_used_at:row.created_at,source:'history'})});proxyDestinations=[...unique.values()]}
 renderProxyDestinationOptions(customer,'');
 const applySelection=()=>{if(proxyDeliveryManuallyEdited&&!preferredFields)return;const row=proxyDestinations.find(x=>String(x.id)===select.value);if(select.value==='registered'&&customer){$('proxyDeliveryName').value=customer.business_name||'';$('proxyDeliveryPhone').value=customer.phone||'';$('proxyDeliveryAddress').value=customer.address||'';}else if(select.value==='new'){if(!preferredFields){$('proxyDeliveryPhone').value='';$('proxyDeliveryAddress').value='';}}else if(row){$('proxyDeliveryName').value=row.delivery_name||'';$('proxyDeliveryPhone').value=row.delivery_phone||'';$('proxyDeliveryAddress').value=row.delivery_address||'';}scheduleProxyDraftSave()};
 select.onchange=()=>{proxyDeliveryManuallyEdited=false;preferredFields=null;const chosen=proxyDestinations.find(x=>String(x.id)===String(select.value));selectedProxyDeliverySnapshot=chosen?{id:String(chosen.id),delivery_name:chosen.delivery_name||'',delivery_phone:chosen.delivery_phone||'',delivery_address:chosen.delivery_address||''}:null;selectedProxyDeliveryCustomerId=chosen?selectedCustomerId():'';applySelection();updateProxyDestinationActions()};
 const matched=findMatchingProxyDestination(proxyDestinations,preferredFields||{});if(proxyDeliveryManuallyEdited)select.value='new';else if(matched)select.value=String(matched.id);else if(preferredFields&&(preferredFields.deliveryName||preferredFields.deliveryPhone||preferredFields.deliveryAddress))select.value='new';else select.value=customer?'registered':(proxyDestinations[0]?String(proxyDestinations[0].id):'new');applySelection();updateProxyDestinationActions();return proxyDestinations;
}
function refreshAllLinePrices(){document.querySelectorAll('.proxy-line').forEach(row=>{const found=findItem(row.querySelector('.proxy-item')?.value);if(found&&row.dataset.priceManual!=='1')row.querySelector('.proxy-price').value=effectiveProxyPrice(found.item_number,found.price)});const match=matchedDirectCustomer(),box=$('proxyDirectPriceMatch');if(box){box.hidden=!match;box.textContent=match?`등록 거래처 “${match.business_name||match.owner_name||match.email}”의 품번별 전용 단가를 적용합니다.`:''}calc()}
function currentCustomerName(){const mode=document.querySelector('input[name="proxyCustomerMode"]:checked')?.value||'select';if(mode==='direct')return ($('proxyDirectName')?.value||'').trim();const c=customers.find(x=>String(x.id)===String($('proxyCustomer')?.value||''));return c?(c.business_name||c.owner_name||c.email||'등록 거래처'):''}
async function refreshSavedProxyDirectory(){try{const saved=await fetchSavedProxyParties();proxySavedParties=saved.parties||[];proxySavedDestinations=saved.destinations||[]}catch(error){console.warn('대신주문 저장 거래처 목록 조회 실패',error.message)}}
async function editSelectedProxyDestination(){const row=proxyDestinations.find(item=>String(item.id)===String($('proxyDeliverySelect')?.value));if(!row||row.source==='history')return;const name=prompt('납품처명을 수정하세요.',row.delivery_name||'');if(name===null||!name.trim())return;const phone=prompt('연락처를 수정하세요. 없으면 비워두세요.',row.delivery_phone||'');if(phone===null)return;const address=prompt('주소를 수정하세요. 없으면 비워두세요.',row.delivery_address||'');if(address===null)return;let result;if(row.source==='customer')result=await supabaseClient.rpc('save_customer_delivery_destination',{p_id:Number(row.id),p_delivery_name:name.trim(),p_delivery_phone:phone.trim(),p_delivery_address:address.trim(),p_is_default:Boolean(row.is_default)});else result=await supabaseClient.rpc('save_admin_proxy_party_destination',{p_customer_name:currentCustomerName(),p_linked_customer_id:selectedCustomerId()||null,p_destination_id:Number(row.id),p_delivery_name:name.trim(),p_delivery_phone:phone.trim(),p_delivery_address:address.trim()});if(result.error)return alert('납품처 수정 실패: '+result.error.message+'\n\nSupabase에서 V6.5.70 SQL을 먼저 실행해주세요.');await refreshSavedProxyDirectory();proxyDeliveryManuallyEdited=false;await loadProxyDestinations({deliveryName:name.trim(),deliveryPhone:phone.trim(),deliveryAddress:address.trim()})}
async function deleteSelectedProxyDestination(){const row=proxyDestinations.find(item=>String(item.id)===String($('proxyDeliverySelect')?.value));if(!row||row.source==='history')return;if(!confirm(`저장된 납품처 “${row.delivery_name}”을 삭제할까요?\n기존 주문내역은 삭제되지 않습니다.`))return;const result=row.source==='customer'?await supabaseClient.rpc('delete_customer_delivery_destination',{p_id:Number(row.id)}):await supabaseClient.rpc('delete_admin_proxy_party_destination',{p_destination_id:Number(row.id)});if(result.error)return alert('납품처 삭제 실패: '+result.error.message+'\n\nSupabase에서 V6.5.70 SQL을 먼저 실행해주세요.');await refreshSavedProxyDirectory();proxyDeliveryManuallyEdited=false;await loadProxyDestinations();}
async function deleteSavedProxyParty(partyId,partyName){if(!partyId)return;if(!confirm(`미가입 거래처 “${partyName}”을 저장목록에서 삭제할까요?\n\n기존 주문내역은 삭제되지 않습니다.`))return;const {error}=await supabaseClient.rpc('delete_admin_proxy_party',{p_party_id:Number(partyId)});if(error)return alert('미가입 거래처 삭제 실패: '+error.message+'\n\nSupabase에서 V6.5.70 SQL을 먼저 실행해주세요.');const selectedSame=normalizeCustomer(currentCustomerName())===normalizeCustomer(partyName);await refreshSavedProxyDirectory();if(selectedSame)resetProxyParties();else renderProxyCustomerSuggestions($('proxyCustomerSearch')?.value||'');alert(`“${partyName}”이 미가입 거래처 저장목록에서 삭제되었습니다.`)}
function safeDirectOwnerName(){
 const owner=String($('proxyDirectOwner')?.value||'').trim();if(!owner)return'';
 try{const profile=JSON.parse(sessionStorage.getItem('designjam_admin_profile')||localStorage.getItem('designjam_admin_profile')||'{}');const adminName=String(profile.name||'').trim();if(adminName&&owner.normalize('NFKC')===adminName.normalize('NFKC'))return''}catch{}
 return owner;
}
function addLine(value={}){
 const row=document.createElement('div');row.className='proxy-line';
 if(value.price_manual===true)row.dataset.priceManual='1';
 row.innerHTML=`<input class="proxy-item" list="proxyItemList" autocomplete="off" placeholder="품번" value="${esc(value.item_number||'')}"><input class="proxy-qty" type="number" min="1" step="1" value="${Number(value.qty||1)}" placeholder="수량"><input class="proxy-price" type="number" min="0" step="1" value="${Number(value.price||0)}" placeholder="묶음/죽 단가"><strong class="proxy-line-total">0원</strong><button class="remove-line" type="button">삭제</button>`;
 // 수기 입력에서도 2/2A, 12/12A처럼 기본·A·M 품번이 함께 있으면
 // 일반 품번으로 자동 확정하지 않고 붙여넣기와 동일한 종류 선택창을 사용합니다.
 let itemChoiceBusy=false;
 const syncPrice=async()=>{
  const input=row.querySelector('.proxy-item'),requested=String(input.value||'').trim(),requestKey=priceKey(requested);
  if(!requestKey||itemChoiceBusy||row.dataset.resolvedItemKey===requestKey)return calc();
  itemChoiceBusy=true;
  try{
   const resolution=resolveProxyItem(requested);
   let found=resolution.item;
   if(!found&&resolution.candidates.length>1)found=await chooseProxyItem(requested,resolution.candidates,resolution.remembered);
   if(found){
    input.value=found.item_number;
    row.dataset.resolvedItemKey=priceKey(found.item_number);
    if(row.dataset.priceManual!=='1')row.querySelector('.proxy-price').value=effectiveProxyPrice(found.item_number,found.price);
   }else{
    delete row.dataset.resolvedItemKey;
    // 후보 선택을 취소했거나 미등록 품번이면 이전 품번의 단가가 남지 않게 합니다.
    if(row.dataset.priceManual!=='1')row.querySelector('.proxy-price').value='0';
   }
  }finally{itemChoiceBusy=false;calc();scheduleProxyDraftSave()}
 };
 row.querySelector('.remove-line').onclick=()=>{row.remove();if(!document.querySelector('.proxy-line'))addLine();calc();scheduleProxyDraftSave()};
 row.querySelector('.proxy-item').addEventListener('input',()=>{delete row.dataset.priceManual;delete row.dataset.resolvedItemKey;const resolution=resolveProxyItem(row.querySelector('.proxy-item').value);if(resolution.item&&row.dataset.priceManual!=='1')row.querySelector('.proxy-price').value=effectiveProxyPrice(resolution.item.item_number,resolution.item.price);calc()});
 row.querySelector('.proxy-item').addEventListener('change',syncPrice);row.querySelector('.proxy-item').addEventListener('blur',syncPrice);
 row.querySelector('.proxy-qty').addEventListener('input',calc);row.querySelector('.proxy-price').addEventListener('input',()=>{row.dataset.priceManual='1';calc()});$('proxyLines').appendChild(row);syncPrice();
}
async function reloadLatestProductCatalog(){
 const [inventoryRows,groups]=await Promise.all([fetchAll('inventory_items','*','item_number'),fetchAll('product_groups','id,item_numbers,price,warehouse_code,sort_order','sort_order')]);
 const productMap=new Map();
 (groups||[]).forEach(group=>asItemNumbers(group.item_numbers).forEach(number=>productMap.set(normalizeItem(number),{price:Number(group.price||0),warehouse_code:String(group.warehouse_code||'').trim().toUpperCase()||null})));
 items=(inventoryRows||[]).map(row=>{const product=productMap.get(normalizeItem(row.item_number))||{};return{...row,price:product.price||rawPrice(row)||0,warehouse_code:product.warehouse_code||row.warehouse_code||null}});
 for(const group of groups||[])for(const number of asItemNumbers(group.item_numbers)){const key=normalizeItem(number);if(key&&!items.some(row=>normalizeItem(row.item_number)===key))items.push({item_number:String(number).trim(),price:Number(group.price||0),warehouse_code:String(group.warehouse_code||'').trim().toUpperCase()||null})}
 items.sort((a,b)=>String(a.item_number).localeCompare(String(b.item_number),'ko',{numeric:true}));
}
function calc(){
 let qty=0,total=0,count=0;document.querySelectorAll('.proxy-line').forEach(r=>{const item=normalizeItem(r.querySelector('.proxy-item').value),q=Math.max(0,Math.floor(Number(r.querySelector('.proxy-qty').value||0))),p=Math.max(0,Number(r.querySelector('.proxy-price').value||0)),stored=DesignSocksSalesUnit.toStored(item,q,p),amount=stored.total;qty+=stored.qty;total+=amount;if(item)count++;r.classList.toggle('sales-pack-row',stored.packSize===10);r.querySelector('.proxy-line-total').textContent=amount.toLocaleString()+'원'+(stored.packSize===10?` · 실제 ${stored.qty}개`:'')});
 $('proxyTotal').textContent=`총 ${count.toLocaleString()}품번 · 실제처리수량 ${qty.toLocaleString()} · ${total.toLocaleString()}원`;
 $('proxySummaryCustomer').textContent=currentCustomerName()||'미선택';$('proxySummarySku').textContent=count.toLocaleString()+'종';$('proxySummaryQty').textContent=qty.toLocaleString()+' 실제처리수량';$('proxySummaryTotal').textContent=total.toLocaleString()+'원';
}
function makeOrderNumber(){const d=new Date(),pad=n=>String(n).padStart(2,'0');return `ADMIN-${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${Math.random().toString(36).slice(2,6).toUpperCase()}`}
async function submit(){
 showError('');const mode=document.querySelector('input[name="proxyCustomerMode"]:checked')?.value||'select';const customer=customers.find(c=>String(c.id)===String($('proxyCustomer').value));const directCustomer=mode==='direct'?matchedDirectCustomer():null;const directName=($('proxyDirectName').value||'').trim();
 if(mode==='select'&&!customer){showError('등록 거래처를 선택하세요.');return}if(mode==='direct'&&!directName){showError('직접 입력할 거래처명을 입력하세요.');return}
 clearTimeout(directPriceTimer);
 try{await reloadLatestProductCatalog()}catch(error){showError('최신 상품단가 확인에 실패했습니다. 새로고침 후 다시 접수해주세요: '+(error?.message||error));return}
 const priceReady=await reloadSelectedCustomerPrices();
 if(!priceReady){showError('거래처별 단가 확인에 실패했습니다. 단가 조회 상태를 확인한 뒤 다시 접수하세요.');return}
 const rawLines=[...document.querySelectorAll('.proxy-line')].map(r=>({item_number:normalizeItem(r.querySelector('.proxy-item').value),qty:Math.max(1,Math.floor(Number(r.querySelector('.proxy-qty').value||1))),price:Math.max(0,Number(r.querySelector('.proxy-price').value||0)),price_manual:r.dataset.priceManual==='1'})).filter(x=>x.item_number);
 // 같은 출고지·품번이 붙여넣기와 수기입력에 함께 들어와도 주문행은 한 번만 만듭니다.
 // 단가가 서로 다르면 금액 사고를 막기 위해 자동 합치지 않고 관리자 확인을 요구합니다.
 const lineMap=new Map();
 for(const line of rawLines){
  const warehouse=String(findItem(line.item_number)?.warehouse_code||'').trim().toUpperCase();
  const key=`${warehouse}:${normalizeItem(line.item_number)}`;
  const existing=lineMap.get(key);
  if(existing){
   if(Number(existing.price)!==Number(line.price)){showError(`중복 품번 ${line.item_number}의 단가가 서로 다릅니다. 한 줄로 정리한 뒤 다시 접수해주세요.`);return}
   existing.qty+=line.qty;existing.price_manual=existing.price_manual||line.price_manual;
  }else lineMap.set(key,{...line});
 }
 const lines=[...lineMap.values()];
 // V6.6.57: 접수 직전에 현재 선택된 실제 납품처를 다시 확정한다.
 // select의 화면 선택값과 input 값이 비동기 로딩/빠른 클릭 때문에 어긋나는 경우를 차단한다.
 const deliverySelect=$('proxyDeliverySelect');
 const selectedDestination=proxyDestinations.find(row=>String(row.id)===String(deliverySelect?.value||''));
 // 저장 목록에서 고른 납품처는 화면 재렌더링으로 select가 흔들려도 마지막 명시 선택값을 우선한다.
 const activeCustomerId=selectedCustomerId();
 const lockedDestination=(selectedProxyDeliverySnapshot&&selectedProxyDeliveryCustomerId===activeCustomerId&&proxyDestinations.some(row=>String(row.id)===selectedProxyDeliverySnapshot.id))?selectedProxyDeliverySnapshot:null;
 // 사용자가 저장 목록에서 명시적으로 고른 값은 렌더링 과정에서 select가 기본 납품처로 돌아가도 절대 거래처명으로 덮어쓰지 않는다.
 const finalSelectedDestination=lockedDestination||selectedDestination;
 if(finalSelectedDestination){
   $('proxyDeliveryName').value=finalSelectedDestination.delivery_name||'';
   $('proxyDeliveryPhone').value=finalSelectedDestination.delivery_phone||'';
   $('proxyDeliveryAddress').value=finalSelectedDestination.delivery_address||'';
 }else if(deliverySelect?.value==='registered'&&customer){
   $('proxyDeliveryName').value=customer.business_name||'';
   $('proxyDeliveryPhone').value=customer.phone||'';
   $('proxyDeliveryAddress').value=customer.address||'';
 }
 const deliveryName=($('proxyDeliveryName')?.value||'').trim();const deliveryPhone=($('proxyDeliveryPhone')?.value||'').trim();const deliveryAddress=($('proxyDeliveryAddress')?.value||'').trim();
 if(!deliveryName){showError('납품처명을 입력하세요.');return}
 if(!lines.length){showError('주문 품번을 한 개 이상 입력하세요.');return}
 const unknown=lines.filter(x=>!findItem(x.item_number)).map(x=>x.item_number);if(unknown.length){showError(`출고지를 확인할 수 없는 미등록 품번은 주문할 수 없습니다: ${unknown.join(', ')}`);return}
 const missingWarehouse=lines.filter(x=>!['S','B','I'].includes(String(findItem(x.item_number)?.warehouse_code||'').toUpperCase())).map(x=>x.item_number);if(missingWarehouse.length){showError(`출고지(S·B·I)가 등록되지 않은 품번입니다: ${missingWarehouse.join(', ')} · 상품관리에서 출고지를 먼저 지정해주세요.`);return}
 if(lines.some(x=>!x.price)&&!confirm('단가가 0원인 품목이 있습니다. 그대로 주문할까요?'))return;
 const btn=$('submitProxyOrder');btn.disabled=true;btn.textContent='주문 저장 중...';
 try{
  const order=makeOrderNumber(),memo=($('proxyMemo').value||'').trim();const customerName=mode==='direct'?directName:(customer.business_name||customer.owner_name||customer.email);
  // V6.6.80: 대신주문은 관리자가 직접 입력한 메모만 주문 메모로 저장한다.
  const finalMemo=memo;
  const rows=lines.map(x=>{const found=findItem(x.item_number),stored=DesignSocksSalesUnit.toStored(x.item_number,x.qty,x.price);return{item_number:x.item_number,warehouse_code:found?.warehouse_code||null,qty:stored.qty,price:stored.price,total:stored.total,price_manual:x.price_manual===true,sales_pack_size:stored.packSize,sales_pack_qty:stored.packQty,sales_pack_price:stored.packPrice}});
  const {data,error}=await supabaseClient.rpc('create_admin_proxy_order',{
    p_order_number:order,
    p_customer_id:mode==='direct'?(directCustomer?.id||null):customer.id,
    p_customer_name:customerName,
    p_memo:finalMemo,
    p_items:rows
  });
  if(error)throw error;
  if(data?.ok===false)throw new Error(data.error||'대신주문 저장에 실패했습니다.');
  const creatorSave=await supabaseClient.rpc('record_proxy_order_creator',{p_order_number:order});
  if(creatorSave.error)throw new Error(`대신주문 접수자 기록 실패: ${creatorSave.error.message} · V6.5.89-PROXY-CREATOR-AUDIT.sql을 실행해주세요.`);
  const ownerName=mode==='direct'?safeDirectOwnerName():(customer?.owner_name||'');
  const deliverySave=await supabaseClient.rpc('save_order_delivery_info',{p_order_number:order,p_owner_name:ownerName,p_delivery_name:deliveryName,p_delivery_phone:deliveryPhone,p_delivery_address:deliveryAddress});
  if(deliverySave.error)throw new Error(`납품처 저장 실패: ${deliverySave.error.message}`);
  const deliveryConfirm=await supabaseClient.from('orders').update({customer_owner_name:ownerName||null,delivery_name:deliveryName,delivery_phone:deliveryPhone||null,delivery_address:deliveryAddress||null}).eq('order_number',order);
  if(deliveryConfirm.error)throw new Error(`실제 납품처 최종저장 실패: ${deliveryConfirm.error.message}`);
  const deliveryCheck=await supabaseClient.from('orders').select('delivery_name,delivery_phone,delivery_address').eq('order_number',order).limit(1).maybeSingle();
  if(deliveryCheck.error||String(deliveryCheck.data?.delivery_name||'').trim()!==deliveryName)throw new Error('실제 납품처 저장 검증에 실패했습니다. 주문관리에서 거래처명으로 잘못 표시되는 것을 방지하기 위해 접수를 중단했습니다.');
  const adminTag=String($('proxyAdminTag')?.value||'').trim();
  if(adminTag){const tagSave=await supabaseClient.from('order_admin_metadata').upsert({order_number:order,admin_tag:adminTag,show_tag:true,updated_at:new Date().toISOString()},{onConflict:'order_number'});if(tagSave.error)throw new Error(`관리자 표시 저장 실패: ${tagSave.error.message} · V6.6.20-ORDER-ADMIN-TAG.sql을 먼저 실행해주세요.`)}
  if(selectedCustomerId()&&$('proxyDeliverySelect')?.value==='new'){
   const saved=await supabaseClient.rpc('save_admin_customer_delivery_destination',{p_customer_id:selectedCustomerId(),p_delivery_name:deliveryName,p_delivery_phone:deliveryPhone,p_delivery_address:deliveryAddress});
   if(saved.error)throw new Error(`새 납품처 목록 저장 실패: ${saved.error.message}`);
  }
  if(mode==='direct'){
   const savedParty=await supabaseClient.rpc('save_admin_proxy_party_destination',{p_customer_name:customerName,p_linked_customer_id:directCustomer?.id||null,p_destination_id:null,p_delivery_name:deliveryName,p_delivery_phone:deliveryPhone,p_delivery_address:deliveryAddress});
   if(savedParty.error)throw new Error(`직접입력 거래처·납품처 목록 저장 실패: ${savedParty.error.message} · V6.5.70 SQL을 먼저 실행해주세요.`);
   const restoredParty=await supabaseClient.rpc('restore_admin_proxy_party',{p_customer_name:customerName});
   if(restoredParty.error)throw new Error(`미가입 거래처 목록 복원 실패: ${restoredParty.error.message} · V6.5.70 SQL을 먼저 실행해주세요.`);
  }
  draftSubmissionComplete=true;clearProxyDraft();resetProxyParties();calc();alert(`관리자 대신주문이 접수되었습니다.\n거래처: ${customerName}\n총 ${lines.length}품번\n주문번호: ${order}\n피킹 화면에서 최종검증하세요.`);location.href=`picking.html?order=${encodeURIComponent(order)}`;
 }catch(e){showError('대신 주문 저장 실패: '+(e?.message||e));btn.disabled=false;btn.textContent='대신 주문 접수'}
}
async function init(){
 if(!await guard())return;
 try{
  const [customerRows,inventoryRows,groups,partyHistory,savedDirectory,metaRows]=await Promise.all([fetchAll('customers','id,business_name,owner_name,email,phone,address,approved,blocked,is_admin','created_at'),fetchAll('inventory_items','*','item_number'),fetchAll('product_groups','*','sort_order'),fetchProxyPartyHistory(),fetchSavedProxyParties().catch(()=>({parties:[],destinations:[]})),fetchAll('customer_admin_metadata','customer_id,customer_code,customer_tag,show_order_tag','updated_at').catch(()=>[])]);
  const metaMap=new Map((metaRows||[]).map(m=>[String(m.customer_id),m]));customers=customerRows.filter(x=>!x.is_admin&&!x.blocked).map(x=>({...x,...(metaMap.get(String(x.id))||{})}));
  proxyPartyHistory=partyHistory||[];
  proxySavedParties=savedDirectory.parties||[];proxySavedDestinations=savedDirectory.destinations||[];
  const productMap=new Map();(groups||[]).forEach(g=>asItemNumbers(g.item_numbers).forEach(n=>productMap.set(normalizeItem(n),{price:Number(g.price||0),warehouse_code:String(g.warehouse_code||'').trim().toUpperCase()||null})));
  // 일반단가는 상품 묶음에 등록된 판매단가가 운영 기준입니다.
  // 재고 품번에 과거 단가가 남아 있어도 대신주문에 섞이지 않도록 묶음 단가를 우선합니다.
  // 거래처별 전용단가는 effectiveProxyPrice()에서 이 기본단가 위에만 적용됩니다.
  items=(inventoryRows||[]).map(x=>{const product=productMap.get(normalizeItem(x.item_number))||{};return{...x,price:product.price||rawPrice(x)||0,warehouse_code:x.warehouse_code||product.warehouse_code||null}});
  // product_groups에만 있고 inventory_items에는 아직 없는 품번도 대신주문 검색에 노출
  for(const g of groups||[])for(const n of asItemNumbers(g.item_numbers)){const key=normalizeItem(n);if(key&&!items.some(x=>normalizeItem(x.item_number)===key))items.push({item_number:String(n).trim(),price:Number(g.price||0),warehouse_code:String(g.warehouse_code||'').trim().toUpperCase()||null})}
  items.sort((a,b)=>String(a.item_number).localeCompare(String(b.item_number),'ko',{numeric:true}));
  renderProxyCustomerOptions();
  const customerNames=[...new Set(customers.map(c=>String(c.business_name||c.owner_name||c.email||'').trim()).filter(Boolean))];
  $('proxyCustomerNameList').innerHTML=customerNames.slice(0,300).map(name=>`<option value="${esc(name)}"></option>`).join('');
  configureDirectCustomerInput();
  $('proxyItemList').innerHTML=items.map(x=>`<option value="${esc(x.item_number)}"></option>`).join('');
  resetProxyParties();if(!restoreProxyDraft())addLine();const preset=new URLSearchParams(location.search).get('customer');if(preset){$('proxyCustomer').value=preset;$('proxyCustomer').dispatchEvent(new Event('change'))}await reloadSelectedCustomerPrices();calc();
 }catch(e){showError('대신 주문 화면 불러오기 실패: '+(e?.message||e))}
}
function updateCustomerMode(){activeCustomerPrices.clear();$('proxySelectWrap').hidden=false;$('proxyDirectWrap').hidden=true;if($('proxyDirectPriceMatch'))$('proxyDirectPriceMatch').hidden=true;refreshAllLinePrices();scheduleProxyDraftSave()}
$('addProxyLine').onclick=()=>{addLine();scheduleProxyDraftSave()};$('applyProxyPaste').onclick=applyPastedOrder;$('submitProxyOrder').onclick=submit;document.querySelectorAll('input[name="proxyCustomerMode"]').forEach(x=>x.addEventListener('change',()=>{clearProxyPartyFields();updateCustomerMode();reloadSelectedCustomerPrices();calc()}));$('proxyCustomer').addEventListener('change',()=>{reloadSelectedCustomerPrices();scheduleProxyDraftSave()});$('proxyDirectName').addEventListener('input',()=>{clearTimeout(directPriceTimer);scheduleProxyDraftSave();const name=String($('proxyDirectName').value||'').trim();renderDirectCustomerSuggestions(name);if(name)directPriceTimer=setTimeout(reloadSelectedCustomerPrices,450);else{selectedPriceLoadToken++;updateRegisteredPriceStatus('거래처명을 입력하면 전용단가를 확인합니다.');refreshAllLinePrices();proxyDestinations=[];renderProxyDestinationOptions(null)}});$('proxyDirectName').addEventListener('change',()=>{const query=$('proxyDirectName').value,exact=directCustomerRows().find(row=>normalizeCustomer(row.name)===normalizeCustomer(query)),matches=directCustomerRows().filter(row=>lookupMatches(row.name,query));if(exact)selectDirectCustomer(exact);else{loadProxyDestinations();reloadSelectedCustomerPrices()}});$('proxyDirectName').addEventListener('blur',()=>{clearTimeout(directPriceTimer);setTimeout(()=>$('proxyDirectCustomerSuggestions').hidden=true,180);reloadSelectedCustomerPrices()});document.addEventListener('input',event=>{if(event.target.closest?.('.proxy-card'))scheduleProxyDraftSave()});document.addEventListener('change',event=>{if(event.target.closest?.('.proxy-card'))scheduleProxyDraftSave()});window.addEventListener('pagehide',()=>{saveProxyDraft();resetProxyPasteWorkspace()});window.addEventListener('pageshow',event=>{if(event.persisted){resetProxyParties();resetProxyPasteWorkspace();calc()}});document.addEventListener('DOMContentLoaded',()=>{configureDirectCustomerInput();updateCustomerMode();init()});
document.getElementById('proxyCustomer')?.addEventListener('change',()=>{proxyDeliveryManuallyEdited=false;selectedProxyDeliverySnapshot=null;selectedProxyDeliveryCustomerId='';const customer=customers.find(c=>String(c.id)===String($('proxyCustomer').value));if(customer){$('proxySelectedCustomerLabel').textContent=`선택됨: ${customer.business_name||customer.owner_name||customer.email}`;$('proxyCustomerSearch').value=customer.business_name||customer.owner_name||'';$('proxyDeliveryName').value=customer.business_name||'';$('proxyDeliveryPhone').value=customer.phone||'';$('proxyDeliveryAddress').value=customer.address||'';}else if($('proxySelectedCustomerLabel'))$('proxySelectedCustomerLabel').textContent='선택된 거래처 없음';loadProxyDestinations();scheduleProxyDraftSave()});
$('proxyCustomerSearch')?.addEventListener('input',event=>{const value=String(event.target.value||'').trim();$('proxyCustomer').value='';$('proxyDirectName').value=value;$('proxyDirectOwner').value='';$('proxyDirectPhone').value='';$('proxyDirectAddress').value='';document.querySelector('input[name="proxyCustomerMode"][value="direct"]').checked=true;$('proxySelectedCustomerLabel').textContent=value?`직접입력 중: ${value}`:'거래처명을 검색하거나 새로 입력하세요';proxyDestinations=[];renderProxyDestinationOptions(null);$('proxyDeliveryName').value='';$('proxyDeliveryPhone').value='';$('proxyDeliveryAddress').value='';updateProxyDestinationActions();activeCustomerPrices.clear();selectedPriceLoadToken++;refreshAllLinePrices();clearTimeout(directPriceTimer);if(value)directPriceTimer=setTimeout(reloadSelectedCustomerPrices,450);renderProxyCustomerOptions(value);renderProxyCustomerSuggestions(value);calc()});
$('proxyCustomerSearch')?.addEventListener('blur',()=>setTimeout(()=>{const box=$('proxyCustomerSuggestions');if(box)box.hidden=true},200));
$('proxyCustomerSearch')?.addEventListener('keydown',event=>{if(event.key==='Escape'){$('proxyCustomerSuggestions').hidden=true;event.target.blur()}else if(event.key==='Enter'){event.preventDefault();const name=String(event.target.value||'').trim();if(!name)return;const exact=directCustomerRows().find(row=>normalizeCustomer(row.name)===normalizeCustomer(name));if(exact)selectUnifiedProxyParty(exact);else selectNewProxyPartyName(name);event.target.blur()}});
document.addEventListener('pointerdown',event=>{if(!event.target.closest?.('#proxySelectWrap')){const box=$('proxyCustomerSuggestions');if(box)box.hidden=true}});
$('proxyDeliverySearch')?.addEventListener('input',event=>renderProxyDestinationOptions(customers.find(c=>String(c.id)===String(selectedCustomerId())),event.target.value));
$('proxyDeliverySearch')?.addEventListener('change',event=>{const matches=proxyDestinations.filter(row=>lookupMatches(row.delivery_name,event.target.value));if(matches.length===1){renderProxyDestinationOptions(null,event.target.value);$('proxyDeliverySelect').value=String(matches[0].id);$('proxyDeliverySelect').dispatchEvent(new Event('change'))}});
$('proxyDeliveryName')?.addEventListener('input',event=>{renderProxyDeliverySuggestions(event.target.value);proxyDeliveryManuallyEdited=true;if($('proxyDeliverySelect'))$('proxyDeliverySelect').value='new';scheduleProxyDraftSave()});
$('proxyDeliveryName')?.addEventListener('blur',()=>setTimeout(()=>{$('proxyDeliverySuggestions').hidden=true},180));
$('proxyDeliveryName')?.addEventListener('change',event=>{const query=String(event.target.value||'').trim();const exact=proxyDestinations.find(row=>normalizeCustomer(row.delivery_name)===normalizeCustomer(query));const initialMatches=proxyDestinations.filter(row=>lookupMatches(row.delivery_name,query));const matched=exact||(initialMatches.length===1?initialMatches[0]:null);if(matched){proxyDeliveryManuallyEdited=false;$('proxyDeliverySelect').value=String(matched.id);$('proxyDeliverySelect').dispatchEvent(new Event('change'))}else{$('proxyDeliverySelect').value='new';$('proxyDeliveryPhone').value='';$('proxyDeliveryAddress').value='';scheduleProxyDraftSave()}});
$('editProxyDestination')?.addEventListener('click',editSelectedProxyDestination);
$('deleteProxyDestination')?.addEventListener('click',deleteSelectedProxyDestination);
$('confirmProxyPaste')?.addEventListener('click',applyPastedOrder);
$('proxyPasteInput')?.addEventListener('input',()=>{pendingProxyPasteAnalysis=null;$('proxyPasteAnalysis').hidden=true;$('confirmProxyPaste').hidden=true});
$('proxyOrderPhoto')?.addEventListener('change',event=>{selectedProxyPhotoFiles=[...(event.target.files||[])].slice(0,5);event.target.value='';$('proxyPhotoStatus')?.classList.remove('error');renderSelectedProxyPhotos()});
$('clearProxyPhotos')?.addEventListener('click',()=>{selectedProxyPhotoFiles=[];renderSelectedProxyPhotos()});
$('confirmProxyPaste')?.addEventListener('click',()=>{if(!selectedProxyPhotoFiles.length||!window.FreeHandwritingOCR?.saveTrainingData)return;const files=[...selectedProxyPhotoFiles];setTimeout(()=>{const confirmed=[...document.querySelectorAll('.proxy-line')].map(row=>({item_number:String(row.querySelector('.proxy-item')?.value||'').trim(),qty:Math.max(1,Number(row.querySelector('.proxy-qty')?.value||1))})).filter(row=>row.item_number);if(confirmed.length)window.FreeHandwritingOCR.saveTrainingData(supabaseClient,files,confirmed,'admin').catch(error=>console.warn('학습자료 저장 생략:',error.message))},300)});
$('analyzeProxyPhoto')?.addEventListener('click',analyzeProxyOrderPhoto);
const proxyPhotoBox=document.querySelector('.proxy-photo-order');if(proxyPhotoBox&&!proxyPhotoBox.querySelector('.handwriting-learning-note'))proxyPhotoBox.insertAdjacentHTML('beforeend','<p class="handwriting-learning-note">💡 손글씨를 잘못 인식한 경우 품번·수량을 수정한 뒤 적용해주세요. 확정한 정답은 학습자료로 저장되며, 자료가 충분히 쌓인 뒤 디자인 삭스 전용 손글씨 모델 업데이트에 반영될 예정입니다.</p>');
})();

// V6.6.29: accidental duplicate paste guard (administrator proxy order)
(()=>{
  const input=document.getElementById('proxyPasteInput');
  const result=document.getElementById('proxyPasteResult');
  if(!input)return;
  const norm=v=>String(v||'').normalize('NFKC').replace(/\r\n?/g,'\n').trim();
  let lastText='',lastAt=0;
  const collapseDouble=value=>{
    const raw=String(value||'').replace(/\r\n?/g,'\n');
    const n=raw.length;
    for(let cut=Math.max(1,Math.floor(n/2)-4);cut<=Math.min(n-1,Math.floor(n/2)+4);cut++){
      if(norm(raw.slice(0,cut))&&norm(raw.slice(0,cut))===norm(raw.slice(cut)))return raw.slice(0,cut).trim();
    }
    return value;
  };
  input.addEventListener('paste',e=>{
    const text=e.clipboardData?.getData('text/plain')||'';
    const now=Date.now(), normalized=norm(text);
    if(normalized&&normalized===lastText&&now-lastAt<5000){
      e.preventDefault();
      if(result)result.textContent='같은 주문내용의 중복 붙여넣기를 막았습니다.';
      lastAt=now;
      return;
    }
    lastText=normalized;lastAt=now;
    setTimeout(()=>{
      const fixed=collapseDouble(input.value);
      if(fixed!==input.value){
        input.value=fixed;
        input.dispatchEvent(new Event('input',{bubbles:true}));
        if(result)result.textContent='두 번 붙여넣어진 동일 주문내용을 1회분으로 자동 정리했습니다.';
      }
    },0);
  },true);
})();
