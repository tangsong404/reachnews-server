/** Host-side HTTP proxy. The sandbox has no network except this private Unix-socket bridge. */
import http from 'node:http';
import net from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';

export function publicAddress(address) {
  if (net.isIP(address) === 4) {
    const [a,b,c] = address.split('.').map(Number);
    return !(a===0 || a===10 || a===127 || a>=224 || (a===100 && b>=64 && b<=127) || (a===169 && b===254) || (a===172 && b>=16 && b<=31) || (a===192 && (b===168 || (b===0 && (c===0 || c===2)) || (b===88 && c===99))) || (a===198 && (b===18 || b===19 || (b===51 && c===100))) || (a===203 && b===0 && c===113));
  }
  if (net.isIP(address) !== 6 || address.includes('.')) return false;
  // Public global unicast only; this intentionally rejects IPv4-mapped, NAT64,
  // local, multicast and reserved ranges rather than trying to enumerate all of them.
  const first=parseInt(address.split(':')[0],16);
  if (!Number.isFinite(first) || first<0x2000 || first>0x3fff) return false;
  const second=parseInt(address.split(':')[1]||'0',16);
  // IANA special-purpose blocks in 2001::/23, documentation and 6to4.
  if (first===0x2001 && (second<0x0200 || second===0x0db8)) return false;
  if (first===0x2002 || first===0x3fff) return false;
  return true;
}
export async function resolvePublicTarget(host, port, { lookup = dnsLookup, allowTestTarget } = {}) {
  const name=host.replace(/^\[|\]$/g,'').toLowerCase().replace(/\.$/,'');
  if (!name || name.length>253 || /[\x00-\x20/@\\%]/.test(name)) throw new Error('目标主机不合法');
  const testing = allowTestTarget?.(name, Number(port)) === true;
  if (!testing && ![80,443].includes(Number(port))) throw new Error('采集出口只允许 HTTP/HTTPS 标准端口');
  if (!testing && (name==='localhost' || name.endsWith('.localhost') || name.endsWith('.local') || name.endsWith('.internal') || name.endsWith('.lan') || name==='metadata.google.internal')) throw new Error('禁止访问内部网络');
  let timer;
  const results = net.isIP(name) ? [{ address:name,family:net.isIP(name) }] : await Promise.race([
    lookup(name,{all:true,verbatim:true}),
    new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('采集出口 DNS 超时')),5000);}),
  ]).finally(()=>clearTimeout(timer));
  if (!results.length || results.some(r=>!testing && !publicAddress(r.address))) throw new Error('禁止访问非公网地址');
  // Dial the validated IP, never resolve it again at connect time (DNS rebinding).
  return { ...results[0], host:name, port:Number(port) };
}
export async function startCollectorEgress(socketPath, options={}) {
  const sockets=new Set(); const clients=new Set(); const maxBytes=options.maxBytes ?? 30*1024*1024;
  let transferred=0; let closed=false;
  const track=s=>{if(sockets.size>=32){s.destroy();return s;}sockets.add(s);s.on('error',()=>{});s.once('close',()=>sockets.delete(s));s.setTimeout(30000,()=>s.destroy());return s;};
  const count=(chunk,s)=>{transferred+=chunk.length;if(transferred>maxBytes){closed=true;s.destroy();for(const c of clients)c.destroy();for(const socket of sockets)socket.destroy();}};
  const server=http.createServer(async(req,res)=>{
    let upstream;
    try {
      if (closed) throw new Error('采集出口已关闭');
      const url=new URL(req.url);
      if (url.protocol!=='http:' || url.username || url.password) throw new Error('代理仅支持公网 HTTP 或 HTTPS CONNECT');
      const target=await resolvePublicTarget(url.hostname,url.port||80,options);
      if(closed || req.destroyed) return;
      const headers={...req.headers,host:url.host};
      for(const key of ['proxy-authorization','proxy-connection','connection','upgrade','keep-alive','transfer-encoding','trailer','te']) delete headers[key];
      upstream=http.request({hostname:target.address,family:target.family,port:target.port,path:url.pathname+url.search,method:req.method,headers,agent:false,timeout:30000},response=>{
        res.writeHead(response.statusCode,response.headers);
        response.on('error',()=>res.destroy());response.on('aborted',()=>res.destroy());
        response.on('data',b=>count(b,response));response.pipe(res);
      });
      clients.add(upstream);upstream.once('close',()=>clients.delete(upstream));
      upstream.on('timeout',()=>upstream.destroy());upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end('采集出口请求失败');});
      req.on('data',b=>count(b,upstream));req.pipe(upstream);
      res.once('close',()=>upstream.destroy());
    } catch {
      if(!res.headersSent)res.writeHead(403);res.end('采集出口拒绝该目标');
    }
  });
  server.on('connection',track);
  server.on('clientError',(_e,s)=>s.destroy());
  server.on('connect',async(req,client,head)=>{
    let upstream;
    try {
      if(closed || !/^(?:\[[0-9a-f:]+\]|[a-z0-9._-]+):\d{1,5}$/i.test(req.url)) throw new Error('CONNECT 目标无效');
      const url=new URL('https://'+req.url);
      const target=await resolvePublicTarget(url.hostname,url.port||443,options);
      if(closed || client.destroyed)return;
      upstream=track(net.connect({host:target.address,family:target.family,port:target.port}));
      upstream.once('connect',()=>{
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if(head.length){count(head,upstream);if(!upstream.destroyed)upstream.write(head);}
        client.on('data',b=>count(b,client));upstream.on('data',b=>count(b,upstream));
        client.pipe(upstream);upstream.pipe(client);
      });
      upstream.once('error',()=>client.destroy());client.once('close',()=>upstream.destroy());upstream.once('close',()=>client.destroy());
    } catch { client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); }
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve);});
  return { async close(){ closed=true;for(const c of clients)c.destroy();for(const s of sockets)s.destroy();await new Promise(resolve=>server.close(resolve)); }, get transferred(){return transferred;} };
}
