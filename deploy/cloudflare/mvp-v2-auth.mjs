// Separate, short-lived internal ticket. This is not a browser login cookie.
const enc=new TextEncoder();
const scope='cmo:mvp-v2:read:';
async function key(secret){return crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);}
const payload=(t,nonce)=>enc.encode(scope+t+':'+nonce);
export async function issueV2Ticket(secret,now=Math.floor(Date.now()/1000)){
 if(!secret||secret.length<32)throw Error('MISSING_V2_SERVICE_KEY');
 const nonce=crypto.randomUUID(),signature=new Uint8Array(await crypto.subtle.sign('HMAC',await key(secret),payload(now,nonce)));
 return `${now}.${nonce}.${btoa(String.fromCharCode(...signature))}`;
}
export async function validV2Ticket(ticket,secret,now=Math.floor(Date.now()/1000)){
 if(!secret||secret.length<32||typeof ticket!=='string')return false;
 try{const [t,nonce,sig,extra]=ticket.split('.'),age=now-Number(t);if(extra||!nonce||!sig||!Number.isFinite(age)||age<0||age>60)return false;
 return await crypto.subtle.verify('HMAC',await key(secret),Uint8Array.from(atob(sig),c=>c.charCodeAt(0)),payload(t,nonce));}catch{return false;}
}
