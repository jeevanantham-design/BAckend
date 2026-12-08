const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {URL}=require('node:url');
const {Pool}=require('pg');

const root=__dirname;
function loadLocalEnv(){
  const envPath=path.join(root,'.env');
  if(!fs.existsSync(envPath))return;
  for(const line of fs.readFileSync(envPath,'utf8').split(/\r?\n/)){
    const match=line.match(/^\s*([A-Z0-9_]+)\s*=\s*['"]?(.*?)['"]?\s*$/);
    if(match&&!process.env[match[1]])process.env[match[1]]=match[2];
  }
}
loadLocalEnv();

const port=Number(process.env.PORT||4173);
const databaseUrl=process.env.DATABASE_URL||'';
const pool=databaseUrl?new Pool({connectionString:databaseUrl,ssl:{rejectUnauthorized:false},max:5}):null;

function setCorsHeaders(res){
  const origin=process.env.FRONTEND_ORIGIN||'*';
  res.setHeader('Access-Control-Allow-Origin',origin);
  res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','Content-Type');
  res.setHeader('Vary','Origin');
}
function sendJson(res,status,payload){setCorsHeaders(res);res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(status===204?'':JSON.stringify(payload));return true;}
function readBody(req){return new Promise((resolve,reject)=>{let body='';req.on('data',chunk=>{body+=chunk;if(body.length>1_000_000){req.destroy();reject(new Error('Request too large.'))}});req.on('end',()=>resolve(body));req.on('error',reject)})}
function contentType(file){return {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon'}[path.extname(file).toLowerCase()]||'application/octet-stream'}
function safeFile(requestPath){const decoded=decodeURIComponent(requestPath==='/'?'/index.html':requestPath);const resolved=path.resolve(root,'.'+decoded);return resolved.startsWith(path.resolve(root))?resolved:null}

async function insertViaSupabaseRest(name,email,companyOrProjectType,message){
  const baseUrl=(process.env.SUPABASE_URL||'').replace(/\/rest\/v1\/?$/,'').replace(/\/$/,'');
  const apiKey=process.env.SUPABASE_SECRET_KEY||process.env.SUPABASE_PUBLISHABLE_KEY||'';
  if(!baseUrl||!apiKey)throw new Error('Supabase REST is not configured.');
  const headers={'apikey':apiKey,'Authorization':`Bearer ${apiKey}`,'Content-Type':'application/json','Prefer':'return=representation'};
  let lastError='unknown';
  for(const table of ['Contact','contacts']){
    const endpoint=`${baseUrl}/rest/v1/${table}`;
    const variants=table==='Contact'
      ? [{Name:name,Email:email,company_or_project_type:companyOrProjectType,Message:message},{Name:name,Email:email,Message:`Company or project type: ${companyOrProjectType}

${message}`}]
      : [{name,email,company_or_project_type:companyOrProjectType,message},{name,email,message:`Company or project type: ${companyOrProjectType}

${message}`}];
    for(const payload of variants){
      const response=await fetch(endpoint,{method:'POST',headers,body:JSON.stringify(payload)});
      if(response.ok){
        const rows=await response.json().catch(()=>[]);
        return rows[0]?.id||null;
      }
      lastError=`${table} insert ${response.status}`;
    }
  }
  throw new Error(`Supabase REST insert failed: ${lastError}`);
}

async function syncToGoogleSheet(name,email,companyOrProjectType,message){
  const endpoint=(process.env.GOOGLE_SHEETS_WEBHOOK_URL||'').trim();
  if(!endpoint)return false;
  try{
    const body=new URLSearchParams({name,email,company_or_project_type:companyOrProjectType,message,created_at:new Date().toISOString()});
    const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},body});
    if(!response.ok)throw new Error(`Google Sheets sync failed: ${response.status}`);
    return true;
  }catch(error){
    console.error('[google-sheets-sync]',error.message);
    return false;
  }
}

async function api(req,res,url){
  if(req.method==='GET'&&url.pathname==='/api/health'){
    if(!pool)return sendJson(res,503,{ok:false,database:'supabase-postgres',table:'Contact',connected:false});
    try{await pool.query('select 1');return sendJson(res,200,{ok:true,database:'supabase-postgres',table:'Contact',connected:true})}
    catch(error){console.error('[database-health]',error.message);return sendJson(res,503,{ok:false,database:'supabase-postgres',table:'Contact',connected:false})}
  }
  if(req.method!=='POST'||!['/api/contacts','/api/contact'].includes(url.pathname))return false;
  try{
    const data=JSON.parse(await readBody(req));
    const name=String(data.name||'').trim();
    const email=String(data.email||'').trim();
    const companyOrProjectType=String(data.company_or_project_type||data.project||'').trim();
    const message=String(data.message||'').trim();
    if(name.length<2||name.length>120)return sendJson(res,400,{error:'Please enter your name.'});
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return sendJson(res,400,{error:'Please enter a valid email address.'});
    if(companyOrProjectType.length<2||companyOrProjectType.length>200)return sendJson(res,400,{error:'Please enter your company or project type.'});
    if(message.length<10||message.length>5000)return sendJson(res,400,{error:'Please add a little more detail to your message.'});
    if(process.env.SUPABASE_URL&&(process.env.SUPABASE_SECRET_KEY||process.env.SUPABASE_PUBLISHABLE_KEY)){
      const id=await insertViaSupabaseRest(name,email,companyOrProjectType,message);
      const sheetSynced=await syncToGoogleSheet(name,email,companyOrProjectType,message);
      return sendJson(res,201,{ok:true,id,sheetSynced});
    }
    if(!pool)throw new Error('DATABASE_URL is not configured.');
    const columnResult=await pool.query(`
      select column_name
      from information_schema.columns
      where table_schema='public' and table_name='Contact'
    `);
    const columns=new Set(columnResult.rows.map(row=>row.column_name));
    if(!columns.has('Name')||!columns.has('Email')||!columns.has('Message'))throw new Error('Contact table is missing required columns.');
    const insertColumns=['"Name"','"Email"'];
    const values=[name,email];
    if(columns.has('company_or_project_type')){
      insertColumns.push('company_or_project_type');values.push(companyOrProjectType);
    }
    let storedMessage=message;
    if(!columns.has('company_or_project_type'))storedMessage=`Company or project type: ${companyOrProjectType}

${message}`;
    insertColumns.push('"Message"');values.push(storedMessage);
    if(columns.has('created_at'))insertColumns.push('created_at');
    const placeholders=values.map((_,index)=>`$${index+1}`);
    if(columns.has('created_at'))placeholders.push('now()');
    let result;
    try{
      result=await pool.query(`insert into public."Contact" (${insertColumns.join(',')}) values (${placeholders.join(',')}) returning id`,values);
    }catch(insertError){
      console.error('[contact-insert-primary]',insertError.code||insertError.message);
      const legacyMessage=`Company or project type: ${companyOrProjectType}

${message}`;
      try{
        result=await pool.query('insert into public."Contact" ("Name","Email","Message") values ($1,$2,$3) returning id',[name,email,legacyMessage]);
      }catch(legacyError){
        console.error('[contact-insert-legacy]',legacyError.code||legacyError.message);
        const id=await insertViaSupabaseRest(name,email,companyOrProjectType,message);
        const sheetSynced=await syncToGoogleSheet(name,email,companyOrProjectType,message);
        return sendJson(res,201,{ok:true,id,sheetSynced});
      }
    }
    const sheetSynced=await syncToGoogleSheet(name,email,companyOrProjectType,message);
    return sendJson(res,201,{ok:true,id:result.rows[0]?.id||null,sheetSynced});
  }catch(error){
    if(error instanceof SyntaxError)return sendJson(res,400,{error:'Please send valid form data.'});
    console.error('[contact-api]',error.message);
    return sendJson(res,500,{error:'We could not save your message right now. Please try again or email hello@arimehta.design.'});
  }
}

async function ensureContactColumns(){
  if(!pool)return;
  await pool.query('alter table public."Contact" add column if not exists company_or_project_type text, add column if not exists created_at timestamptz not null default now()');
}

async function requestHandler(req,res){
  const url=new URL(req.url,`http://${req.headers.host||'localhost'}`);
  if(req.method==='OPTIONS')return sendJson(res,204,{});
  if(await api(req,res,url))return;
  if(req.method!=='GET'&&req.method!=='HEAD')return sendJson(res,405,{error:'Method not allowed.'});
  const file=safeFile(url.pathname);if(!file)return sendJson(res,403,{error:'Forbidden.'});
  fs.stat(file,(err,stat)=>{if(err||!stat.isFile())return sendJson(res,404,{error:'Not found.'});setCorsHeaders(res);res.writeHead(200,{'Content-Type':contentType(file)});if(req.method==='HEAD')return res.end();fs.createReadStream(file).pipe(res)})
}

async function start(){
  if(pool){
    try{await ensureContactColumns();console.log('Contact table schema ready.')}
    catch(error){console.error('[database-schema]',error.message)}
  }
  http.createServer(requestHandler).listen(port,()=>console.log(`Portfolio running at http://localhost:${port}`));
}
start();

