import assert from "node:assert/strict";
import test from "node:test";
import { INK_COLORS, TOOL_DEFAULTS } from "../src/features/pdfs/annotations.ts";
import { NIGHT_INK_GLSL } from "../src/features/pdfs/folio/inkcontrast.js";
import { browserResult, renderBrowser, startVite } from "./browser-utils.mjs";

test("all six ink colors stay legible for pen, pencil, and highlighter on dark paper", { timeout: 60_000 }, async () => {
  const tools = ["pen", "pencil", "highlighter"].map((tool) => ({ tool, opacity: TOOL_DEFAULTS[tool].opacity }));
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;padding:16px;background:#151310;color:#eee;font:14px sans-serif}
    h1{font-size:18px}.colors{display:grid;grid-template-columns:repeat(6,120px);text-align:center}
    canvas{display:block;border:1px solid #555}#browser-result{display:none}
    .tools{display:flex;justify-content:space-between;width:720px;font-size:12px;margin-top:10px}
    </style></head><body><h1>Dark pages — all ink colors</h1>
    <div class="colors">${INK_COLORS.map((color) => `<span>${color.label}</span>`).join("")}</div>
    <canvas width="720" height="240"></canvas><div class="tools"><span>Top: pen (95%)</span><span>Middle: pencil (68%)</span><span>Bottom: highlighter (36%)</span></div>
    <pre id="browser-result"></pre><script>
    const output=document.getElementById('browser-result');
    try {
      const canvas=document.querySelector('canvas'), gl=canvas.getContext('webgl2',{preserveDrawingBuffer:true,antialias:false});
      if(!gl) throw new Error('WebGL2 unavailable');
      const vertex='#version 300 es\\nin vec2 position; out vec2 uv; void main(){uv=(position+1.0)*0.5;gl_Position=vec4(position,0,1);}';
      const fragment=${JSON.stringify(`#version 300 es
        precision highp float;
        in vec2 uv; uniform vec3 inkColor; uniform float opacity; uniform float thickness;
        out vec4 result;
        ${NIGHT_INK_GLSL}
        vec3 srgb(vec3 c) { return mix(12.92*c,1.055*pow(c,vec3(1.0/2.4))-0.055,step(vec3(0.0031308),c)); }
        void main(){
          vec3 night=vec3(0.0235,0.0225,0.021);
          if(uv.x>0.08 && uv.x<0.92 && abs(fract(uv.y*8.0)-0.5)<0.02) night=vec3(0.3);
          float coverage=1.0-smoothstep(thickness,thickness+0.01,abs(uv.y-(0.38+0.24*uv.x)));
          result=vec4(srgb(inkOnDarkPage(night,vec4(inkColor,opacity*coverage))),1.0);
        }`)};
      const compile=(kind,source)=>{const shader=gl.createShader(kind);gl.shaderSource(shader,source);gl.compileShader(shader);if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader));return shader;};
      const program=gl.createProgram();
      gl.attachShader(program,compile(gl.VERTEX_SHADER,vertex.replace('\\\\n','\\n')));gl.attachShader(program,compile(gl.FRAGMENT_SHADER,fragment));gl.linkProgram(program);
      if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW);
      const position=gl.getAttribLocation(program,'position');gl.enableVertexAttribArray(position);gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
      const linear=(v)=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;
      const luminance=(c)=>0.2126*c[0]+0.7152*c[1]+0.0722*c[2];
      const colors=${JSON.stringify(INK_COLORS)},tools=${JSON.stringify(tools)},samples=[];
      for(let row=0;row<tools.length;row++) for(let col=0;col<colors.length;col++) {
        const rgb=colors[col].value.slice(1).match(/../g).map(v=>linear(parseInt(v,16)/255));
        gl.viewport(col*120,(2-row)*80,120,80);gl.uniform3fv(gl.getUniformLocation(program,'inkColor'),rgb);
        gl.uniform1f(gl.getUniformLocation(program,'opacity'),tools[row].opacity);gl.uniform1f(gl.getUniformLocation(program,'thickness'),[0.035,0.025,0.12][row]);
        gl.drawArrays(gl.TRIANGLES,0,6);
        const pixel=new Uint8Array(4);gl.readPixels(col*120+60,(2-row)*80+40,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        const contrast=(luminance([...pixel].slice(0,3).map(v=>linear(v/255)))+0.05)/(luminance([0.0235,0.0225,0.021])+0.05);
        samples.push({tool:tools[row].tool,color:colors[col].label,contrast});
      }
      if(gl.getError()!==gl.NO_ERROR)throw new Error('WebGL drawing error');
      output.textContent=JSON.stringify({samples});
    } catch(error){output.textContent=JSON.stringify({error:String(error)});}
    </script></body></html>`;
  const result = browserResult(await renderBrowser({ html, width: 760, height: 380, screenshot: "test-results/reader-dark-ink.png" }));
  assert.equal(result.error, undefined);
  assert.equal(result.samples.length, 18);
  for (const sample of result.samples) assert.ok(sample.contrast >= 2, `${sample.tool}/${sample.color} fades into dark paper (${sample.contrast.toFixed(2)}:1)`);
});

test("mouse gestures at the page corner only start turns in reading mode", { timeout: 90_000 }, async () => {
  const server = await startVite();
  try {
    const result = browserResult(await renderBrowser({
      url: server.url + "/tests/fixtures/folio-ink.html", width: 500, height: 340,
    }));
    assert.equal(result.error, undefined);
    assert.deepEqual(result.turns, []);
    assert.equal(result.taps.length, 2);
    assert.ok(result.taps[0][2] < result.taps[1][2]);
    assert.deepEqual(result.strokes, [[3, "pen", 0.0005], [3, "pencil", 0.005], [3, "highlighter", 0.08]]);
    assert.equal(result.erased, 1);
    assert.deepEqual(result.gestures, [
      ["pen", 0, null], ["pencil", 0, null], ["highlighter", 0, null], ["eraser", 0, null],
      ["read", 1, "turn-pending"],
    ]);
  } finally { await server.stop(); }
});
