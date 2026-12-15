import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {port,endpointPath} from './mcp-config.mjs';
import {mcpFile,maxMcpChanges,maxMcpBytes} from './workspace.mjs';
import {Notice} from './launcher.mjs';

const active=new Map();
const line={type:'integer',minimum:1,maximum:262144};
const definitions=[
  ['list_project','list','List only immediate children of a directory. Directories end in /. Results may be truncated.',{}],
  ['read_file','read','Read up to 150 numbered lines of a UTF-8 text file (256 KiB max). If more lines remain, resume after the last returned line. Each line is clipped at 1200 characters and secrets are redacted.',{
    start:{...line,description:'First line, inclusive. Defaults to 1.'},
    end:{...line,description:'Last line, inclusive. Must be at least start. Defaults to end of file.'}
  }],
  ['search_project','search','Search a file or directory recursively for case-sensitive literal text. Returns matching paths, line numbers and snippets. Narrow the path if truncated.',{
    query:{type:'string',minLength:1,maxLength:96,description:'Nonblank, single-line literal. No control characters or regex interpretation.'}
  }],
  ['create_file','create','Request Paseo approval to create a new UTF-8 text file. No overwrite or directory creation. Keep the encoded change within 64 KiB.',{
    content:{type:'string',description:'Complete contents including whitespace and line breaks. Empty text creates an empty file.'}
  }],
  ['edit_file','edit','Read the file first. Request Paseo approval for one exact replacement. Keep the encoded change within 64 KiB and the resulting file within 256 KiB.',{
    before:{type:'string',minLength:1,description:'Exact text occurring once, including spacing and indentation. Include context to disambiguate. Omit line numbers.'},
    after:{type:'string',description:'Replacement text including indentation. Must differ from before. Use an empty string to delete the match.'}
  }]
];
const paths={
  list:'Directory to list, or "." for the project root.',
  search:'File or directory to search, or "." for the project root.',
  read:'Existing text file to read.',
  create:'New text file in an existing directory.',
  edit:'Existing text file to edit.'
};
const tools=definitions.map(([name,op,description,fields])=>{
  const readOnlyHint=!['create','edit'].includes(op);
  const properties={workspace:{type:'string',minLength:1,description:'Use only the temporary workspace ID in the current MGWP message. Never reuse an earlier ID.'},
    path:{type:'string',minLength:1,maxLength:240,description:paths[op]+' Use a project-relative path with forward slashes.'},...fields};
  return {name,description,inputSchema:{type:'object',properties,additionalProperties:false,
    required:Object.keys(properties).filter(k=>k!=='start'&&k!=='end')},
    annotations:{readOnlyHint,destructiveHint:!readOnlyHint,openWorldHint:false}};
});
const result=(text,isError=false)=>({content:[{type:'text',text}],isError});

// Probe the live loopback listener without opening a workspace or calling a tool.
export async function checkMcp(signal){
  try{
    const response=await fetch('http://127.0.0.1:'+port+await endpointPath(),{
      method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
      signal:AbortSignal.any([signal,AbortSignal.timeout(2500)]),
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})
    });
    const data=await response.json();
    if(response.ok&&data.jsonrpc==='2.0'&&data.id===1&&Array.isArray(data.result?.tools))
      return tools.every(t=>data.result.tools.some(row=>row.name===t.name))?'ready':'missing';
  }catch{signal.throwIfAborted();}
  return 'offline';
}

function writeResult(data,path,index){
  const {note,saved=[],error,failedIndex}=data;
  if(saved.includes(path))return result(JSON.stringify({note,saved:[path]}));
  const reason=failedIndex===undefined||index===failedIndex?error:
    'Skipped because another file in the approval group failed. Do not retry automatically.';
  return result(JSON.stringify({note,saved:[],error:reason||'Save not confirmed. Check file state before continuing.'}),true);
}

