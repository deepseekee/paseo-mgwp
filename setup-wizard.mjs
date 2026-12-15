import {createInterface} from 'node:readline/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {control,instance} from './server/launcher.mjs';
import {discover} from './server/browser.mjs';
import {connect} from './mcp-setup.mjs';
import {recoverChrome} from './setup-chrome.mjs';
import {ask,banner,failure,note,rule,status,warn} from './setup-ui.mjs';

async function login(rl,io){
  for(;;){
    banner('Gemini 로그인');
    let headless=false;
    try{
      const current=await io.instance(AbortSignal.timeout(5000));
      if(current&&!current.mode){
        if(await io.recoverChrome(rl,current)==='skip')return null;
        continue;
      }
      headless=current?.mode==='headless';
      if(!headless){
        note('Gemini 전용 Chrome을 여는 중입니다.');
        await io.control('show',AbortSignal.timeout(30000));
        note('열린 창에서 Google 계정으로 로그인하세요.');
        await rl.question(ask('Gemini 입력창이 보이면 창을 열어 둔 채 여기서 Enter를 누르세요.'));
      }else note('실행 중인 전용 Chrome에서 로그인 상태를 확인합니다.');
      note('사용 가능한 모델을 확인하고 있습니다.');
      const models=await io.discover(AbortSignal.timeout(60000),true);
      if(models.length<2)throw Error('모델 목록을 확인할 수 없습니다.');
      return models;
    }catch(e){
      failure(e.message);
      if(headless)warn('다시 로그인하려면 MGWP 작업을 마치고 L을 선택하세요. 전용 백그라운드 Chrome이 종료됩니다.');
      const input=(await rl.question(ask('재시도 [Enter]  '+(headless?'다시 로그인 [L]  ':'')+'나중에 [S]'))).trim().toLowerCase();
      if(input==='s')return null;
      if(headless&&input==='l'){
        try{
          await io.control('stop',AbortSignal.timeout(10000));
          for(let i=0;i<20&&await io.instance(AbortSignal.timeout(3000));i++)await sleep(250);
        }catch(e){failure(e.message);await rl.question(ask('계속 [Enter]'));}
      }
    }
  }
}

export async function runSetup(rl,io={instance,control,discover,connect,recoverChrome}){
  const models=await login(rl,io);
  let tunnel;
  for(;;){
    try{tunnel=await io.connect(rl);break;}
    catch(e){
      failure(e.message);
      if((await rl.question(ask('연결 재시도 [Enter]  나중에 [S]'))).trim().toLowerCase()==='s')break;
    }
  }
  const ready=models&&tunnel;
  banner(ready?'설치 완료':'남은 설정');
  status(true,'MGWP','Paseo에 등록했습니다.');
  if(models){
    status(true,'Gemini','모델 '+(models.length-1)+'개를 확인했습니다.');
  }else warn('MGWP-Install.cmd → 관리 → Gemini 전용 Chrome 열기에서 로그인하세요.');
  if(tunnel)status(true,tunnel,'등록 단계 완료 (첫 대화에서 연결 확인)');
  else warn('MGWP-Install.cmd → 관리 → MCP 연결 설정에서 이어서 진행하세요.');
  rule();
  if(models)note('전용 Chrome 창을 닫고 Paseo에서 MGWP를 선택하세요.');
  else note('로그인 후 Paseo에서 MGWP를 선택하고 !mgwp models를 보내세요.');
}
if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try{await runSetup(rl);}
  catch(e){failure(e.message);process.exitCode=1;}
  finally{rl.close();}
}
