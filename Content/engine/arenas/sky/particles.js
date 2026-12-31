import * as T from 'three';
import { SHRINE_SCALE, DEPTH } from './ShrineLayout.js';
import { finish } from './surfaces.js';

export function particles(scene, U, meta, random) {
    const count = 320,
        p = new Float32Array(count * 3),
        v = new Float32Array(count * 4);
    const jet = new T.BufferGeometry();
    const source = new T.BufferAttribute(p, 3).setUsage(T.DynamicDrawUsage);
    const launch = new T.BufferAttribute(v, 4).setUsage(T.DynamicDrawUsage);
    jet.setAttribute('position', source);
    jet.setAttribute('launch', launch);
    const drops = new T.Points(
        jet,
        new T.ShaderMaterial({
            uniforms: U,
            transparent: true,
            depthWrite: false,
            vertexShader: `uniform float clock;
   attribute vec4 launch;
   varying vec3 streak;
   void main(){
    float t=clock-launch.w;
    vec3 pos=position+launch.xyz*t;
    pos.y-=15.*t*t;
    vec4 p=viewMatrix*vec4(pos,1.);
    if(pos.y<${DEPTH}||t<0.||t>.78||p.z>-.36){
     gl_Position=vec4(2.,2.,2.,1.);
     gl_PointSize=1.;
     return;
    }
    vec2 velocity=mat3(viewMatrix)[0].xy*launch.x+mat3(viewMatrix)[1].xy*(launch.y-30.*t)
                  +mat3(viewMatrix)[2].xy*launch.z;
    float speed=length(velocity);
    streak=vec3(velocity/max(speed,.01),min(speed*.19,1.75));
    if(speed<.01)streak.xy=vec2(0.,1.);
    gl_Position=projectionMatrix*p;
    gl_PointSize=clamp((40.-37.*t)*(1.+.43*sin(3.45*launch.y))*(1.+.58*streak.z)/-p.z,1.,15.);
   }`,
            fragmentShader: `varying vec3 streak;
   void main(){
    vec2 q=gl_PointCoord*vec2(2.,-2.)+vec2(-1.,1.);
    vec2 p=vec2(dot(q,vec2(streak.y,-streak.x))*(1.+streak.z),dot(q,streak.xy));
    p.x*=1.-.22*p.y;
    float d=dot(p,p);
    if(d>1.)discard;
    float light=smoothstep(.0,.61,p.y+.21*p.x);
    gl_FragColor=vec4(vec3(.21,.63,.72)+1.64*light+.31*d,
                      (.56+.37*light)*(1.-smoothstep(.62,1.,d)));
    ${finish}
   }`
        })
    );
    drops.name = 'Water droplets';
    drops.frustumCulled = false;
    scene.add(drops);
    let slot = 0,
        density = 1,
        until = 0;
    function reset() {
        until = 0;
        drops.visible = false;
        for (let i = 3; i < v.length; i += 4) v[i] = -10;
        launch.needsUpdate = true;
    }
    reset();
    function splash(x, z, s, dx = 0, dz = 0, sx = 0, sz = 0) {
        until = U.clock.value + 0.78;
        const n = Math.round((4 + s * 27) * density), speed = Math.sqrt(s);
        for (let i = 0; i < n; i++) {
            const a = random() * Math.PI * 2, nx = Math.cos(a), nz = Math.sin(a);
            const r = (0.88 + random() * 4.3) * speed, along = 2 * random() - 1;
            source.setXYZ(slot, x + nx * .28 + along * sx, DEPTH + .035, z + nz * .28 + along * sz);
            launch.setXYZW(
                slot,
                nx * r + dx * .88,
                (2.46 + random() * 5.5) * speed,
                nz * r + dz * .88,
                U.clock.value
            );
            slot = (slot + 1) % count;
        }
        source.needsUpdate = launch.needsUpdate = true;
    }
    // A single instanced pass for wind-driven blossoms and fallen petals floating on the pool.
    const petals = new T.InstancedBufferGeometry(),
        quad = new T.PlaneGeometry(1, 1);
    petals.index = quad.index;
    petals.setAttribute('position', quad.attributes.position);
    petals.setAttribute('uv', quad.attributes.uv);
    const offset = [];
    for (let j = 0; j < 1480; j++) {
        const air = random() < 0.52;
        const x = -52 + Math.pow(random(), 1.67) * 100;
        const z = (random() + random() - 1) * 39;
        offset.push(x * SHRINE_SCALE, air ? 0.11 + random() * 22 * SHRINE_SCALE : 0, z * SHRINE_SCALE, 0.081 + 0.132 * random());
    }
    petals.setAttribute('origin', new T.InstancedBufferAttribute(new Float32Array(offset), 4));
    const blossom = new T.Mesh(
        petals,
        new T.ShaderMaterial({
            uniforms: U,
            side: T.DoubleSide,
            vertexShader: `attribute vec4 origin;
   uniform float clock;
   uniform sampler2D wakeMap;
   uniform vec4 wakeFrame;
   uniform bool rippling;
   varying vec2 t;
   varying vec3 tint;
   void main(){
    vec3 p=origin.xyz;
    float w=origin.w;
    float a=p.z+p.x*3.7;
    vec2 local=position.xy*w;
    float tilt=a*.68+clock*.33;
    local=mat2(cos(tilt),-sin(tilt),sin(tilt),cos(tilt))*local;
    if(p.y>.0){
     p.x=mod(p.x+clock*1.84+${53 * SHRINE_SCALE},${110 * SHRINE_SCALE})-${53 * SHRINE_SCALE};
     p.y=${DEPTH}+.12+mod(p.y-clock*(.8+2.3*w),${22 * SHRINE_SCALE});
     p.z+=1.55*sin(clock*1.3+a);
     p.y+=.34*sin(clock*3.7+a);
     p+=vec3(local.x,local.y*cos(clock*3.+a),local.y*sin(clock*3.+a));
    }else{
     p.y=${DEPTH}+.036+.017*w;
     p.xz+=local+vec2(sin(a+clock*.8),cos(clock*.66+a))*.26;
    }
    vec2 uvWake=(p.xz-wakeFrame.xy)*wakeFrame.zw;
    if(rippling && p.y<3. && max(abs(uvWake.x),abs(uvWake.y))<.5){
     vec4 wake=texture2D(wakeMap,uvWake+.5);
     p.xz-=(wake.rg-wake.bb)*.42;
     p.y+=wake.a*(.43+w)-.17*min(wake.r,min(wake.g,wake.b));
    }
    vec4 eye=viewMatrix*vec4(p,1.);
    t=uv*2.-1.;
    tint=mix(vec3(.93,.11,.24),vec3(1.7,.94,1.05),.5+.44*sin(a));
    gl_Position=projectionMatrix*eye;
   }`,
            fragmentShader: `varying vec2 t;
   varying vec3 tint;
   void main(){
    vec2 q=vec2(t.x*(1.52-.25*t.y),t.y);
    if(dot(q,q)>1.)discard;
    gl_FragColor=vec4(tint*(.85+.32*t.y),1.);
    ${finish}
   }`
        })
    );
    blossom.frustumCulled = false;
    blossom.name = 'Windfall';
    scene.add(blossom);
    // Soft additive firelight around the ten stone lanterns.
    let fire = new T.BufferGeometry();
    fire.setAttribute(
        'position',
        new T.Float32BufferAttribute(
            meta.lights.flatMap((l) => l.slice(0, 3)),
            3
        )
    );
    let glows = new T.Points(
        fire,
        new T.ShaderMaterial({
            uniforms: U,
            blending: T.AdditiveBlending,
            transparent: true,
            depthWrite: false,
            vertexShader: `uniform float clock;
  varying float intensity;
  void main(){
   vec4 pos=viewMatrix*vec4(position,1.);
   pos.z+=${0.73 * SHRINE_SCALE};
   gl_Position=projectionMatrix*pos;
   gl_PointSize=clamp(${3450 * SHRINE_SCALE}/-pos.z,1.,210.);
   intensity=.72+.04*sin(clock*5.2+position.z);
  }`,
            fragmentShader: `varying float intensity;
  void main(){
   vec2 q=gl_PointCoord-.5;
   float d=length(q)*2.;
   float energy=(1.-smoothstep(0.,1.,d))/(1.+38.*d*d);
   gl_FragColor=vec4(1.,.44,.096,energy*intensity);
  }`
        })
    );
    glows.name = 'Lantern halos';
    scene.add(glows);
    const spray = [0.52, 0.81, 1],
        drift = [580, 1120, 1480];
    return {
        splash,
        reset,
        update() {
            drops.visible = U.clock.value < until;
        },
        quality(level) {
            density = spray[level];
            petals.instanceCount = drift[level];
        }
    };
}
