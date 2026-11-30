import {mkdirSync,writeFileSync} from 'node:fs';
const rate=22050, dir=new URL('../src-tauri/resources/sounds/',import.meta.url);
mkdirSync(dir,{recursive:true});
const presets={soft:[[0,660,.3],[.12,880,.42]],click:[[0,1046,.13]],notes:[[0,587,.22],[.19,784,.34]]};
for(const [name,notes] of Object.entries(presets)){
 const count=Math.ceil(Math.max(...notes.map(([s,,d])=>s+d))*rate), out=Buffer.alloc(44+count*2);
 out.write('RIFF');out.writeUInt32LE(out.length-8,4);out.write('WAVEfmt ',8);out.writeUInt32LE(16,16);out.writeUInt16LE(1,20);out.writeUInt16LE(1,22);out.writeUInt32LE(rate,24);out.writeUInt32LE(rate*2,28);out.writeUInt16LE(2,32);out.writeUInt16LE(16,34);out.write('data',36);out.writeUInt32LE(count*2,40);
 for(let i=0;i<count;i++){let v=0;for(const [s,f,d] of notes){const t=i/rate-s;if(t>=0&&t<d)v+=.14*Math.sin(2*Math.PI*f*t)*Math.min(1,t/.012)*Math.pow(1-t/d,2);}out.writeInt16LE(Math.round(v*32767),44+i*2);}
 writeFileSync(new URL(`${name}.wav`,dir),out);
 console.log(`${name}: ${out.length} bytes`);
}