function canJoin(group,action){
  if(!group||group.length>=maxMcpChanges||typeof action.path!=='string')return false;
  if(group.some(({action:a})=>typeof a.path!=='string'||a.path.toLowerCase()===action.path.toLowerCase()))return false;
  const actions=[...group.map(row=>row.action),action];
  return Buffer.byteLength(JSON.stringify({nonce:'',actions}))<=maxMcpBytes;
}

export async function openWorkspace(proof,session){
  await startMcp();
  const key=randomUUID(),controller=new AbortController();
  const signal=AbortSignal.any([session.req.signal,controller.signal]);
  signal.throwIfAborted();
  let tail=Promise.resolve(),remaining=64,pending;
  const writes=new Set();

  async function run(group,writing){
    const bounded=AbortSignal.any([signal,...group.flatMap(row=>[row.connection,row.expiry])]);
    const trace=stage=>group.forEach(row=>row.trace(stage));
    const actions=group.map(row=>row.action);
    const [action]=actions;
    let approval,requested=false,approved=false;
    try{
      bounded.throwIfAborted();
      trace(group.length>1?'batch_'+group.length:'started');
      const onDisplay=()=>{
        trace('approval');
        return approval=AbortSignal.timeout(45000);
      };
      const req={...session.req,ask:async(request,options)=>{
        bounded.throwIfAborted();
        requested=true;
        trace('approval_queued');
        // The provider can queue this behind a Gemini web consent card.
        const approvalSignal=session.req.ask.queuesApprovals?bounded:AbortSignal.any([bounded,onDisplay()]);
        const answer=await session.req.ask(request,{...options,approvalSignal,onDisplay});
        bounded.throwIfAborted();
        approval?.throwIfAborted();
        approved=answer===true;
        trace(approved?'allowed':'denied');
        return answer;
      }};
      const text=await mcpFile(actions.length===1?action:actions,proof,bounded,{...session,req});
      bounded.throwIfAborted();
      const data=JSON.parse(text);
      // Validation can skip valid siblings. Release only known preflight failures,
      // never a refusal, interrupted request or potentially committed change.
      if(writing&&!requested&&data.error&&Array.isArray(data.saved)&&!data.saved.length)
        for(const row of group)writes.delete(row.writeId);
      if(actions.length>1)return actions.map(({path},i)=>writeResult(data,path,i));
      const failed=!!data.error||!!data.results?.some(row=>row.error);
      if(!writing&&!failed&&data.results?.length===1){
        data.results[0].path=action.path;
        return [result(JSON.stringify(data))];
      }
      return [result(text,failed)];
    }catch(e){
      const reason=group.some(row=>row.connection.aborted)?'disconnected':signal.aborted?'cancelled':
        bounded.aborted?'timeout':approval?.aborted&&e===approval.reason?'approval_timeout':'refused';
      trace(reason);
      if(writing&&(e instanceof Notice||bounded.aborted||reason==='approval_timeout'))controller.abort();
      if(reason==='approval_timeout')session.req.notify?.('MCP 파일 변경 승인 시간이 만료되어 변경을 취소했습니다. (45초)');
      if(reason==='timeout'&&writing)session.req.notify?.('MCP 요청 제한 시간(대기 포함 55초)이 지났습니다. 파일 상태를 확인하세요.');
      const message=approved?'Interrupted after approval. Check file state. Do not retry automatically.':
        reason==='approval_timeout'?'Approval expired. No changes approved. Do not retry.':
        reason==='timeout'?'Request expired including queue time. Do not retry changes automatically.':
        reason==='disconnected'?'Connection closed during the request. Do not retry changes automatically.':
        'Request refused or interrupted. Do not retry changes automatically.';
      return group.map(()=>result(message,true));
    }
  }

  active.set(key,(name,args,connection)=>{
    session.mcpCalled=true;
    session.mcpCalls=(session.mcpCalls||0)+1;
    const spec=definitions.find(row=>row[0]===name);
    if(!spec||--remaining<0)return result('Unknown tool or workspace call limit reached.',true);
    const [,op]=spec;
    const writing=['create','edit'].includes(op);
    if(writing&&!session.coding)return result('Read-only workspace.',true);
    const action={...args,op};
    const trace=stage=>session.trace?.('mcp.'+op+'.'+stage);
    trace('received');
    const writeId=writing&&JSON.stringify([op,args.path,args.content,args.before,args.after]);
    if(writing){
      if(writes.has(writeId)){
        trace('duplicate');
        return result('Duplicate change. Read current contents first.',true);
      }
      writes.add(writeId);
    }
    // Only adjacent writes received during the same short window can share consent.
    // Every connection and its original 55s deadline remain binding for the group.
    if(!writing||!canJoin(pending?.group,action)){
      const group=[];
      const ready=writing?new Promise(resolve=>setTimeout(()=>{
        if(pending?.group===group)pending=null;
        resolve();
      },120)):Promise.resolve();
      const execute=async()=>{await ready;return run(group,writing);};
      tail=tail.then(execute,execute);
      pending={group,response:tail};
    }
    const {group,response}=pending;
    if(!writing)pending=null;
    const index=group.push({action,writeId,connection,expiry:AbortSignal.timeout(55000),trace})-1;
    return response.then(rows=>{
      const reply=rows[index];
      if(!writing&&!reply.isError)session.mcpReads=(session.mcpReads||0)+1;
      trace(reply.isError?'error':'ok');
      return reply;
    });
  });
  return {key,async close(){
    active.delete(key);
    controller.abort();
    await tail;
  }};
}

