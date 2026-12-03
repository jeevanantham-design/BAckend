const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const root = __dirname;
const port = Number(process.env.PORT || 4173);
let supabaseUrl;
let supabaseKey;

function loadLocalEnv(){
  const envPath=path.join(root,'.env');
  if(!fs.existsSync(envPath))return;
  for(const line of fs.readFileSync(envPath,'utf8').split(/\r?\n/)){
    const match=line.match(/^\s*([A-Z0-9_]+)\s*=\s*['"]?(.*?)['"]?\s*$/);
    if(match&&!process.env[match[1]])process.env[match[1]]=match[2];
  }
}
loadLocalEnv();
supabaseUrl=process.env.SUPABASE_URL||'';
supabaseKey=process.env.SUPABASE_PUBLISHABLE_KEY||'';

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
async function api(req,res,url){
  if(req.method==='GET'&&url.pathname==='/api/health')return sendJson(res,200,{ok:true,database:'supabase',table:'contacts',supabase:Boolean(supabaseUrl&&supabaseKey)});
  if(req.method!=='POST'||url.pathname!=='/api/contact')return false;
  try{
    const data=JSON.parse(await readBody(req));
    const name=String(data.name||'').trim();const email=String(data.email||'').trim();const project=String(data.project||'').trim();const message=String(data.message||'').trim();
    if(name.length<2||name.length>120)return sendJson(res,400,{error:'Please enter your name.'});
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return sendJson(res,400,{error:'Please enter a valid email address.'});
    if(message.length<10||message.length>5000)return sendJson(res,400,{error:'Please add a little more detail to your message.'});
    if(!supabaseUrl||!supabaseKey)throw new Error('Supabase is not configured. Check SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.');
    const response=await fetch(`${supabaseUrl}/rest/v1/contacts`,{method:'POST',headers:{apikey:supabaseKey,Authorization:`Bearer ${supabaseKey}`,'Content-Type':'application/json',Prefer:'return=representation'},body:JSON.stringify({name,email,project,message})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.message||result.error_description||result.error||`Supabase returned ${response.status}`);
    return sendJson(res,201,{ok:true,id:result[0]?.id||null});
  }catch(error){if(error instanceof SyntaxError)return sendJson(res,400,{error:'Please send valid form data.'});console.error('[contact-api]',error.message);return sendJson(res,500,{error:'We could not save your message right now. Please try again or email hello@arimehta.design.'})}
}
async function requestHandler(req,res){
  const url=new URL(req.url,`http://${req.headers.host||'localhost'}`);
  if(req.method==='OPTIONS')return sendJson(res,204,{});
  if(await api(req,res,url))return;
  if(req.method!=='GET'&&req.method!=='HEAD')return sendJson(res,405,{error:'Method not allowed.'});
  const file=safeFile(url.pathname);if(!file)return sendJson(res,403,{error:'Forbidden.'});
  fs.stat(file,(err,stat)=>{if(err||!stat.isFile())return sendJson(res,404,{error:'Not found.'});res.writeHead(200,{'Content-Type':contentType(file)});if(req.method==='HEAD')return res.end();fs.createReadStream(file).pipe(res)})
}
async function start(){
  console.log(`Supabase configured: ${Boolean(supabaseUrl&&supabaseKey)}`);
  http.createServer(requestHandler).listen(port,()=>console.log(`Portfolio running at http://localhost:${port}`));
}
start();

