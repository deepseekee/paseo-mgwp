import {randomBytes} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {dataDir,cdpPort} from './config.mjs';

export const port=Number(process.env.MGWP_MCP_PORT?.trim()||3316);
export async function endpointPath(){
  if(!Number.isInteger(port)||port<1024||port>65535||port===cdpPort)
    throw Error('MGWP_MCP_PORT에는 Chrome 포트와 다른 1024~65535 정수를 지정하세요.');
  await mkdir(dataDir,{recursive:true});
  const file=join(dataDir,'mcp-secret');
  try{await writeFile(file,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});}
  catch(e){if(e.code!=='EEXIST')throw e;}
  const key=await readFile(file,'utf8');
  if(!/^[a-f0-9]{64}$/.test(key))throw Error('MCP 연결 키 파일을 확인하세요.');
  return '/mcp/'+key;
}