const versions=['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
async function handle(path,req,res){
  const reply=(code,value)=>{if(!res.destroyed)res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(value));};
  if(req.url!==path||req.headers.origin)return reply(404);
  if(req.method!=='POST'){res.setHeader('Allow','POST');return reply(405);}
  if(!/^application\/json\b/i.test(req.headers['content-type']||''))return reply(415);
  const abort=new AbortController();
  res.once('close',()=>abort.abort());
  let id=null;
  const error=(code,message,status=200)=>reply(status,{jsonrpc:'2.0',id,error:{code,message}});
  try{
    const chunks=[];
    let size=0;
    for await(const chunk of req){
      // Allow space for the JSON-RPC envelope and workspace ID.
      if((size+=chunk.length)>maxMcpBytes+4096)return reply(413);
      chunks.push(chunk);
    }
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(body?.jsonrpc!=='2.0'||typeof body.method!=='string')return error(-32600,'Invalid request',400);
    if(body.id===undefined&&body.method.startsWith('notifications/'))return reply(202);
    if(!['string','number'].includes(typeof body.id))return error(-32600,'Invalid id',400);
    id=body.id;
    const ok=result=>reply(200,{jsonrpc:'2.0',id,result});
    const p=body.params;
    switch(body.method){
      case 'initialize':return ok({protocolVersion:versions.includes(p?.protocolVersion)?p.protocolVersion:versions[0],
        capabilities:{tools:{}},serverInfo:{name:'MGWP',version:'0.1.0'}});
      case 'ping':return ok({});
      case 'tools/list':return ok({tools});
      case 'tools/call':{
        const {workspace,...args}=p?.arguments??{};
        const call=active.get(workspace);
        if(!call)return ok(result('No active workspace. Use the ID from the current turn only.',true));
        return ok(await call(p.name,args,abort.signal));
      }
      default:return error(-32601,'Method not found');
    }
  }catch{return error(-32700,'Invalid request',400);}
}

let listener;
export function startMcp(){
  return listener??=endpointPath().then(path=>new Promise((resolve,reject)=>{
    const server=createServer({requestTimeout:15000,headersTimeout:10000},(req,res)=>{
      handle(path,req,res).catch(()=>res.destroy());
    });
    server.on('error',reject);
    server.listen(port,'127.0.0.1',()=>{
      server.unref();
      resolve('MGWP MCP · 127.0.0.1:'+port+' · MGWP-Install.cmd → 관리 → MCP 연결 설정에서 주소를 확인하세요.');
    });
  })).catch(()=>{
    listener=undefined;
    throw new Notice('MGWP MCP를 시작하지 못했습니다. 포트와 연결 키 파일을 확인하세요.');
  });
}
