// Basic local color-key and editable source-coordinate mask. No semantic segmentation.
export type MaskStroke={mode:"erase"|"restore";radius:number;points:[number,number][]};
export type ImageCutout={color:string|null;tolerance:number;strokes:MaskStroke[];background:{kind:"transparent"|"color"|"image";color:string;dataUrl?:string}};
export const emptyCutout=():ImageCutout=>({color:null,tolerance:30,strokes:[],background:{kind:"transparent",color:"#ffffff"}});
export function sourcePoint(clientX:number,clientY:number,rect:{left:number;top:number;width:number;height:number},e:{rotation:number;flipX:boolean;flipY:boolean;x:number;y:number;cropWidth:number;cropHeight:number},sw:number,sh:number):[number,number]|null {
 const u=(clientX-rect.left)/rect.width,v=(clientY-rect.top)/rect.height;if(!Number.isFinite(u)||!Number.isFinite(v)||u<0||u>1||v<0||v>1)return null;
 const quarter=e.rotation%180!==0,rw=quarter?sh:sw,rh=quarter?sw:sh,rx=(e.x+u*e.cropWidth)*rw/100-rw/2,ry=(e.y+v*e.cropHeight)*rh/100-rh/2,a=e.rotation*Math.PI/180;
 const x=(Math.cos(a)*rx+Math.sin(a)*ry)*(e.flipX?-1:1)+sw/2,y=(-Math.sin(a)*rx+Math.cos(a)*ry)*(e.flipY?-1:1)+sh/2;
 return [Math.max(0,Math.min(1,x/sw)),Math.max(0,Math.min(1,y/sh))];
}
export function applyCutout(image:HTMLImageElement,cut:ImageCutout,background?:HTMLImageElement|null, maxSide?:number):HTMLCanvasElement {
 if(cut.strokes.length>2000||cut.strokes.some(s=>!Number.isFinite(s.radius)||s.radius<=0||s.radius>.5||s.points.length>10000||s.points.some(p=>p.length!==2||p.some(n=>!Number.isFinite(n)||n<0||n>1)))||!Number.isFinite(cut.tolerance)||cut.tolerance<0||cut.tolerance>255)throw Error("Invalid mask");
 const out=document.createElement("canvas");const scale=maxSide?Math.min(1,maxSide/Math.max(image.naturalWidth,image.naturalHeight)):1;out.width=Math.max(1,Math.round(image.naturalWidth*scale));out.height=Math.max(1,Math.round(image.naturalHeight*scale));const c=out.getContext("2d");if(!c)throw Error("Canvas unavailable");c.drawImage(image,0,0,out.width,out.height);
 const mask=document.createElement("canvas");mask.width=out.width;mask.height=out.height;const m=mask.getContext("2d");if(!m)throw Error("Canvas unavailable");m.fillStyle="white";m.fillRect(0,0,mask.width,mask.height);
 if(cut.color){if(!/^#[a-f0-9]{6}$/i.test(cut.color))throw Error("Invalid color");const target=[1,3,5].map(n=>parseInt(cut.color!.slice(n,n+2),16)),pixels=c.getImageData(0,0,out.width,out.height),alpha=m.getImageData(0,0,out.width,out.height);for(let i=0;i<pixels.data.length;i+=4){if(Math.max(Math.abs(target[0]-pixels.data[i]),Math.abs(target[1]-pixels.data[i+1]),Math.abs(target[2]-pixels.data[i+2]))<=cut.tolerance)alpha.data[i+3]=0;}m.putImageData(alpha,0,0);}
 for(const stroke of cut.strokes){const radius=stroke.radius*Math.min(out.width,out.height);m.globalCompositeOperation=stroke.mode==="erase"?"destination-out":"source-over";m.strokeStyle="white";m.fillStyle="white";m.lineWidth=radius*2;m.lineCap="round";m.lineJoin="round";m.beginPath();stroke.points.forEach(([x,y],i)=>{if(i===0)m.moveTo(x*out.width,y*out.height);else m.lineTo(x*out.width,y*out.height);});m.stroke();for(const [x,y] of stroke.points){m.beginPath();m.arc(x*out.width,y*out.height,radius,0,2*Math.PI);m.fill();}}
 c.globalCompositeOperation="destination-in";c.drawImage(mask,0,0);c.globalCompositeOperation="destination-over";
 if(cut.background.kind==="color"){if(!/^#[a-f0-9]{6}$/i.test(cut.background.color))throw Error("Invalid color");c.fillStyle=cut.background.color;c.fillRect(0,0,out.width,out.height);}
 if(cut.background.kind==="image"){if(!background)throw Error("Background unavailable");const scale=Math.max(out.width/background.naturalWidth,out.height/background.naturalHeight),w=background.naturalWidth*scale,h=background.naturalHeight*scale;c.drawImage(background,(out.width-w)/2,(out.height-h)/2,w,h);}
 return out;
}
