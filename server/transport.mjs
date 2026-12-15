import {pageSocket,browserSocketOK,dataDir,chromeProfile,paseoHome,withinDirectory} from './config.mjs';
import {Notice} from './launcher.mjs';
const failed=()=>new Notice('전용 Chrome과의 연결이 끊겼습니다. 전송 여부가 불확실하면 대화를 확인하세요.');
export function oneCall(address,method,params,signal,Socket=WebSocket){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const ws=new Socket(address);
    let done=false;
    const finish=result=>{
      if(done)return;done=true;
      clearTimeout(timer);signal.removeEventListener('abort',cancel);
      try{ws.close();}catch{}
      if(result&&typeof result==='object')resolve(result);else reject(failed());
    };
    const cancel=()=>finish(null),timer=setTimeout(cancel,5000);
    signal.addEventListener('abort',cancel,{once:true});
    ws.onerror=ws.onclose=cancel;
    ws.onopen=()=>{if(!done)ws.send(JSON.stringify({id:1,method,params}));};
    ws.onmessage=event=>{
      try{const m=JSON.parse(event.data);if(m.id===1)finish(m.result);}catch{cancel();}
    };
  });
}
function validBrowser(browser){
  return ['standby','visible','headless'].includes(browser?.mode)&&
    browserSocketOK(browser.address);
}
export async function backgroundTab(url,signal,browser,Socket){
  if(!validBrowser(browser)||
    url!=='https://gemini.google.com/usage'&&
    !/^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app(?:\/(?:[a-zA-Z0-9_-]{4,100})?)?$/.test(url))throw failed();
  const r=await oneCall(browser.address,'Target.createTarget',{url,background:true},signal,Socket);
  if(!/^[a-f0-9]{32}$/i.test(r.targetId))throw failed();
  return r.targetId;
}
export async function closeBackgroundTab(targetId,signal,browser,Socket){
  if(!validBrowser(browser)||typeof targetId!=='string'||!/^[a-f0-9]{32}$/i.test(targetId))throw failed();
  const r=await oneCall(browser.address,'Target.closeTarget',{targetId},signal,Socket);
  return r?.success===true;
}
import {lstat,mkdtemp,open,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,extname,isAbsolute,join,normalize,sep} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const MAX_ATTACHMENTS=5, MAX_FILE_BYTES=15*1024*1024, MAX_TOTAL_BYTES=20*1024*1024;
const imageTypes=new Map([
  ['image/png','png'],['image/jpeg','jpg'],['image/jpg','jpg'],['image/webp','webp'],['image/gif','gif']
]);
const nonempty=value=>typeof value==='string'&&value.trim().length>0;
const invalidFile=()=>new Notice('첨부 파일 정보 또는 경로가 올바르지 않습니다.');
function checkAttachmentSize(size,total){
  if(!Number.isFinite(size)||size<0)throw invalidFile();
  if(size>MAX_FILE_BYTES)throw new Notice('첨부 파일 한 개의 크기는 15MB 이하여야 합니다.');
  if(total+size>MAX_TOTAL_BYTES)throw new Notice('첨부 파일의 전체 크기는 20MB 이하여야 합니다.');
  return total+size;
}
function matchesImage(bytes,ext){
  const starts=(value,offset=0)=>bytes.subarray(offset,offset+value.length).equals(Buffer.from(value,'latin1'));
  switch(ext){
    case 'png':return starts('\x89PNG\r\n\x1a\n');
    case 'jpg':return starts('\xff\xd8\xff');
    case 'gif':return starts('GIF87a')||starts('GIF89a');
    case 'webp':return starts('RIFF')&&starts('WEBP',8);
    default:return false;
  }
}
function parseImage(part,n){
  const mimeType=part.mimeType,ext=imageTypes.get(mimeType);
  if(!ext)throw new Notice('지원하지 않는 이미지 형식입니다.');
  const source=part.data??part.base64;
  const invalid=()=>new Notice('이미지 데이터 또는 형식이 올바르지 않습니다.');
  if(typeof source!=='string')throw invalid();
  const prefix=/^data:([^;,]+);base64,/i.exec(source);
  if(prefix&&imageTypes.get(prefix[1].toLowerCase())!==ext)throw invalid();
  const data=source.slice(prefix?.[0].length??0);
  // Buffer.from alone silently ignores invalid characters and malformed padding.
  if(data.length>4*Math.ceil(MAX_FILE_BYTES/3))throw new Notice('이미지 크기는 15MB 이하여야 합니다.');
  if(!data||data.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))throw invalid();
  const bytes=Buffer.from(data,'base64');
  if(!bytes.length||!matchesImage(bytes,ext)||bytes.toString('base64')!==data)throw invalid();
  return {kind:'image',mimeType,ext,fileName:'image-'+n+'.'+ext,bytes};
}
function reviewBlock(part){
  const lines=['### Review', [part.cwd,part.mode].filter(Boolean).join(' · ')];
  for(const comment of part.comments??[]){
    const location=[comment.filePath,comment.lineNumber,comment.side].filter(x=>x!=null).join(':');
    lines.push('- '+location+' '+(comment.context?.hunkHeader??''), '  '+comment.body);
  }
  return lines.join('\n');
}
function referenceBlock(part){
  const heading=[part.type,part.forge,'#'+part.number,part.title,part.url&&'('+part.url+')'].filter(Boolean).join(' ');
  const refs=[part.headRefName??part.headRef??part.sourceBranch,part.baseRefName??part.baseRef??part.targetBranch];
  return ['### '+heading,refs.filter(Boolean).join(' → '),part.body].filter(Boolean).join('\n');
}
export function parsePromptContent(content){
  if(!Array.isArray(content))throw invalidFile();
  const plainTexts=[],displayParts=[],inlineBlocks=[],rawAttachments=[];
  let total=0,images=0;
  for(const part of content){
    switch(part?.type){
      case 'text':{
        if(typeof part.text!=='string')throw new Notice('요청 텍스트가 올바르지 않습니다.');
        const resource=part.externalResource;
        if(part.title||part.contextKind||resource){
          const label=[part.title,part.contextKind,typeof resource==='string'?resource:resource?.identifier??resource?.id,resource?.url]
            .filter(Boolean).join(' · ')||'Context';
          inlineBlocks.push('### '+label+'\n'+part.text);
          displayParts.push('['+label+']');
        }else{
          plainTexts.push(part.text);
          displayParts.push(part.text);
        }
        break;
      }
      case 'image':
      case 'uploaded_file':{
        if(rawAttachments.length>=MAX_ATTACHMENTS)throw new Notice('첨부 파일은 최대 5개까지 가능합니다.');
        if(part.type==='image'){
          const image=parseImage(part,++images);
          total=checkAttachmentSize(image.bytes.length,total);
          rawAttachments.push(image);
          displayParts.push('[이미지: '+image.fileName+']');
        }else{
          const {id,fileName,mimeType,size,path}=part;
          if(![path,fileName,mimeType].every(nonempty))throw invalidFile();
          total=checkAttachmentSize(size,total);
          rawAttachments.push({kind:'uploaded_file',id,fileName,mimeType,size,path});
          displayParts.push('[파일: '+fileName+']');
        }
        break;
      }
      case 'review':
        inlineBlocks.push(reviewBlock(part));
        displayParts.push('[Review]');
        break;
      case 'github_pr':
      case 'github_issue':
      case 'forge_change_request':
      case 'forge_issue':
        inlineBlocks.push(referenceBlock(part));
        displayParts.push('['+part.type+' #'+part.number+' '+part.title+']');
        break;
      default:throw new Notice('지원하지 않는 첨부 형식입니다: '+String(part?.type||'unknown'));
    }
  }
  return {text:plainTexts.join('\n').trim(),displayText:displayParts.join('\n').trim(),inlineBlocks,rawAttachments};
}

