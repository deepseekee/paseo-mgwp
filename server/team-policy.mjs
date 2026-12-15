import { createHash } from 'node:crypto';
import { Notice } from './launcher.mjs';

export const permissionModes=[
  {id:'auto',label:'승인 후 위임',description:'파일 변경과 명령 실행, 하위 작업 위임을 각각 승인받습니다.',icon:'Shield',permissionTier:'moderate',colorTier:'moderate',isUnattended:false},
  {id:'auto-delegate',label:'자동 위임',description:'첫 위임은 승인합니다. 지원 프로필에서 추가 허용 시 같은 범위로 30분간 최대 3건을 자동 위임합니다. 직접 수정과 명령 실행은 별도 승인합니다.',icon:'ShieldAlert',permissionTier:'dangerous',colorTier:'dangerous',isUnattended:true},
  {id:'read-only',label:'읽기 전용',description:'분석과 상태 확인만 하고 하위 에이전트는 실행하지 않습니다.',icon:'ShieldEllipsis',permissionTier:'safe',colorTier:'safe',isUnattended:false}
];
export const conversationControl={
  type:'select',key:'conversation',label:'Gemini 대화',icon:'MessageSquare',defaultValue:'auto',
  description:'Gemini 웹 대화를 이어가는 방식을 선택합니다.',
  choices:[
    {value:'auto',label:'대화 이어가기',description:'같은 에이전트의 확인된 대화를 이어갑니다.'},
    {value:'fresh',label:'항상 새 대화',description:'요청마다 새 대화를 준비합니다.'},
    {value:'shared',label:'대화 공유',description:'같은 프로젝트의 다른 MGWP 에이전트와 공유할 수 있습니다.'}
  ]
};
// Expose only the 3 clean permission modes in catalogModes. Legacy "fresh" and
// "shared" mode IDs from older profiles are silently translated on open in policyOptions.
export const catalogModes=permissionModes;
const validChat=value=>conversationControl.choices.some(c=>c.value===value);

// In 0.5.0 the mode field contained the chat policy. Never interpret the old
// "auto" as a grant. Legacy profiles need no configuration file edits.
export function policyOptions(config,previous){
  const legacy=config.mode==='shared'||config.mode==='fresh';
  let mode=legacy?(previous?.mode??'auto'):config.mode;
  if(mode===undefined)mode=previous?.mode;
  mode??='auto';
  const changes={...config.settings,...config.providerOptions};
  if(previous&&Object.keys(changes).some(key=>key!=='conversation'))
    throw new Notice('지원하지 않는 MGWP 설정입니다.');
  const conversation=Object.hasOwn(changes,'conversation')?changes.conversation??'auto':
    legacy?config.mode:previous?.providerOptions?.conversation??'auto';
  if(!permissionModes.some(m=>m.id===mode)||!validChat(conversation))
    throw new Notice('지원하지 않는 권한 모드 또는 Gemini 대화 설정입니다.');
  return {mode,controls:[conversationControl],providerOptions:{conversation}};
}

export function digest(value){
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Role descriptions are not part of the child's launch settings.
// Keep hashes for existing sessions valid while reapplying current role restrictions.
export function launchDigest({notes,...settings}){
  return digest(settings);
}

export const validProfileName=name=>typeof name==='string'&&name.length>0&&name===name.trim()&&
  [...name].length<=128&&!/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(name);
export const childProvider=id=>typeof id==='string'&&/^[a-z0-9][\w.-]{0,127}$/i.test(id)&&
  !/^(?:paseo-)?mgwp$/i.test(id);

// Names and notes can narrow the scope of a profile, never grant permissions.
export function readOnlyProfile(profile){
  return !!profile&&(
    /^(?:read[-_ ]?only|plan(?:ning)?|review(?:er)?|ask|view)$/i.test(profile.modeId)||
    /리뷰|검토|읽기\s*전용|(?:^|[\W_])(?:read[-_ ]?only|review(?:er)?|audit)(?:$|[\W_])/iu.test(profile.name)||
    /읽기\s*전용|(?:변경|수정)\s*금지|검토\s*전용|리뷰\s*전용|read[- ]?only|review[- ]?only|no (?:edits|writes|changes)/i.test(profile.notes||''));
}

const allowance=3;
const lifetime=30*60*1000;
export function canOfferGrant(request,profiles){
  return request.access==='auto-delegate'&&request.explicitUser===true&&
    !request.worker&&request.mode!=='shared'&&profiles.every(p=>childProvider(p?.provider)&&p.model&&p.modeId==='auto-review');
}

export function grantState(now=Date.now){
  let grant,version=0;
  function clear(){if(grant)version++;grant=undefined;}
  function revision(){
    if(grant&&now()>=grant.until)clear();
    return version;
  }
  function describe(){
    if(grant&&now()>=grant.until)clear();
    if(!grant)return '자동 위임 사전 허용 없음';
    const scopes=grant.scopes.map(s=>s.name+' ('+(s.files.join(', ')||'수정 금지 지시')+')');
    return '자동 위임 허용 · '+scopes.join(' / ')+' · '+grant.left+'건 남음 · '+
      Math.ceil((grant.until-now())/60000)+'분 이내 · 해제는 `!mgwp revoke`';
  }
  function remember(proof,profiles,actions){
    version++;
    grant={project:digest(proof),until:now()+lifetime,left:allowance,
      scopes:profiles.map((p,i)=>({profile:digest(p),name:p.name,files:[...actions[i].ownedFiles]}))};
  }
  function consume(proof,profiles,actions){
    if(!grant||now()>=grant.until||grant.project!==digest(proof)){clear();return false;}
    if(grant.left<actions.length||!profiles.every((p,i)=>grant.scopes.some(s=>
      s.profile===digest(p)&&actions[i].ownedFiles.every(f=>s.files.includes(f)))))return false;
    grant.left-=actions.length;
    if(!grant.left)clear();
    return true;
  }
  return {clear,describe,remember,consume,revision};
}
