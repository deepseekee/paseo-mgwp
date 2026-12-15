import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {Notice} from './launcher.mjs';

const timeoutMs=120000;
const streamLimit=12000;

export function runCommand(command,cwd,signal){
  signal.throwIfAborted();
  const windows=process.env.SystemRoot||process.env.WINDIR;
  if(!windows)throw new Notice('Windows 시스템 경로를 찾지 못했습니다.');
  const system=join(windows,'System32');
  const shell=join(system,'WindowsPowerShell','v1.0','powershell.exe');
  const script=[
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$OutputEncoding = [Console]::OutputEncoding',
    '$ErrorActionPreference = "Stop"',
    command,
    'if (!$?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }'
  ].join('\r\n');
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    !/^(PASEO_|CODEX_|MGWP_)|TOKEN|PASSWORD|SECRET|CREDENTIAL|API_?KEY|PRIVATE_?KEY/i.test(k)));
  return new Promise((resolve,reject)=>{
    const child=spawn(shell,['-NoLogo','-NonInteractive','-NoProfile','-EncodedCommand',
      Buffer.from(script,'utf16le').toString('base64')],{
      cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']
    });
    const result={stdout:'',stderr:'',truncated:false,timedOut:false};
    let stopping=false,ended=false,killTimer;
    const finish=(error,code)=>{
      if(ended)return;
      ended=true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal.removeEventListener('abort',stop);
      child.stdout.destroy();
      child.stderr.destroy();
      if(signal.aborted)return reject(signal.reason);
      if(error)return reject(new Notice(error));
      resolve({...result,exitCode:code});
    };
    const stop=()=>{
      if(stopping||ended)return;
      stopping=true;
      if(!child.pid||child.exitCode!==null){
        finish('명령 종료 상태를 확인할 수 없습니다. 남은 프로세스를 확인하세요.');
        return;
      }
      const killer=spawn(join(system,'taskkill.exe'),['/PID',String(child.pid),'/T','/F'],
        {windowsHide:true,stdio:'ignore'});
      killer.on('error',()=>child.kill());
      killTimer=setTimeout(()=>{
        child.kill();
        finish('명령 중단을 확인할 수 없습니다. 남은 프로세스를 확인하세요.');
      },5000);
    };
    const timer=setTimeout(()=>{result.timedOut=true;stop();},timeoutMs);
    signal.addEventListener('abort',stop,{once:true});
    for(const name of ['stdout','stderr']){
      child[name].setEncoding('utf8');
      child[name].on('data',chunk=>{
        const room=streamLimit-result[name].length;
        result[name]+=chunk.slice(0,room);
        if(chunk.length>room)result.truncated=true;
      });
    }
    child.once('error',()=>finish('PowerShell 명령 실행에 실패했습니다.'));
    child.once('close',code=>finish(null,code));
  });
}
