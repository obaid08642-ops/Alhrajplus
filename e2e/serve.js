// Zero-dependency static server for the CRA build with SPA fallback.
// Usage: node serve.js [port]   (env: E2E_BUILD_DIR, PORT)
const http=require('http'),fs=require('fs'),path=require('path');
const port=Number(process.argv[2]||process.env.PORT||4173);
const root=path.resolve(process.env.E2E_BUILD_DIR||path.join(__dirname,'..','frontend','build'));
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon','.webmanifest':'application/manifest+json','.woff2':'font/woff2','.map':'application/json','.txt':'text/plain','.xml':'application/xml'};
if(!fs.existsSync(path.join(root,'index.html'))){console.error('No build at '+root+' — run: (cd frontend && npx craco build)');process.exit(1);}
http.createServer((req,res)=>{
  let url;
  try{url=decodeURIComponent((req.url||'/').split('?')[0]);}
  catch(_){res.writeHead(400);return res.end('bad request');}
  let file=path.join(root,url);
  // Prefix check needs the separator: root=/x/build would otherwise
  // also match the sibling /x/build-evil via /../build-evil/...
  if(file!==root&&!file.startsWith(root+path.sep)) {res.writeHead(403);return res.end();}
  if(!fs.existsSync(file)||fs.statSync(file).isDirectory()){
    // Real missing asset files 404; app routes fall back to index.html.
    if(path.extname(url)){res.writeHead(404);return res.end('not found');}
    file=path.join(root,'index.html');
  }
  res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store'});
  fs.createReadStream(file).pipe(res);
}).listen(port,'127.0.0.1',()=>console.log(`e2e static server http://127.0.0.1:${port} <- ${root}`));
