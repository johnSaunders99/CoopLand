const {createInterface}=require('node:readline');
const url=process.env.COOPLAND_MCP_URL,token=process.env.COOPLAND_MCP_TOKEN;
if(!url||!/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url)||!token)process.exit(1);
createInterface({input:process.stdin}).on('line',async line=>{let id=null;try{id=JSON.parse(line).id;const r=await fetch(url,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:line});if(!r.ok)throw Error();if(r.status!==202)process.stdout.write(JSON.stringify(await r.json())+'\n')}catch{if(id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32603,message:'Local transport unavailable'}})+'\n')}});
