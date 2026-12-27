export function makeStoredZip(entries){
  const encoder=new TextEncoder();
  const ordered=[...entries].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  if(!ordered.length||ordered.length>1000)throw Error("Invalid archive entry count.");
  const seen=new Set();
  const crc=(bytes)=>{let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;};
  let offset=0,centralLength=0;
  const local=[],central=[];
  for(const {name,bytes} of ordered){
    if(!/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(name)||name.split("/").some(p=>p==="."||p==="..")||seen.has(name)||!(bytes instanceof Uint8Array)||bytes.length>10*1024*1024)throw Error("Invalid archive entry.");
    seen.add(name);const n=encoder.encode(name),sum=crc(bytes);
    const l=new Uint8Array(30+n.length),ld=new DataView(l.buffer);
    ld.setUint32(0,0x04034b50,true);ld.setUint16(4,20,true);ld.setUint16(6,0x0800,true);ld.setUint16(12,33,true);ld.setUint32(14,sum,true);ld.setUint32(18,bytes.length,true);ld.setUint32(22,bytes.length,true);ld.setUint16(26,n.length,true);l.set(n,30);
    const c=new Uint8Array(46+n.length),cd=new DataView(c.buffer);
    cd.setUint32(0,0x02014b50,true);cd.setUint16(4,20,true);cd.setUint16(6,20,true);cd.setUint16(8,0x0800,true);cd.setUint16(14,33,true);cd.setUint32(16,sum,true);cd.setUint32(20,bytes.length,true);cd.setUint32(24,bytes.length,true);cd.setUint16(28,n.length,true);cd.setUint32(42,offset,true);c.set(n,46);
    local.push(l,bytes);central.push(c);offset+=l.length+bytes.length;centralLength+=c.length;
  }
  const end=new Uint8Array(22),d=new DataView(end.buffer);d.setUint32(0,0x06054b50,true);d.setUint16(8,ordered.length,true);d.setUint16(10,ordered.length,true);d.setUint32(12,centralLength,true);d.setUint32(16,offset,true);
  const out=new Uint8Array(offset+centralLength+end.length);let cursor=0;for(const chunk of [...local,...central,end]){out.set(chunk,cursor);cursor+=chunk.length;}return out;
}
