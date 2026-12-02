const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { MongoClient } = require('mongodb');

const root = __dirname;
const port = Number(process.env.PORT || 4173);
const mongoUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017';
const dbName = process.env.MONGODB_DB || 'contact_design';
const collectionName = process.env.MONGODB_COLLECTION || 'contacts';
let mongoClient;
let contacts;

function loadLocalEnv(){
  const envPath=path.join(root,'.env');
  if(!fs.existsSync(envPath))return;
  for(const line of fs.readFileSync(envPath,'utf8').split(/\r?\n/)){
    const match=line.match(/^\s*([A-Z0-9_]+)\s*=\s*['"]?(.*?)['"]?\s*$/);
    if(match&&!process.env[match[1]])process.env[match[1]]=match[2];
  }
}
loadLocalEnv();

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
async function writeToGoogleSheet(contact){
  const webhook=process.env.GOOGLE_SHEETS_WEBHOOK_URL;
  if(!webhook)return false;
  const response=await fetch(webhook,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(contact)});
  if(!response.ok)throw new Error(`Google Sheets webhook returned ${response.status}`);
  return true;
}
async function api(req,res,url){
  if(req.method==='GET'&&url.pathname==='/api/health')return sendJson(res,200,{ok:true,database:dbName,collection:collectionName,mongodb:!!contacts});
  if(req.method!=='POST'||url.pathname!=='/api/contact')return false;
  try{
    const data=JSON.parse(await readBody(req));
    const name=String(data.name||'').trim();const email=String(data.email||'').trim();const project=String(data.project||'').trim();const message=String(data.message||'').trim();
    if(name.length<2||name.length>120)return sendJson(res,400,{error:'Please enter your name.'});
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return sendJson(res,400,{error:'Please enter a valid email address.'});
    if(message.length<10||message.length>5000)return sendJson(res,400,{error:'Please add a little more detail to your message.'});
    if(!contacts)throw new Error('MongoDB is not connected. Check MONGODB_URI and make sure MongoDB is running.');
    const contact={name,email,project,message,createdAt:new Date().toISOString(),source:'portfolio-contact'};
    const result=await contacts.insertOne(contact);
    let sheetSynced=false;
    try{sheetSynced=await writeToGoogleSheet({...contact,mongodbId:String(result.insertedId)})}catch(error){console.error('[google-sheets]',error.message)}
    return sendJson(res,201,{ok:true,id:result.insertedId,sheetSynced});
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
  mongoClient=new MongoClient(process.env.MONGODB_URI||mongoUri,{serverSelectionTimeoutMS:3000});
  try{await mongoClient.connect();contacts=mongoClient.db(process.env.MONGODB_DB||dbName).collection(process.env.MONGODB_COLLECTION||collectionName);console.log(`MongoDB connected: ${process.env.MONGODB_DB||dbName}.${process.env.MONGODB_COLLECTION||collectionName}`)}catch(error){console.warn(`MongoDB unavailable: ${error.message}`);console.warn('The site will still run, but contact submissions will be rejected until MongoDB is available.')}
  http.createServer(requestHandler).listen(port,()=>console.log(`Portfolio running at http://localhost:${port}`));
}
start();

