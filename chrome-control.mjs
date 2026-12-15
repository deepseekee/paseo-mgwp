import {control} from './server/launcher.mjs';
try{
  console.log('MGWP · '+await control(process.argv[2]||'show',AbortSignal.timeout(30000)));
}catch(e){console.error(e.message);process.exitCode=1;}
