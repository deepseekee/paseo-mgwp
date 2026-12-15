import {dataDir} from './config.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {chatOK,Notice} from './launcher.mjs';

const dir=()=>join(dataDir,'web-history');
const stop=message=>{throw new Notice(message);};
const fileFor=(entry,scope)=>{
  const key=JSON.stringify([entry.path.toLowerCase(),entry.id,scope]);
  return join(dir(),createHash('sha256').update(key).digest('hex')+'.json');
};
function trim(text){return text.replace(/\s+/g,' ').slice(0,92);}
export async function history(entry,pin,mode){
  const scope=mode==='shared'?'shared':pin.scope;
  const empty={url:null,rows:[]};
  let data=empty;
  const file=scope?fileFor(entry,scope):null;
  if(file){
    try{
      const value=JSON.parse(await readFile(file,'utf8'));
      if((value.url!==null&&!chatOK(value.url))||!Array.isArray(value.rows)||
        !value.rows.every(r=>chatOK(r.url)&&typeof r.text==='string'&&typeof r.model==='string'))throw new Error();
      data=value;
    }catch(e){if(e.code!=='ENOENT')stop('저장된 MGWP 대화 연결을 읽지 못했습니다.');}
  }else data=pin.local??=empty;
  async function persist(){
    if(!file)return;
    await mkdir(dir(),{recursive:true});
    const tmp=file+'.'+randomUUID()+'.tmp';
    try{
      await writeFile(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});
      await rename(tmp,file);
    }finally{await unlink(tmp).catch(()=>{});}
  }
  const chats=[...new Map(data.rows.slice().reverse().map(r=>[r.url,r])).values()].reverse();
  return {
    url:mode==='fresh'?null:data.url,
    async remember(url){
      if(!chatOK(url))return;
      if(mode!=='fresh'&&data.url!==url){data.url=url;await persist();}
    },
    async append(row){
      if(!chatOK(row.url))return;
      data.rows.unshift({url:row.url,model:row.model,text:row.text.slice(0,64000)});
      data.rows.length=Math.min(data.rows.length,30);
      await persist();
    },
    async command(text){
      const [,op,arg='']=text.match(/^!mgwp\s+(last|chats|find|pin)(?:\s+(.+))?$/i)||[];
      switch(op?.toLowerCase()){
        case 'last':{
          const n=Number(arg||1);
          const row=data.rows.filter(r=>!data.url||mode==='fresh'||r.url===data.url)[n-1];
          return row?.text||'저장된 답변이 없습니다.';
        }
        case 'find':
          if(!arg)stop('검색어를 입력하세요.');
          return data.rows.filter(r=>r.text.toLowerCase().includes(arg.toLowerCase())).slice(0,10)
            .map(r=>r.url.split('/').at(-1)+' · '+trim(r.text)).join('\n')||'일치하는 답변이 없습니다.';
        case 'chats':return chats.map((r,i)=>(i+1)+'. '+r.url.split('/').at(-1)+' · '+trim(r.text)).join('\n')||'저장된 대화가 없습니다.';
        case 'pin':{
          if(mode!=='auto')stop('대화 이어가기 모드에서만 연결할 수 있습니다.');
          const row=chats[Number(arg)-1]||chats.find(r=>r.url.endsWith('/'+arg));
          if(!row)stop('!mgwp chats 에서 대화 번호를 확인하세요.');
          data.url=row.url;
          await persist();
          return '대화를 연결했습니다. 다음 질문부터 이어갑니다.';
        }
        default:stop('지원하지 않는 MGWP 명령입니다.');
      }
    }
  };
}
