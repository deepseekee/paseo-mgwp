import {createInterface} from 'node:readline/promises';
import {permissionStore,revoke} from './server/projects.mjs';
const rl=createInterface({input:process.stdin,output:process.stdout});
try{
  const {folders}=await permissionStore().read();
  console.log('MGWP · Gemini 웹에 공유가 승인된 프로젝트');
  folders.forEach((folder,i)=>console.log(i+1,folder.path));
  if(!folders.length)console.log('승인된 프로젝트가 없습니다.');
  else{
    const entry=folders[Number(await rl.question('철회할 번호 또는 Enter로 종료  '))-1];
    if(entry&&(await rl.question(entry.path+' 승인을 철회할까요? [Y/N] ')).trim().toUpperCase()==='Y'){
      await revoke(entry);
      console.log('승인을 철회했습니다.');
    }
  }
}catch(e){
  console.error(e.message);
  process.exitCode=1;
}finally{rl.close();}
