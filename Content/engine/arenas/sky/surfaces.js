import * as T from 'three';

import { SHRINE_SCALE, GATE_Z } from './ShrineLayout.js';

export const finish = `
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
`;
export const common = `
uniform float clock;
uniform sampler2D grain,wood;
uniform sampler2D ridge;
uniform sampler2D basin;
const vec3 sun=vec3(-.349,.21823,-.9116);
float sat(float x){return clamp(x,0.,1.);}
vec2 skyUV(vec3 d){
 return vec2(.5+atan(d.x,-d.z)*.15915494,.5-asin(clamp(d.y,-1.,1.))*.31830989);
}
vec3 skyColor(vec3 d){
 vec3 p=texture2D(ridge,skyUV(d)).rgb;
 float a=sat(dot(d,sun));
 float disk=smoothstep(.9991,.99935,a);
 float glow=pow(a,26.);
 vec3 c=pow(max(p,vec3(.001)),vec3(2.2))*1.02;
 c+=vec3(1.14,.54,.20)*glow*.45;
 c+=vec3(1.52,.68,.26)*pow(a,175.);
 c+=vec3(9.,6.,2.05)*disk;
 return c;
}
vec3 air(vec3 c,vec3 p){
 vec3 dir=p-cameraPosition;
 float r=length(dir);
 float a=sat(dot(dir/max(.001,r),sun));
 float amount=1.-exp(-r*${0.00114 / SHRINE_SCALE});
 float high=1.-smoothstep(-52.,1.,p.y/${SHRINE_SCALE});
 amount+=high*(1.-amount)*.77;
 float warm=pow(a,6.);
 vec3 mist=mix(vec3(.34,.535,.66),vec3(1.11,.69,.45),warm);
 return mix(c,mist,sat(amount))+vec3(1.,.57,.26)*min(.28,r*${0.00127 / SHRINE_SCALE})*pow(a,18.);
}
`;
export function sky(scene, U) {
    const sky = new T.Mesh(
        new T.SphereGeometry(350, 36, 18),
        new T.ShaderMaterial({
            uniforms: U,
            side: T.BackSide,
            depthWrite: false,
            vertexShader: `varying vec3 ray;
  void main(){ray=position; gl_Position=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);gl_Position.z=gl_Position.w*.999999;}`,
            fragmentShader:
                common +
                `
  varying vec3 ray;
  void main(){
   vec3 dir=normalize(ray);
   vec3 c=skyColor(dir);
   // Wind moving between the lens and the distant mountain silhouettes.
   vec2 u=skyUV(dir);
   vec2 warp=vec2(u.x*12.+clock*.003,dir.y*2.5);
   float f=texture2D(grain,warp).r;
   float sheet=smoothstep(.49,.86,f)*exp(-abs(dir.y+.066)*11.);
   c=mix(c,vec3(.73,.853,.93),sheet*.47);
   gl_FragColor=vec4(c,1.);
   ${finish}
  }`
        })
    );
    sky.frustumCulled = false;
    sky.renderOrder = 12;
    sky.name = 'Mountain light';
    scene.add(sky);
}
const staticVert = `
uniform float clock;
varying vec3 P,N,C;
void main(){
 vec3 p=position;
 #if defined(REEDS) || defined(PAPER)
  float strength=.055;
  #ifdef REEDS
  strength=.042*max(0.,p.y-.7);
  #endif
  p.x+=strength*sin(p.x*.87+p.z*.072+clock*2.12);
  p.z+=strength*.5*sin(p.z*1.09+clock*2.86);
 #endif
 P=(modelMatrix*vec4(p,1.)).xyz;
 N=mat3(modelMatrix)*normal;
 C=color.rgb;
 gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);
}`;

