import http from 'node:http';
import {readFileSync} from 'node:fs';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {State,fixture} from './state.mjs';
const html=readFileSync(new URL('./index.html',import.meta.url));
const demo=process.argv.includes('--demo'),run=demo?'offline-demo':process.env.SA_RUN_ID;
if(!run)throw Error('Set SA_RUN_ID, or use --demo');
const key=process.env.SA_EVENT_KEY||randomBytes(32).toString('hex');
const state=new State(run),clients=new Set();let dirty=false;
const packet=()=>`id: ${state.version}\ndata: ${JSON.stringify({...state.snapshot(),source:demo?'SIMULATED':'LOCAL INGEST (UNVERIFIED)',budgetVerified:false})}\n\n`;
function publish(){if(!dirty)return;dirty=false;const data=packet();for(const res of clients){if(!res.write(data)){clients.delete(res);res.destroy();}}}
const timer=setInterval(publish,100);timer.unref();
const heartbeat=setInterval(()=>{for(const res of clients)if(!res.write(': heartbeat\n\n')){clients.delete(res);res.destroy();}},15000);heartbeat.unref();
const auth=req=>{const a=Buffer.from(req.headers.authorization||''),b=Buffer.from('Bearer '+key);return a.length===b.length&&timingSafeEqual(a,b);};
const server=http.createServer(async(req,res)=>{
  const port=server.address().port;
  if(req.headers.host!==`127.0.0.1:${port}`|| (req.headers.origin&&req.headers.origin!==`http://127.0.0.1:${port}`)){res.writeHead(403).end();return;}
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method==='GET'&&req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");res.end(html);return;}
  if(req.method==='GET'&&req.url==='/snapshot'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({...state.snapshot(),source:demo?'SIMULATED':'LOCAL INGEST (UNVERIFIED)',budgetVerified:false}));return;}
  if(req.method==='GET'&&req.url==='/events'){
    if(clients.size>=32){res.writeHead(503).end();return;}
    res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive','X-Accel-Buffering':'no'});clients.add(res);res.on('close',()=>clients.delete(res));if(!res.write(packet())){clients.delete(res);res.destroy();}return;
  }
  if(req.method==='POST'&&req.url==='/ingest'){
    if(demo||!auth(req)){res.writeHead(403).end();return;}
    try{let size=0,parts=[];for await(const chunk of req){size+=chunk.length;if(size>4096){res.writeHead(413).end();return;}parts.push(chunk);}const e=JSON.parse(Buffer.concat(parts));if(!state.apply(e)){res.writeHead(409).end();return;}dirty=true;res.writeHead(202).end();}catch{res.writeHead(400).end();}return;
  }
  res.writeHead(404).end();
});
server.requestTimeout=5000;server.headersTimeout=5000;server.maxConnections=64;
server.listen(Number(process.env.PORT||8787),'127.0.0.1',()=>{console.log(`Dashboard: http://127.0.0.1:${server.address().port}`);if(!demo&&!process.env.SA_EVENT_KEY)console.log('Generated local ingest key (set SA_EVENT_KEY before integration; not printed).');});
if(demo){const events=fixture(80);let i=0;setInterval(()=>{for(let j=0;j<11&&i<events.length;j++,i++){if(state.apply(events[i]))dirty=true;}},100).unref();}
