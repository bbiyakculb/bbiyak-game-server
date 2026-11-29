import {readFile} from 'node:fs/promises';
import {timingSafeEqual,createHash} from 'node:crypto';

const root=new URL('./',import.meta.url);

const admin=process.env.PATTERN_ADMIN_CODE||'';
const repo=process.env.PATTERN_REPO||
  [process.env.GITHUB_OWNER,process.env.GITHUB_REPO]
  .filter(Boolean).join('/');

const branch=process.env.PATTERN_BRANCH||'pattern-data';
const token=process.env.GITHUB_TOKEN||'';

const configured=
  admin.length>=12 &&
  /^[\w.-]+\/[\w.-]+$/.test(repo) &&
  !!token;

const endpoint=
  `https://api.github.com/repos/${repo}/contents/pattern-state.json`;

const headers={
  Authorization:`Bearer ${token}`,
  Accept:'application/vnd.github+json',
  'X-GitHub-Api-Version':'2022-11-28',
  'Content-Type':'application/json'
};

const gh=(url,opts={})=>fetch(url,{
  ...opts,
  headers,
  signal:AbortSignal.timeout(12000)
});

let sha=null;
let state=null;
let loading=null;
let queue=Promise.resolve();

// 초기 DB 불러오기
async function load(){

  if(state)return state;

  if(!loading){

    loading=(async()=>{

      const r=await gh(
        endpoint+'?ref='+encodeURIComponent(branch)
      );

      if(r.status===404){

        const b=await gh(
          `https://api.github.com/repos/${repo}/branches/${encodeURIComponent(branch)}`
        );

        if(!b.ok){
          throw Error('GitHub branch '+b.status);
        }

        // 저장소 최상위 initial.json 사용
        state=JSON.parse(
          await readFile(
            new URL('initial.json',root),
            'utf8'
          )
        );

      }else{

        if(!r.ok){
          throw Error('GitHub read '+r.status);
        }

        const j=await r.json();

        sha=j.sha;

        state=JSON.parse(
          Buffer.from(j.content,'base64').toString('utf8')
        );
      }

      state={
        ...state,
        mode:'home',
        active:null,
        draft:null,
        dbOpen:null
      };

      return state;

    })().finally(()=>loading=null);
  }

  return loading;
}

// GitHub DB 저장
async function persist(s){

  const body={
    message:'Update contest patterns',
    branch,
    content:Buffer.from(
      JSON.stringify({
        patterns:s.patterns
      },null,2)
    ).toString('base64'),

    ...(sha?{sha}:{})
  };

  const r=await gh(endpoint,{
    method:'PUT',
    body:JSON.stringify(body)
  });

  if(!r.ok){
    throw Error('GitHub write '+r.status);
  }

  sha=(await r.json()).content.sha;
}

// 문자열 검사
const str=(x,n)=>
  typeof x==='string' && x.length<=n;

// 패턴 데이터 검증
function valid(s){

  if(
    !s ||
    !['home','pattern','new','db'].includes(s.mode) ||
    !s.patterns ||
    typeof s.patterns!=='object' ||
    Array.isArray(s.patterns)
  ){
    return false;
  }

  const entries=Object.entries(s.patterns);

  if(!entries.length || entries.length>500){
    return false;
  }

  for(const [n,p] of entries){

    if(
      !/^[1-9]\d{0,5}$/.test(n) ||
      !p ||
      !str(p.title,120) ||
      !p.title.trim() ||
      !Array.isArray(p.rows) ||
      p.rows.length<1 ||
      p.rows.length>25 ||
      p.rows.some(x=>!str(x,300)||!x.trim()) ||
      (p.notes!=null&&!str(p.notes,12000))
    ){
      return false;
    }
  }

  if(
    s.mode==='pattern' &&
    !Object.hasOwn(s.patterns,s.active)
  ){
    return false;
  }

  if(
    s.mode==='new' &&
    (
      !s.draft ||
      !Number.isSafeInteger(s.draft.n) ||
      !str(s.draft.title,120) ||
      !str(s.draft.notes,12000) ||
      !Array.isArray(s.draft.rows) ||
      s.draft.rows.length!==25 ||
      s.draft.rows.some(x=>!str(x,300))
    )
  ){
    return false;
  }

  return true;
}