const solid =
    common +
    `
varying vec3 P,N,C;
vec4 stoneAt(vec3 p,vec3 n){
 vec3 w=pow(abs(n),vec3(4.));
 w/=max(.0001,w.x+w.y+w.z);
 return texture2D(grain,p.zy)*w.x+texture2D(grain,p.zx)*w.y+texture2D(grain,p.xy)*w.z;
}
void main(){
 vec3 n=normalize(N);
 vec3 v=normalize(cameraPosition-P);
 vec3 base=C;
 vec3 key=normalize(vec3(-.63,.86,-1.64));
 float shiny=.08;
 #ifdef DISTANT
   vec3 c=base*(.53+.56*sat(dot(n,key)));
   float altitude=smoothstep(-43.,32.,P.y/${SHRINE_SCALE});
   vec3 fog=mix(vec3(.595,.74,.82),vec3(1.45,1.07,.77),pow(sat(-dot(v,sun)),6.));
   c=mix(c,fog,.91-altitude*.52);
 #else
  vec2 plane=P.xz+P.yy*vec2(.54,.86);
  vec4 detail=texture2D(grain,plane*.044);
  vec4 fine=texture2D(grain,plane*.246);
  float wet=1.-smoothstep(.55,1.23,P.y+(detail.r-.5)*.59);
  #if defined(BARK) || defined(SHRINE)
   // Align the grain with the crossbar, upright columns and vertical bark.
   vec3 side=abs(n.z)>.62?vec3(1.,0.,0.):vec3(0.,0.,1.);
   float across=dot(P,side);
   vec2 coords=vec2(across*.23,P.y*.085);
   #ifdef SHRINE
    if(P.y>${13.55 * SHRINE_SCALE}&&abs(P.z+${-GATE_Z})<${2.6 * SHRINE_SCALE})coords=vec2((P.y+.25*P.z)*.25,P.x*.067);
   #endif
   vec4 timber=texture2D(wood,coords);
   vec3 slope=side*(timber.r-.5)+vec3(0.,timber.g-.5,0.);
   #ifdef BARK
    base*=.42+1.11*timber.a+.19*detail.r;
    base=mix(base,vec3(.09,.13,.038),.74*smoothstep(.45,.7,detail.g)*(1.-smoothstep(3.,8.,P.y)));
    n=normalize(n+slope*1.64);
   #else
    float worn=smoothstep(.52,.73,detail.r*.67+.33*timber.a);
    base*=.68+.72*timber.b+.08*fine.g;
    base=mix(base,vec3(.225,.071,.028),.36*worn);
    n=normalize(n+slope*.42);
    shiny=.38-.29*worn;
   #endif
  #elif defined(GILT)
   shiny=1.;
   base*=1.35+.46*fine.r;
   vec3 env=skyColor(reflect(-v,n));
   base+=base*min(env,vec3(1.5))*.7;
  #elif defined(MOSS) || defined(REEDS)
   base*=.41+detail.g*.72+.83*fine.b;
  #elif defined(SHORE) || defined(TERRACES) || defined(CRAG)
   vec4 seam=stoneAt(P*.156,n);
   float vein=smoothstep(.42,.49,detail.a*.8+seam.g*.2);
   base*=.41+detail.g*.56+vein*.25+fine.b*.29;
   n=normalize(n+(seam.rgb-.5)*vec3(.20,.34,.21)+(fine.agr-.5)*.12);
   float moss=smoothstep(.50,.72,detail.r*.78+fine.r*.32)*smoothstep(.27,.72,n.y);
   base=mix(base,vec3(.101,.165,.045)*(.52+fine.b),moss*.92);
  #elif defined(CROWN)
   base*=.6+detail.r*.9;
  #endif
  float front=dot(n,key);
  float wrap=sat((front+.31)*.79);
  float up=n.y*.5+.5;
  vec3 ambient=mix(vec3(.27,.34,.42),vec3(.71,.935,1.08),up);
  vec3 c=base*(ambient+vec3(2.64,1.78,1.02)*wrap);
  c*=1.-.34*wet;
  #if defined(SHORE) || defined(TERRACES) || defined(BARK) || defined(SHRINE)
   float fresnel=pow(1.-sat(dot(n,v)),3.);
   c=mix(c,vec3(.22,.37,.412),wet*(.08+.27*fresnel));
   shiny+=wet*.34;
  #endif
  float roughness=clamp(.78-shiny*.41+.32*(detail.a-.5)-.41*wet,.12,1.);
  float gloss=pow(sat(dot(n,normalize(key+v))),mix(96.,9.,roughness));
  c+=gloss*(.23+wet*.7)*vec3(1.61,1.08,.71)*shiny;
  float rim=pow(1.-sat(dot(n,v)),3.)*sat(.3+front);
  c+=rim*vec3(.94,.58,.28)*shiny*.64;
  #if defined(PAPER) || defined(REEDS) || defined(CROWN)
   c+=base*pow(sat(dot(-v,key)),3.)*.76;
  #endif
  #ifdef GILT
   c+=base*vec3(.9,.45,.11)*(.32+1.6*rim)+pow(sat(dot(n,normalize(v+key))),10.)*vec3(2.,1.4,.56);
  #endif
  #ifdef FLAME
   c=vec3(6.,1.66,.26)*(1.+.04*sin(P.z*2.+clock*2.3));
  #endif
  c=air(c,P);
 #endif
 gl_FragColor=vec4(c,1.);
 ${finish}
}`;
const falls =
    common +
    `
varying vec3 P,N,C;
void main(){
 float s=abs(P.x)*.31+P.z*.24;
 vec4 f=texture2D(grain,vec2(s,P.y*.03+clock*.56));
 vec4 streak=texture2D(grain,vec2(s*.32,P.y*.083+clock*1.28));
 float wave=.48*f.g+.52*streak.a;
 float flow=smoothstep(.19,.68,wave);
 float mist=smoothstep(-43.,-4.,P.y/${SHRINE_SCALE});
 vec3 c=mix(vec3(.12,.37,.52),vec3(1.12,1.27,1.5),flow);
 gl_FragColor=vec4(air(c,P),mist*(flow*.46+.054));
 ${finish}
}`;
export function tintScene(map, U) {
    for (const obj of map.children) {
        if (!obj.isMesh || obj.name === 'Lake') continue;
        const fall = obj.name === 'Falls',
            mat = obj.material;
        obj.material = new T.ShaderMaterial({
            defines: { [obj.name.toUpperCase()]: 1 },
            uniforms: U,
            vertexColors: true,
            vertexShader: staticVert,
            fragmentShader: fall ? falls : solid,
            transparent: fall,
            depthWrite: !fall,
            side: mat.side,
            forceSinglePass: true
        });
        mat.dispose();
    }
}
