// Keep the response open while model work runs; do not put long model calls in waitUntil.
export function generationStream(run) {
  const encoder=new TextEncoder();let closed=false,timer;
  const stream=new ReadableStream({
    start(controller){
      const emit=event=>{if(!closed)controller.enqueue(encoder.encode(JSON.stringify(event)+'\n'));};
      emit({type:'connected'});
      timer=setInterval(()=>emit({type:'heartbeat'}),10000);
      Promise.resolve().then(()=>run(emit)).then(record=>emit({type:'result',record})).catch(error=>emit({type:'error',status:error.status||500,message:error.status?error.message:'실행안 작성이 중단됐습니다. 저장된 기록을 확인해 주세요.'})).finally(()=>{clearInterval(timer);if(!closed){closed=true;controller.close();}});
    },
    cancel(){closed=true;clearInterval(timer);},
  });
  return new Response(stream,{headers:{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}
