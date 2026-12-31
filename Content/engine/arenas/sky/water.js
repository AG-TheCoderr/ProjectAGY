import * as T from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { common, finish } from './surfaces.js';
import { SHRINE_SCALE, DEPTH } from './ShrineLayout.js';
import { createWakes } from './Wakes.js';

// Subdivide only the pool polygon, preserving the uploaded shoreline.
function surfaceGrid(source, steps) {
    const positions = [],
        indices = [];
    const a = new T.Vector3(),
        b = a.clone(),
        c = a.clone();
    const at = (i) => source.index.getX(i);
    for (let i = 0; i < source.index.count; i += 3) {
        a.fromBufferAttribute(source.attributes.position, at(i));
        b.fromBufferAttribute(source.attributes.position, at(i + 1)).sub(a);
        c.fromBufferAttribute(source.attributes.position, at(i + 2)).sub(a);
        for (let j = 0; j <= steps; j++)
            for (let k = 0; k <= steps - j; k++) {
                const idx = positions.length / 3,
                    next = idx + steps - j + 1;
                positions.push(a.x + (b.x * j + c.x * k) / steps, -a.z - (b.z * j + c.z * k) / steps, 0);
                if (j + k < steps) indices.push(idx, next, idx + 1);
                if (j + k < steps - 1) indices.push(idx + 1, next, next + 1);
            }
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    return geo;
}
const shader = {
    uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
    vertexShader: `
 uniform mat4 textureMatrix;
 uniform float clock;
 uniform sampler2D wakeMap;
 uniform vec4 wakeFrame;
 uniform bool rippling;
 varying vec4 m;
 varying vec3 p;
 void main(){
   m=textureMatrix*vec4(position,1.);
   p=(modelMatrix*vec4(position,1.)).xyz;
   float a=dot(p.xz,vec2(.23,.14))-clock*.98;
   float b=dot(p.xz,vec2(-.17,.37))-clock*1.38;
   p.xz+=.018*vec2(cos(a),cos(b));
   p.y+=.019*sin(a)+.011*sin(b);
   if(rippling){
    vec4 wake=texture2D(wakeMap,(p.xz-wakeFrame.xy)*wakeFrame.zw+.5);
    p.y+=.156*wake.a-.23*min(wake.r,min(wake.g,wake.b));
   }
   gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
 }`,
    fragmentShader:
        common +
        `
 uniform sampler2D tDiffuse,slate,wave;
 uniform vec3 runner;
 uniform vec3 opponent;
 uniform sampler2D wakeMap;
 uniform vec4 wakeFrame;
 uniform bool rippling;
 uniform float planar;
 varying vec4 m;
 varying vec3 p;

 float contactAt(vec3 feet){
  vec2 delta=p.xz-feet.xz;
  float height=max(0.,feet.y);
  if(dot(delta,delta)>160.)return 0.;
  float t=sat(dot(delta,vec2(.36,.93))*.12);
  vec2 line=delta-vec2(2.93,7.45)*t;
  return max(exp(-dot(delta,delta)*.8),exp(-dot(line,line)*.7)*(1.-t))*exp(-height*.45);
 }
 void main(){
  vec3 v=normalize(cameraPosition-p);
  vec2 uv=p.xz;
  vec4 surf=texture2D(wave,uv*.017+clock*vec2(.017,.008));
  vec4 rip=texture2D(wave,uv.yx*.037+clock*vec2(.011,-.012));
  vec3 b=texture2D(basin,uv/${160 * SHRINE_SCALE}+.5).rgb;
  float shelter=.87-.55*b.r;
  vec2 slope=(surf.rg-.5)*.051+(rip.rg-.5)*.032;
  float spray=0.;
  slope-=.019*vec2(.23,.14)*cos(dot(uv,vec2(.23,.14))-clock*.98);
  slope-=.011*vec2(-.17,.37)*cos(dot(uv,vec2(-.17,.37))-clock*1.38);
  vec2 localWake=(uv-wakeFrame.xy)*wakeFrame.zw;
  if(rippling && max(abs(localWake.x),abs(localWake.y))<.5){
   vec4 wake=texture2D(wakeMap,localWake+.5);
   slope+=(wake.rg-wake.bb)*.42;
   if(wake.a>.012){
    // Break the aerated lip into flecks with the existing caustic map.
    vec4 cells=texture2D(wave,uv*.29+slope*.11+clock*vec2(.017,-.04));
    float foam=smoothstep(.27,.78,cells.a+.43*cells.b+.22*rip.a);
    spray=wake.a*(.26+.94*foam);
   }
  }
  float coast=smoothstep(.12,.93,b.b);
  float fringe=coast*smoothstep(.37,.72,surf.a+sin(clock*1.8+uv.y)*.069);
  vec3 n=normalize(vec3(slope.x,1.,slope.y));
  vec3 ref=reflect(-v,n);
  vec3 reflection;
  if(planar>.5 && m.w>0.){
    vec2 st=m.xy/m.w;
    st+=slope*vec2(.65,1.04)*(.45+v.y);
    reflection=texture2D(tDiffuse,clamp(st,.002,.998)).rgb;
  }else{
    ref.y=abs(ref.y);
    reflection=skyColor(ref);
  }
  vec2 refr=uv-v.xz*${DEPTH}/max(.15,v.y+.52)+slope*2.7;
  vec3 stone=texture2D(slate,refr*.026).rgb;
  float depth=.54+.19*stone.b-.15*coast;
  vec3 bed=mix(vec3(.074,.17,.18),vec3(.315,.44,.408),stone.r);
  bed*=.36+stone.r*.94;
  float occlusion=max(contactAt(runner),contactAt(opponent));
  float light=(1.-b.r*.71)*(1.-b.g*.52)*(1.-occlusion*.84);
  bed*=mix(vec3(.51,.68,.83),vec3(1.51,1.19,.81),light);
  // Two refracted light patterns converge on the bed, fading in shadow.
  float a=texture2D(wave,refr*.031+slope*.17+clock*vec2(-.017,.008)).b;
  float b2=texture2D(wave,refr.yx*.042-slope*.21+clock*vec2(.009,.012)).b;
  float focus=(min(a,b2)*1.65+.18*(a+b2))*(1.-.54*spray);
  bed+=vec3(.42,.61,.48)*focus*light*(.48+.52*stone.g);
  vec3 trans=exp(-vec3(1.86,.685,.45)*depth/max(.12,v.y));
  bed=mix(vec3(.012,.133,.167)*(.44+.63*light),bed,trans);
  float fresnel=.14+.76*pow(1.-sat(dot(n,v)),3.1);
  fresnel*=1.-.24*occlusion;
  vec3 c=mix(bed,reflection*vec3(.79,.91,.98),fresnel);
  c=mix(c,vec3(.79,.97,1.03),smoothstep(.05,.84,spray)*.68);
  float spark=pow(sat(dot(ref,sun)),1350.);
  c+=vec3(2.4,1.25,.45)*spark*shelter;
  c+=vec3(.32,.65,.72)*(spray*.28+fringe*.55)*(.11+1.3*rip.a);
  gl_FragColor=vec4(air(c,p),1.);
  ${finish}
 }`
};

export function water(map, U, renderer, grove) {
    const lake = map.getObjectByName('Lake');
    const wakes = createWakes(U);
    const geo = surfaceGrid(lake.geometry, renderer.capabilities.isWebGL2 ? 26 : 12);
    lake.geometry.dispose();
    map.remove(lake);
    lake.material.dispose();
    const surface = new Reflector(geo, {
        shader,
        multisample: 0,
        textureWidth: 16,
        textureHeight: 16,
        clipBias: 0.0008
    });
    surface.name = 'Mirror pool';
    surface.position.y = DEPTH;
    surface.rotation.x = -Math.PI / 2;
    surface.material.side = T.DoubleSide;
    surface.material.forceSinglePass = true;

    const planar = { value: 0 },
        canMirror = renderer.extensions.has('EXT_color_buffer_float');
    Object.assign(surface.material.uniforms, U, { planar });
    const render = surface.onBeforeRender;
    const below = ['Crag', 'Falls'].map((name) => map.getObjectByName(name));
    // The opaque water shader already renders the refracted floor.
    map.getObjectByName('Bed').visible = false;
    let quality = 1;
    surface.renderOrder = -1;
    surface.onBeforeRender = function (r, s, c) {
        if (!planar.value) return;
        for (const obj of below) obj.visible = false;
        grove.reflection();
        try {
            render.call(this, r, s, c);
        } finally {
            for (const obj of below) obj.visible = true;
            grove.quality(quality);
        }
    };
    map.add(surface);

    return {
        quality(level, aspect) {
            quality = level;
            wakes.quality(level);
            planar.value = canMirror && level > 0 ? 1 : 0;
            const w = planar.value ? Math.min(renderer.domElement.width, level === 2 ? 1024 : 640) : 4;
            surface.getRenderTarget().setSize(w, Math.min(1024, Math.max(1, Math.round(w / aspect))));
        },

        prepare() {
            wakes.prepare(renderer);
        },
        drop: wakes.drop,
        reset: wakes.reset,
        dispose() {
            wakes.dispose();
            surface.getRenderTarget().dispose();
        }
    };
}
