// Counts only. Never attach a prompt, identifier or file path to a sample.
const fields=['fixed','user','tools','files','results','handoff','state','total','saved','overhead'];
export function measure(text){
  const bytes=Buffer.byteLength(text);
  return {chars:[...text].length,bytes,tokens:Math.ceil(bytes/4)};
}
function difference(a,b){
  return Object.fromEntries(Object.keys(a).map(k=>[k,Math.max(0,a[k]-b[k])]));
}
export function sample(parts,marker,baseline){
  const row=Object.fromEntries(fields.map(k=>[k,measure('')]));
  const frame=marker+'\n';
  const body=parts.map(([,s])=>s).join('\n\n');
  row.total=measure(frame+body);
  row.state=measure(frame+'\n\n'.repeat(parts.length-1));
  for(const [field,text] of parts){
    const size=measure(text);
    for(const k in size)row[field][k]+=size[k];
  }
  const original=measure(frame+baseline);
  row.saved=difference(original,row.total);
  row.overhead=difference(row.total,original);
  return row;
}
export function record(pin,row,confirmed){
  const stats=pin.usage??={requests:0,uncertain:0,recent:[],totals:{}};
  if(!confirmed){stats.uncertain++;return;}
  stats.requests++;
  stats.recent.push(row);
  if(stats.recent.length>32)stats.recent.shift();
  for(const field of fields){
    const total=stats.totals[field]??=measure('');
    for(const k in total)total[k]+=row[field][k];
  }
}
export function usageText({usage}){
  const names=['고정 지침','사용자 입력','도구 설명','파일 및 참고 자료','도구 결과','인계','상태 및 표식','전체','절감','증가'];
  return [
    '**현재 세션의 Gemini Web 입력 추정치** · 전송 '+(usage?.requests||0)+'회 · 확인 불가 '+(usage?.uncertain||0)+'회',
    '텍스트만 집계합니다. 토큰은 UTF-8 4바이트당 1개로 추정하며 실제 Gemini 구독 사용량과 다릅니다.',
    '| 항목 | 문자 | UTF-8 바이트 | 추정 토큰 |','|---|---:|---:|---:|',
    ...fields.map((f,i)=>{
      const n=usage?.totals[f]??measure('');
      return '| '+names[i]+' | '+n.chars+' | '+n.bytes+' | '+n.tokens+' |';
    }),
    '최근 전송량 (바이트) '+(usage?.recent.map(r=>r.total.bytes).join(', ')||'—')
  ].join('\n');
}
