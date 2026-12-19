const video=document.querySelector('#guide');
const play=document.querySelector('#play');
const status=document.querySelector('#status');
play.addEventListener('click',async()=>{
  try { await video.play(); status.textContent=''; }
  catch { status.textContent='다시 재생을 눌러 주세요.'; }
});
video.addEventListener('playing',()=>{play.hidden=true;status.textContent='';});
video.addEventListener('ended',()=>{play.hidden=false;});
video.addEventListener('error',()=>{
  play.hidden=false;
  status.textContent='영상을 읽지 못했어요. 아래 영상 파일 링크를 열어 주세요.';
});
document.querySelector('#fullscreen').addEventListener('click',async()=>{
  if(video.requestFullscreen) await video.requestFullscreen();
  else if(video.webkitEnterFullscreen) video.webkitEnterFullscreen();
});
