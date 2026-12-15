import {homedir} from 'node:os';
import {join,normalize,parse,isAbsolute,relative} from 'node:path';

const env=process.env;
const local=env.LOCALAPPDATA||join(homedir(),'AppData','Local');
function directory(key,fallback){
  const value=env[key]?.trim()||fallback;
  const path=normalize(value);
  if(!/^[A-Za-z]:[\\/]/.test(path)||
      !relative(parse(path).root,path)||!relative(homedir(),path)){
    throw new Error(key+'에는 전용 폴더의 절대 경로를 지정하세요.');
  }
  return path;
}
export const dataDir=directory('MGWP_DATA_DIR',join(local,'paseo-mgwp'));
export const chromeProfile=directory('MGWP_CHROME_PROFILE',join(local,'mgwp-chrome-profile'));
export const paseoHome=directory('PASEO_HOME',join(homedir(),'.paseo'));
export function withinDirectory(base,path){
  const part=relative(base,path);
  return !isAbsolute(part)&&part!=='..'&&!part.startsWith('..\\');
}
if(withinDirectory(join(local,'Google','Chrome','User Data'),chromeProfile)||
   !relative(dataDir,chromeProfile)||!relative(paseoHome,chromeProfile)){
  throw new Error('MGWP_CHROME_PROFILE에는 별도의 Chrome 전용 폴더를 지정하세요.');
}
const port=env.MGWP_CDP_PORT?.trim()||'9222';
if(!/^[1-9]\d{3,4}$/.test(port)||Number(port)<1024||Number(port)>65535){
  throw new Error('MGWP_CDP_PORT에는 1024~65535 사이의 정수를 지정하세요.');
}
export const cdpPort=Number(port);
export const endpoint='http://127.0.0.1:'+cdpPort;
const wsBase='ws://127.0.0.1:'+cdpPort+'/devtools/';
export const pageSocket=wsBase+'page/';
export function browserSocketOK(address){
  const prefix=wsBase+'browser/';
  return typeof address==='string'&&address.startsWith(prefix)&&/^[a-f0-9-]{36}$/i.test(address.slice(prefix.length));
}
