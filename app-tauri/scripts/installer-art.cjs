// Regenerate NSIS artwork from the same local assets used on the intro screen.
// Run from app-tauri with PLAYWRIGHT_MODULE set to the development Playwright directory.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const asset = (file,type) => 'data:image/'+type+';base64,'+fs.readFileSync('public/'+file).toString('base64');
async function make() {
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try {
    const page=await browser.newPage();
    const dragon=fs.readFileSync("public/dragonwilds-sync.svg","utf8").replace(/<rect[^>]+>/g,"");
    const images=[asset('helpy/backgrounds/page_bg_raw.jpg','jpeg'),asset('rsdw/dragonwilds-wordmark.png','png'),
      'data:image/svg+xml;base64,'+Buffer.from(dragon).toString('base64')];
    for (const [file,width,height] of [['welcome',492,942],['header',450,171]]) {
      const data=await page.evaluate(async({width:w,height:h,images})=>{
        const [scene,logo,mark]=await Promise.all(images.map(async src=>{const image=new Image();image.src=src;await image.decode();return image;}));
        const canvas=document.createElement("canvas");canvas.width=w;canvas.height=h;
        const ctx=canvas.getContext("2d");
        const tall=h>w;
        const scale=Math.max(w/scene.width,h/scene.height);
        ctx.drawImage(scene,(w-scene.width*scale)*.5,(h-scene.height*scale)*.5,scene.width*scale,scene.height*scale);
        const shade=ctx.createLinearGradient(0,0,0,h);
        shade.addColorStop(0,"#0b0d18aa");shade.addColorStop(.45,"#090b14a0");shade.addColorStop(1,"#070912f5");
        ctx.fillStyle=shade;ctx.fillRect(0,0,w,h);
        ctx.shadowColor="#010106";ctx.shadowBlur=14;
        if(tall){
          ctx.drawImage(mark,w*.26,h*.27,w*.48,w*.48);
          const lh=w*.86*logo.height/logo.width;
          ctx.drawImage(logo,w*.07,h*.59-lh/2,w*.86,lh);
          ctx.fillStyle="#ffe6a4";ctx.textAlign="center";ctx.font='600 29px "Segoe UI"';
          ctx.fillText("S  Y  N  C",w*.5,h*.703);
          ctx.fillRect(w*.13,h*.691,72,1);ctx.fillRect(w*.87-72,h*.691,72,1);
          ctx.strokeStyle="#f4d09378";ctx.lineWidth=2;ctx.strokeRect(16,16,w-32,h-32);
        }else{
          ctx.drawImage(mark,14,17,134,134);
          const lh=256*logo.height/logo.width;
          ctx.drawImage(logo,160,(h-lh)/2,256,lh);
        }
        const rgba=ctx.getImageData(0,0,w,h).data;
        const stride=(w*3+3)&~3;
        let bytes="";
        for(let y=h-1;y>=0;y--){
          for(let x=0;x<w;x++){
            const n=4*(y*w+x);
            bytes+=String.fromCharCode(rgba[n+2],rgba[n+1],rgba[n]);
          }
          bytes+="\0".repeat(stride-w*3);
        }
        return btoa(bytes);
      },{width,height,images});
      const bytes=Buffer.from(data,'base64'), header=Buffer.alloc(54);
      header.write('BM');header.writeUInt32LE(54+bytes.length,2);header.writeUInt32LE(54,10);
      header.writeUInt32LE(40,14);header.writeUInt32LE(width,18);header.writeUInt32LE(height,22);
      header.writeUInt16LE(1,26);header.writeUInt16LE(24,28);header.writeUInt32LE(bytes.length,34);
      fs.writeFileSync('src-tauri/icons/setup-'+file+'.bmp',Buffer.concat([header,bytes]));
    }
  }finally{await browser.close();}
}
make().catch(e=>{console.error(e);process.exitCode=1});