const windows=process.platform==='win32';
const controls=/[\x00-\x1f\x7f-\x9f]/;
const protectedName=/^(?:allowlist\.toml|secret\.key|current-mcp-url\.txt|\.runtime|\.env(?:\..*)?|id_(?:rsa|ed25519|ecdsa|dsa).*|.*\.(?:pem|p12|pfx|key)|credentials\.json|secrets\.json)$/i;
const protectedDir=/^\.(?:ssh|aws|gnupg|kube|paseo|codex|gemini|git|runtime)$/i;
const deviceName=/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
function checkedPath(path){
  if(!nonempty(path)||controls.test(path)||!isAbsolute(path))throw invalidFile();
  if(windows){
    path=path.replace(/^\\\\\?\\/,'');
    if(!/^[a-z]:[\\/]/i.test(path)||path.slice(2).includes(':'))throw invalidFile();
  }
  const normalized=normalize(path);
  const parts=normalized.split(sep);
  if(windows&&parts.some(p=>/[. ]$/.test(p)||deviceName.test(p)))throw invalidFile();
  if([dataDir,chromeProfile,paseoHome].some(dir=>withinDirectory(dir,normalized))||
      parts.some(p=>protectedDir.test(p))||protectedName.test(basename(normalized)))
    throw new Notice('보호된 파일 또는 디렉터리는 첨부할 수 없습니다.');
  return windows?normalized.toLowerCase():normalized;
}
async function readUpload(item,total,signal){
  const path=item.path,expected=checkedPath(path);
  const st=await lstat(path);
  if(st.isSymbolicLink()||!st.isFile()||!st.size)throw invalidFile();
  checkAttachmentSize(st.size,total);
  const realPath=await realpath(path);
  if(checkedPath(realPath)!==expected)throw invalidFile();
  signal?.throwIfAborted?.();
  const file=await open(realPath,'r');
  try{
    // Check the opened file as well, then bound the read even if the file grows.
    const current=await file.stat();
    if(!current.isFile()||st.dev!==current.dev||st.ino!==current.ino||st.size!==current.size)throw invalidFile();
    const bytes=Buffer.alloc(st.size+1);
    let length=0;
    while(length<bytes.length){
      signal?.throwIfAborted?.();
      const {bytesRead}=await file.read(bytes,length,bytes.length-length);
      if(!bytesRead)break;
      length+=bytesRead;
    }
    if(length!==st.size)throw invalidFile();
    return bytes.subarray(0,length);
  }finally{await file.close();}
}
function attachmentName(name,used){
  if(!nonempty(name))throw invalidFile();
  let leaf=name.split(/[\\/]/).at(-1).replace(/[\x00-\x1f\x7f-\x9f<>:"|?*\u202a-\u202e\u2066-\u2069]/g,'_')
    .trim().replace(/[. ]+$/,'');
  if(protectedName.test(leaf))throw new Notice('보호된 파일은 첨부할 수 없습니다.');
  if(!leaf)leaf='attachment';
  if(deviceName.test(leaf))leaf='_'+leaf;
  const ext=extname(leaf).slice(0,20);
  const stem=Array.from(leaf.slice(0,leaf.length-extname(leaf).length)).slice(0,55).join('');
  let safe=stem+ext;
  for(let i=2;used.has(safe.toLowerCase());i++)safe=stem+'-'+i+ext;
  used.add(safe.toLowerCase());
  return safe;
}
const textTypes=new Set(['application/json','application/xml','application/javascript','application/typescript','application/x-yaml']);
const codeExt=/^\.(?:txt|md|json|js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|c|cpp|h|hpp|cs|rb|php|sh|ps1|sql|css|scss|html|xml|yaml|yml|toml|ini|csv|tsv|log|diff|patch|vue|svelte)$/i;
function inlineText(bytes,type,name){
  if(!(type.startsWith('text/')||textTypes.has(type)||codeExt.test(extname(name)))||bytes.includes(0))return;
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch{return undefined;} // Preserve non-UTF-8 files intact for native upload.
}

export async function resolveAttachments(rawAttachments,cwd,signal,opts={}){
  signal?.throwIfAborted?.();
  const inlineFiles=[],nativeFiles=[],used=new Set();
  if(!rawAttachments?.length)return {inlineFiles,nativeFiles,cleanup:async()=>{}};
  if(rawAttachments.length>MAX_ATTACHMENTS)throw new Notice('첨부 파일은 최대 5개까지 가능합니다.');
  const {inlineBudgetBytes=24000,maxInlineFileBytes=32768}=opts;
  let remaining=inlineBudgetBytes,total=0,stageDir,removal;
  const cleanup=async()=>{
    if(stageDir)await (removal??=rm(stageDir,{recursive:true,force:true,maxRetries:3}));
  };
  try{
    for(const item of rawAttachments){
      signal?.throwIfAborted?.();
      const fileName=attachmentName(item.fileName,used),{mimeType}=item;
      if(!nonempty(mimeType))throw invalidFile();
      const type=mimeType.split(';')[0].trim().toLowerCase();
      let bytes;
      if(item.kind==='image'){
        bytes=item.bytes;
        if(!Buffer.isBuffer(bytes)||!matchesImage(bytes,imageTypes.get(type)))throw invalidFile();
      }else if(item.kind==='uploaded_file'){
        bytes=await readUpload(item,total,signal);
      }else throw invalidFile();
      signal?.throwIfAborted?.();
      if(!bytes.length)throw invalidFile();
      total=checkAttachmentSize(bytes.length,total);
      if(item.kind==='uploaded_file'&&bytes.length<=maxInlineFileBytes&&bytes.length<=remaining){
        const content=inlineText(bytes,type,fileName);
        if(content!==undefined){
          inlineFiles.push({fileName,content,size:bytes.length});
          remaining-=bytes.length;
          continue;
        }
      }
      stageDir??=await mkdtemp(join(tmpdir(),'paseo-mgwp-attach-'));
      const path=join(stageDir,fileName);
      await writeFile(path,bytes,{flag:'wx',mode:0o600,signal});
      nativeFiles.push({path,fileName,mimeType,isImage:type.startsWith('image/'),size:bytes.length});
    }
    signal?.throwIfAborted?.();
    return {inlineFiles,nativeFiles,cleanup};
  }catch(error){
    await cleanup();
    signal?.throwIfAborted?.();
    if(error instanceof Notice)throw error;
    throw new Notice('첨부 파일을 안전하게 읽거나 준비할 수 없습니다.');
  }
}

// These page functions receive only the expected URL and fixed operation flags.
// Neither paths nor prompt content are evaluated as JavaScript.
export function attachmentState(url,before){
  const blocked=reason=>({ok:false,reason});
  if(location.href!==url)return blocked('대화 주소가 변경되었습니다.');
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';
  const all=(root,selector)=>[...root.querySelectorAll(selector)].filter(visible);
  const inputs='input-area-v2,input-area,chat-input,[data-test-id="input-area"],[data-test-id="chat-input"]';
  const editors=all(document,'[contenteditable="true"],[contenteditable="plaintext-only"],[contenteditable=""],textarea')
    .filter(e=>e.closest(inputs+',rich-textarea')&&!e.closest('user-query,model-response,nav,[role="dialog"]')&&!e.matches('.ql-clipboard'));
  const editor=editors.find(e=>!editors.some(other=>other!==e&&e.contains(other)));
  if(!editor||editors.some(e=>!e.contains(editor)))return blocked('입력창을 확인할 수 없습니다.');
  const area=editor.closest(inputs)??editor.closest('rich-textarea').parentElement;
  const previews='uploader-file-preview,.file-preview-chip,gem-media-attachment,[data-test-id*="file-preview"],[data-test-id*="image-preview"],file-preview,image-preview,attachment-preview,uploaded-file,uploaded-image,.file-preview,.image-preview,.attachment-preview,[data-test-id="attachment-preview"]';
  // A preview can contain a thumbnail that also matches a preview selector.
  const nodes=all(area,previews);
  const count=nodes.filter(e=>!nodes.some(parent=>parent!==e&&parent.contains(e))).length;
  if(before){
    const buttons=all(document,'button,[role="button"]');
    const label=b=>(b.getAttribute('aria-label')||b.title||b.innerText||'').trim();
    // Gemini keeps the disabled decision buttons in completed turns.
    if(buttons.some(b=>!b.disabled&&b.getAttribute('aria-disabled')!=='true'&&
      /^(allow\b.*|deny|decline|don['’]t allow|(?:이번만 |한 번 |이번 대화에서 )?허용|거부|거절|허용 안 ?함)$/i.test(label(b))))
      return blocked('승인 요청이 열려 있습니다.');
    if(all(document,'[role="dialog"],[aria-modal="true"],dialog[open]').length)return blocked('대화 상자가 열려 있습니다.');
    // A sidebar title or unrelated control can also start with "Stop".
    if(buttons.some(b=>!b.closest('[hidden],[inert],[aria-hidden=true],nav,aside,user-query,model-response,message-content,.markdown')&&
      !b.disabled&&b.getAttribute('aria-disabled')!=='true'&&
      (!b.checkVisibility||b.checkVisibility({opacityProperty:true,visibilityProperty:true}))&&
      (b.matches('[data-test-id=stop-button],.stop-button')||
       /^(?:stop(?: response| generating(?: response)?| generation)?|(?:응답 |생성 |답변 생성 )?중지)(?:\s*\(esc\))?$/i.test(label(b)))))
      return blocked('응답 생성 중입니다.');
    if(document.querySelector('[data-paseo-relay]'))return blocked('이전 전송이 진행 중입니다.');
    const draft=(editor.value??editor.innerText??editor.textContent??'').trim();
    if(draft)return blocked('입력창에 작성 중인 내용이 있습니다.');
    return {ok:true,previewsBefore:count};
  }
  const alerts=all(document,'[role="alert"],.toast,mat-snack-bar-container,.mat-mdc-snack-bar-container,[data-test-id="upload-error"],.upload-error');
  if(alerts.some(e=>e.matches('[role="alert"],.upload-error,[data-test-id="upload-error"]')||
    /fail|error|unable|cannot|couldn.t|too large|unsupported|실패|오류|지원하지|초과|할 수 없/i.test(e.innerText)))
    return blocked('업로드 오류');
  const loadingCount=all(area,'[role="progressbar"],mat-progress-spinner,mat-spinner,[aria-busy="true"],.upload-progress').length;
  return {ok:true,previewsNow:count,loadingCount};
}
function findUploadInput(url,isImage){
  if(location.href!==url)throw Error('changed');
  const inputs=[...document.querySelectorAll(':is(input-area-v2,input-area,chat-input,uploader,images-files-uploader) input[type="file"]')]
    .filter(e=>!e.disabled);
  const accepts=e=>(e.accept||'').trim().toLowerCase();
  if(isImage)return inputs.find(e=>accepts(e).includes('image/'))??
    inputs.find(e=>!accepts(e))??(inputs.length===1?inputs[0]:null);
  const docs=inputs.filter(e=>!accepts(e)||accepts(e).split(',').some(t=>t.trim()&&!t.trim().startsWith('image/')));
  return docs.find(e=>/\.(?:pdf|txt|doc)/.test(accepts(e)))??docs[0]??null;
}
function clickLocalUpload(url){
  if(location.href!==url)return false;
  const button=document.querySelector('button[data-test-id="local-images-files-uploader-button"], button[aria-label*="Upload"], button[aria-label*="Add files"]');
  if(!button||button.disabled)return false;
  button.click();
  return true;
}
const uploadFailed=()=>new Notice('첨부 파일 업로드를 확인하지 못했습니다. 본 질문은 전송하지 않았습니다.');

function uploadConnection(ws,signal){
  let seq=0,closed=false;
  const pending=new Map();
  const fail=()=>{for(const finish of pending.values())finish(null);};
  const wait=(key,ms)=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>finish(null),ms);
    function finish(result){
      clearTimeout(timer);
      pending.delete(key);
      if(result==null)reject(signal?.aborted?signal.reason:uploadFailed());
      else resolve(result);
    }
    pending.set(key,finish);
  });
  const opened=wait('open',5000);
  ws.onopen=()=>pending.get('open')?.(true);
  ws.onerror=ws.onclose=()=>{closed=true;fail();};
  ws.onmessage=event=>{
    let message;
    try{message=JSON.parse(event.data);}catch{fail();return;}
    if(message.method==='Page.fileChooserOpened')pending.get('chooser')?.(message.params);
    else pending.get(message.id)?.(message.error?null:message.result);
  };
  signal?.addEventListener('abort',fail,{once:true});
  async function call(method,params={},ms=5000,teardown=false){
    if(!teardown)signal?.throwIfAborted?.();
    if(closed||ms<=0)throw uploadFailed();
    const id=++seq,result=wait(id,ms);
    try{ws.send(JSON.stringify({id,method,params}));}catch{pending.get(id)?.(null);}
    return result;
  }
  const restore=(method,params)=>call(method,params,1000,true).catch(()=>{});
  return {opened,call,restore,waitForChooser:()=>wait('chooser',4000),close(){
    signal?.removeEventListener('abort',fail);
    fail();
    try{ws.close();}catch{}
  }};
}

export async function attachFilesToPage(page,nativeFiles,url,signal,io={}){
  signal?.throwIfAborted?.();
  if(typeof page?.id!=='string'||!/^[a-f0-9]{32}$/i.test(page.id)||!Array.isArray(nativeFiles)||!nativeFiles.length)
    throw uploadFailed();
  const Socket=io.Socket??WebSocket;
  const connection=uploadConnection(new Socket(pageSocket+page.id),signal);
  const {call,restore}=connection;
  async function evaluate(fn,flag,returnByValue=true,ms){
    const expression='('+fn.toString()+')('+JSON.stringify(url)+','+JSON.stringify(flag)+')';
    const response=await call('Runtime.evaluate',{expression,returnByValue},ms);
    if(response.exceptionDetails||!response.result)throw uploadFailed();
    return returnByValue?response.result.value:response.result;
  }
  async function uploadGroup(group,isImage){
    if(!group.length)return;
    const files=group.map(f=>f.path);
    const setFiles=backendNodeId=>{
      if(!Number.isSafeInteger(backendNodeId)||backendNodeId<=0)throw uploadFailed();
      return call('DOM.setFileInputFiles',{backendNodeId,files});
    };
    const {objectId}=await evaluate(findUploadInput,isImage,false);
    if(objectId){
      try{
        const {node}=await call('DOM.describeNode',{objectId});
        await setFiles(node?.backendNodeId);
      }finally{await restore('Runtime.releaseObject',{objectId});}
      return;
    }
    await call('Page.enable');
    try{
      await call('Page.setInterceptFileChooserDialog',{enabled:true});
      // The chooser event can arrive before the click response.
      const [chooser,clicked]=await Promise.all([connection.waitForChooser(),evaluate(clickLocalUpload,null,true,4000)]);
      if(!clicked)throw uploadFailed();
      await setFiles(chooser.backendNodeId);
    }finally{await restore('Page.setInterceptFileChooserDialog',{enabled:false});}
  }
  try{
    await connection.opened;
    await call('Emulation.setFocusEmulationEnabled',{enabled:true});
    const before=await evaluate(attachmentState,true);
    if(before?.ok===false)throw new Notice('첨부 파일을 업로드할 수 없습니다. '+before.reason);
    if(before?.ok!==true||!Number.isSafeInteger(before.previewsBefore)||before.previewsBefore<0)throw uploadFailed();
    await uploadGroup(nativeFiles.filter(f=>f.isImage),true);
    await uploadGroup(nativeFiles.filter(f=>!f.isImage),false);
    const required=before.previewsBefore+nativeFiles.length;
    const pause=io.pause??sleep,pollMs=io.pollMs??250,timeoutMs=io.timeoutMs??30000;
    const deadline=Date.now()+timeoutMs;
    let settled=false;
    while(Date.now()<deadline){
      const state=await evaluate(attachmentState,false,true,deadline-Date.now());
      if(state?.ok!==true||!Number.isSafeInteger(state.previewsNow)||!Number.isSafeInteger(state.loadingCount))throw uploadFailed();
      const ready=state.previewsNow>=required&&state.loadingCount===0;
      if(ready&&settled&&Date.now()<=deadline)return;
      settled=ready;
      await pause(Math.min(pollMs,Math.max(0,deadline-Date.now())),undefined,{signal});
    }
    throw uploadFailed();
  }finally{
    await restore('Emulation.setFocusEmulationEnabled',{enabled:false});
    connection.close();
  }
}