// 관리자 인증
const digest=x=>
  createHash('sha256').update(x).digest();

const auth=x=>
  typeof x==='string' &&
  timingSafeEqual(digest(x),digest(admin));

// 인증 시도 제한
let attempts=new Map();

function limited(req){

  const ip=String(
    req.headers['x-forwarded-for'] ||
    req.socket.remoteAddress ||
    ''
  ).split(',')[0];

  const now=Date.now();

  for(const [k,v] of attempts){
    if(v.until<now){
      attempts.delete(k);
    }
  }

  const v=attempts.get(ip)||{
    until:now+60000,
    n:0
  };

  v.n++;

  attempts.set(ip,v);

  return v.n>12;
}

// 요청 데이터 읽기
async function body(req){

  let raw='';

  for await(const c of req){

    raw+=c;

    if(Buffer.byteLength(raw)>500000){
      throw Error('body too large');
    }
  }

  return JSON.parse(raw);
}

// 쟁탈 안내 HTTP 처리
export async function handlePatternHttp(req,res){

  const url=new URL(
    req.url||'/',
    'http://localhost'
  );

  if(
    url.pathname!=='/contest' &&
    !url.pathname.startsWith('/contest/')
  ){
    return false;
  }

  const path=url.pathname;

  const json=(status,data)=>{

    res.writeHead(status,{
      'Content-Type':'application/json; charset=utf-8',
      'Cache-Control':'no-store'
    });

    res.end(JSON.stringify(data));

    return true;
  };

  try{

    // 기존 서버 접속 경로 호환
    if(path==='/contest'){

      res.writeHead(302,{
        Location:'/contest/'
      });

      res.end();

      return true;
    }

    // HTML 및 지도 직접 제공 경로
    if(
      req.method==='GET' &&
      (
        path==='/contest/' ||
        path==='/contest/PATTERN_GUIDE.html' ||
        /^\/contest\/maps\/지도[1-5]\.jpg$/
          .test(decodeURIComponent(path))
      )
    ){

      const target=
        path==='/contest/'
        ?'PATTERN_GUIDE.html'
        :decodeURIComponent(
          path.slice('/contest/'.length)
        );

      const data=await readFile(
        new URL(target,root)
      );

      res.writeHead(200,{
        'Content-Type':
          target.endsWith('.jpg')
          ?'image/jpeg'
          :'text/html; charset=utf-8',

        'Cache-Control':'no-cache'
      });

      res.end(data);

      return true;
    }

    // 서버 상태 확인
    if(
      path==='/contest/health' &&
      req.method==='GET'
    ){

      if(!configured){

        return json(503,{
          ok:false,
          configured:false
        });
      }

      await load();

      return json(200,{
        ok:true,
        githubConfigured:true
      });
    }

    // 환경변수 확인
    if(!configured){

      return json(503,{
        error:'Pattern server not configured'
      });
    }

    // 관리자 인증 API
    if(
      req.method==='POST' &&
      path==='/contest/api/auth'
    ){

      if(limited(req)){
        return json(429,{});
      }

      return json(
        auth((await body(req)).code)?200:401,
        {}
      );
    }

    // 현재 패턴 조회
    if(
      path==='/contest/api/pattern' &&
      req.method==='GET'
    ){

      return json(200,await load());
    }

    // 패턴 변경 및 실시간 동기화
    if(
      path==='/contest/api/pattern' &&
      req.method==='PUT'
    ){

      const input=await body(req);

      if(!auth(input.code)){

        return json(
          limited(req)?429:401,
          {}
        );
      }

      if(!valid(input.state)){
        return json(400,{});
      }

      const {
        mode,
        active,
        draft,
        dbOpen,
        patterns
      }=input.state;

      const next={
        mode,
        active,
        draft,
        dbOpen,
        patterns
      };

      const task=queue.then(async()=>{

        await load();

        if(
          JSON.stringify(patterns)!==
          JSON.stringify(state.patterns)
        ){
          await persist(next);
        }

        state=next;
      });

      queue=task.catch(()=>{});

      await task;

      return json(200,state);
    }

    return json(404,{});

  }catch(e){

    console.error('Pattern:',e.message);

    if(!res.headersSent){

      return json(502,{
        error:'쟁탈 안내 서버 연결 또는 저장 실패'
      });
    }

    res.end();

    return true;
  }
}
