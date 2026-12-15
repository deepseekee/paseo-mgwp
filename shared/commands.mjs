export const commands=[
  ['usage','Gemini 구독 한도와 세션 입력량 확인'],
  ['status','전용 Chrome 연결 및 탭 확인'],
  ['models','Gemini 모델 목록 새로고침'],
  ['mcp','로컬 MCP 서버 시작 또는 상태 확인'],
  ['doctor','Chrome 연결 진단','[web]'],
  ['agents','하위 에이전트 목록과 작업 상태'],
  ['team','팀에 작업 위임','<요청>'],
  ['followup','기존 작업자에게 후속 지시','<ID> <요청>'],
  ['revoke','자동 위임 허용 해제'],
  ['handoff','인수인계 자료 확인'],
  ['takeover','승인 후 인수인계 자료 전달','[지시]'],
  ['last','최근 저장된 답변 확인'],
  ['chats','저장된 대화 목록 확인'],
  ['find','저장된 답변 검색','<검색어>'],
  ['pin','저장된 대화에 다시 연결','<번호>'],
  ['clean','유휴 탭 정리'],
  ['retry','실패한 요청 재시도']
].map(([key,description,argumentHint])=>({name:'mgwp-'+key,description,...(argumentHint?{argumentHint}:{})}));

export function suggestions(provider,prompt){
  if(provider!=='mgwp')return [];
  const match=/^\/mgwp(?:[- \t]+([a-z]*))?$/i.exec(prompt)||
    /^!mgwp(?:[ \t]+([a-z]*))?$/i.exec(prompt);
  if(!match)return [];
  const prefix=(match[1]||'').toLowerCase();
  return commands.filter(c=>c.name.slice(5).startsWith(prefix)).map(c=>({
    value:'!mgwp '+c.name.slice(5)+(c.argumentHint?' ':''),
    label:c.name.slice(5),description:c.description+(c.argumentHint?' '+c.argumentHint:'')
  }));
}
