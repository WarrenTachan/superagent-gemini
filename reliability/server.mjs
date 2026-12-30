// Local, read-only mock trace playback. Does not contact any provider or cloud.
import http from 'node:http';
import {readFileSync} from 'node:fs';
const traces=JSON.parse(readFileSync(new URL('./trace.json',import.meta.url),'utf8'));
const html=readFileSync(new URL('./index.html',import.meta.url));
const clients=new Set();
const server=http.createServer((req,res)=>{
 const port=server.address().port,origin=`http://127.0.0.1:${port}`;
 if(req.headers.host!==`127.0.0.1:${port}`||(req.headers.origin&&req.headers.origin!==origin)){res.writeHead(403).end();return;}
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
 if(req.method!=='GET'){res.writeHead(405).end();return;}
 const u=new URL(req.url,origin);
 if(u.pathname==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");res.end(html);return;}
 if(u.pathname==='/scenarios'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(Object.fromEntries(Object.entries(traces).map(([k,{frames,...summary}])=>[k,summary]))));return;}
 if(u.pathname==='/events'){
  const scenario=u.searchParams.get('scenario')||'two_down';
  if(!Object.hasOwn(traces,scenario)){res.writeHead(404).end();return;}
  if(clients.size>=32){res.writeHead(503).end();return;}
  const frames=traces[scenario].frames;
  const id=req.headers['last-event-id'];const match=typeof id==='string'&&id.match(/^([a-z_]+):(\d+)$/);
  let i=match&&match[1]===scenario?Math.min(Number(match[2])+1,frames.length-1):0;
  res.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no','Connection':'keep-alive'});clients.add(res);
  let timer;function close(){clearInterval(timer);clients.delete(res);if(!res.destroyed)res.end()};res.on('close',()=>{clearInterval(timer);clients.delete(res)});
  function send(){if(i>=frames.length){if(!res.write(': finished\n\n'))close();return;}const frame=frames[i];if(!res.write(`id: ${scenario}:${i}\ndata: ${JSON.stringify({...frame,scenario,finished:i===frames.length-1})}\n\n`)){close();return;}i++;}
  timer=setInterval(send,250);send();return;
 }
 res.writeHead(404).end();
});
server.requestTimeout=5000;server.headersTimeout=5000;server.maxConnections=64;
server.listen(Number(process.env.PORT||8788),'127.0.0.1',()=>console.log(`Reliability preview: http://127.0.0.1:${server.address().port}`));
