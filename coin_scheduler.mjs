const branch=process.env.COIN_BRANCH||'coin-data';
const owner=process.env.GITHUB_OWNER||'';
const repo=process.env.GITHUB_REPO||'';
const token=process.env.GITHUB_TOKEN||'';
const endpoint=`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/records/coin-scheduler.json`;
const headers={Authorization:`Bearer ${token}`,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'bbiyak-coin-scheduler'};
const initial=()=>({names:['초보티치22','채치수','구톤','숀더게스트'],on:{}});
const days=()=>{const t=new Date(Date.now()+9*3600000);t.setUTCHours(0,0,0,0);t.setUTCDate(t.getUTCDate()-(t.getUTCDay()+6)%7);return new Set(Array.from({length:14},(_,i)=>new Date(+t+i*86400000).toISOString().slice(0,10)))};
let cache=null, cachedAt=0, queue=Promise.resolve();
const gh=(url,opts={})=>fetch(url,{...opts,headers:{...headers,...opts.headers},signal:AbortSignal.timeout(12000)});
async function read(){
 if(!owner||!repo||!token)throw Error('GitHub 저장 환경변수를 확인하세요.');
 const r=await gh(endpoint+'?ref='+encodeURIComponent(branch));
 if(r.status===404){const b=await gh(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(branch)}`);if(!b.ok)throw Error('coin-data 브랜치 또는 토큰 권한을 확인하세요.');return {sha:null,state:initial()};}
 if(!r.ok)throw Error(`GitHub 조회 실패 (${r.status})`);
 const f=await r.json();const state=JSON.parse(Buffer.from(f.content,'base64').toString('utf8'));
 if(!Array.isArray(state.names)||!state.on||typeof state.on!=='object')throw Error('일정 DB 형식 오류');
 return {sha:f.sha,state};
}
function view(s){const valid=days();return {names:s.names,on:Object.fromEntries(Object.entries(s.on).filter(([k,v])=>v===true&&valid.has(k.split('|')[0])))}}
function fail(msg){throw Object.assign(Error(msg),{status:400})}
function apply(s,d){
 const n=d.name;if(typeof n!=='string'||!n.trim()||n!==n.trim()||n.length>30||/[|\r\n]/.test(n))fail('닉네임 오류');
 if(d.op==='add'){if(s.names.includes(n))fail('이미 등록된 닉네임입니다.');if(s.names.length>=100)fail('최대 100명까지 등록할 수 있습니다.');s.names.push(n);return;}
 if(!s.names.includes(n))fail('등록되지 않은 닉네임입니다.');
 if(d.op==='remove'){s.names=s.names.filter(x=>x!==n);for(const k of Object.keys(s.on))if(k.split('|')[2]===n)delete s.on[k];return;}
 if(d.op!=='set'||typeof d.checked!=='boolean'||!Array.isArray(d.slots)||d.slots.length<1||d.slots.length>21)fail('일정 요청 오류');
 const valid=days();for(const slot of d.slots){if(!slot||!valid.has(slot.date)||!['20','21','23:50'].includes(String(slot.hour)))fail('현재 표시되는 일정만 수정할 수 있습니다.');}
 for(const {date,hour} of d.slots){const k=`${date}|${hour}|${n}`;if(d.checked)s.on[k]=true;else delete s.on[k];}
}
async function write(d){for(let i=0;i<5;i++){const {sha,state}=await read();apply(state,d);state.on=view(state).on;const body={message:'Update coin scheduler',branch,content:Buffer.from(JSON.stringify(state,null,2)+'\n').toString('base64'),...(sha?{sha}:{})};const r=await gh(endpoint,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(r.ok){cache=state;cachedAt=Date.now();return view(state)}if([409,422].includes(r.status)){await new Promise(r=>setTimeout(r,150*(i+1)));continue}throw Error(`GitHub 저장 실패 (${r.status})`)}throw Error('동시 저장 충돌: 다시 시도하세요.')}
function serial(fn){const job=queue.then(fn);queue=job.catch(()=>{});return job}
function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
export async function handleCoinHttp(req,res){if(new URL(req.url||'/', 'http://localhost').pathname!=='/api/coin-scheduler')return false;
 try{if(req.method==='GET'){const result=await serial(async()=>{if(!cache||Date.now()-cachedAt>10000){cache=(await read()).state;cachedAt=Date.now()}return view(cache)});json(res,200,result)}else if(req.method==='POST'){let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>16000)fail('요청 크기 초과')}let d;try{d=JSON.parse(raw)}catch{fail('JSON 오류')}if(!d||typeof d!=='object')fail('요청 오류');json(res,200,await serial(()=>write(d)))}else json(res,405,{error:'허용되지 않는 요청'});
 }catch(e){json(res,e.status||502,{error:e.message||'서버 오류'})}return true;
}
