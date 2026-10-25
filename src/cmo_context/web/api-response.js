(() => {
  function error(message, code, status) {const e=new Error(message);e.code=code;e.status=status;return e;}
  async function read(response) {
    const text=await response.text();
    let data;
    if(text.trim()){try{data=JSON.parse(text);}catch{}}
    if(!response.ok){
      const detail=data?.detail||data?.error?.message;
      const message=Array.isArray(detail)?detail.map(d=>`${(d.loc||[]).join('.')} · ${d.msg}`).join('\n'):detail?String(detail):response.status===401?'접속이 만료되었습니다. 페이지를 다시 열어 로그인해 주세요.':`서버 응답을 받지 못했습니다 (HTTP ${response.status}). 다시 불러와 주세요.`;
      throw error(message,'API_HTTP_ERROR',response.status);
    }
    if(!text.trim())throw error('서버가 빈 응답을 보냈습니다. 다시 불러와 주세요.','API_EMPTY_RESPONSE',response.status);
    if(data===undefined)throw error('서버 응답이 완전하지 않아 읽지 못했습니다. 다시 불러와 주세요.','API_INVALID_JSON',response.status);
    return data;
  }
  // Only explicitly read-only schema callers use this retry helper. Writes are never replayed.
  async function schemaRead(call) {
    for(let attempt=0;attempt<2;attempt++){
      try{return await call();}catch(e){
        const temporary=['API_EMPTY_RESPONSE','API_INVALID_JSON','API_TIMEOUT'].includes(e.code)||[502,503,504].includes(e.status)||e instanceof TypeError;
        if(attempt||!temporary)throw e;
      }
    }
  }
  window.CMOApiResponse={read,schemaRead};
})();
