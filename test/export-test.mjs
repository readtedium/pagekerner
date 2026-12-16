/** Compile exported Typst with the real compiler and report diagnostics. */
import { readFileSync, writeFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { ROOT as root, TYPST, work, skipAll, NEED_TYPST } from './env.mjs';
if (!TYPST) skipAll(NEED_TYPST);
const VERIFY = work('verify');
globalThis.document={fonts:{add(){}}}; globalThis.FontFace=class{async load(){}};
globalThis.fetch=async(u)=>{const b=readFileSync(root+u);return{ok:true,arrayBuffer:async()=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)};};
const F=await import(pathToFileURL(root+'src/render/fonts.js')); await F.Fonts.load();
const D=await import(pathToFileURL(root+'src/doc/document.js'));
const E=await import(pathToFileURL(root+'src/export/typst.js'));
const U=await import(pathToFileURL(root+'src/core/units.js'));
const COL=await import(pathToFileURL(root+'src/core/color.js'));

// Build a document exercising many features.
const doc=new D.Document();
doc.data.meta.title='Export Test'; doc.data.meta.author='Tester';
const page=doc.pages[0];
const cr=doc.contentRect(page);
doc.transaction('build',()=>{
  // Title text frame
  const t1=doc.makeFrame('text',{x:cr.x,y:cr.y,w:cr.w,h:60});
  const s1=doc.story(t1.storyId);
  s1.blocks=[{id:'b1',paraStyle:doc.data.paraStyles[0].id,paraOverrides:{align:'left',outlineLevel:1},runs:[{id:'r1',text:'Annual Report 2026',charStyle:null,attrs:{font:'Work Sans',size:24,weight:700,fill:COL.hexToRgb('#1a3d6d')}}]}];
  doc.addFrame(page.id,t1);
  // Body copy, justified, 2 columns
  const t2=doc.makeFrame('text',{x:cr.x,y:cr.y+80,w:cr.w,h:300},{text:{columns:2,gutter:14,inset:{top:0,left:0,right:0,bottom:0}}});
  const s2=doc.story(t2.storyId);
  s2.blocks=[
    {id:'b2',paraStyle:doc.data.paraStyles[0].id,paraOverrides:{align:'justify',firstIndent:0,spaceAfter:6},runs:[{id:'r2',text:'Typography is the art and technique of arranging type to make written language legible, readable and appealing when displayed. The arrangement of type involves selecting typefaces, point sizes, line lengths, line spacing, and letter spacing. It also includes adjusting the space between pairs of letters and the overall colour of a block of text on the page. Good typography is invisible: the reader notices the meaning, not the machinery that carries it across the page.',charStyle:null,attrs:{font:'Libertinus Serif',size:10}}]},
    {id:'b3',paraStyle:doc.data.paraStyles[0].id,paraOverrides:{align:'justify',firstIndent:12},runs:[
      {id:'r3',text:'Bold and italic ',charStyle:null,attrs:{font:'Libertinus Serif',size:10,weight:700}},
      {id:'r4',text:'combine freely',charStyle:null,attrs:{font:'Libertinus Serif',size:10,style:'italic'}},
      {id:'r5',text:', as do ',charStyle:null,attrs:{font:'Libertinus Serif',size:10}},
      {id:'r6',text:'small caps',charStyle:null,attrs:{font:'Libertinus Serif',size:10,case:'smallcaps'}},
      {id:'r7',text:' and tracking.',charStyle:null,attrs:{font:'Libertinus Serif',size:10,tracking:0.5}},
    ]},
  ];
  doc.addFrame(page.id,t2);
  // Shapes
  doc.addFrame(page.id,doc.makeFrame('rect',{x:cr.x,y:cr.y+400,w:120,h:60},{props:{fill:COL.cmyk(100,0,0,0),cornerRadius:6,stroke:COL.cmyk(0,0,0,100),strokeWeight:1}}));
  doc.addFrame(page.id,doc.makeFrame('ellipse',{x:cr.x+140,y:cr.y+400,w:80,h:60},{props:{fill:COL.hexToRgb('#e94f37')}}));
  doc.addFrame(page.id,doc.makeFrame('line',{x:cr.x,y:cr.y+480,w:cr.w,h:0},{props:{stroke:COL.cmyk(0,0,0,100),strokeWeight:0.75,dash:'dashed'}}));
  // Table
  const tb=doc.makeFrame('table',{x:cr.x,y:cr.y+500,w:cr.w,h:80});
  tb.table.cells={'0,0':{text:'Quarter'},'0,1':{text:'Revenue'},'0,2':{text:'Growth'},'1,0':{text:'Q1'},'1,1':{text:'$1.2M'},'1,2':{text:'+8%'},'2,0':{text:'Q2'},'2,1':{text:'$1.4M'},'2,2':{text:'+16%'}};
  doc.addFrame(page.id,tb);
  // Math
  doc.addFrame(page.id,doc.makeFrame('math',{x:cr.x,y:cr.y+600,w:200,h:30}));
});
const ex=new E.TypstExporter(doc);
const {source,assets,warnings}=ex.export();
writeFileSync(VERIFY+'/export1.typ',source);
console.log('--- source length',source.length,'warnings',warnings.length);
warnings.forEach(w=>console.log('  WARN:',w));
// compile with real typst CLI
const {execFileSync}=await import('child_process');
try{
  execFileSync(TYPST,['compile','--font-path',root+'vendor/fonts',VERIFY+'/export1.typ',VERIFY+'/export1.pdf'],{stdio:'pipe'});
  console.log('COMPILE OK');
}catch(e){ console.log('COMPILE FAIL\n'+(e.stderr?.toString()||e.message).slice(0,3000)); }
