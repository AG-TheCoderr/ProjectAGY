import * as T from 'three';
import { common, finish } from './surfaces.js';
import { SHRINE_SCALE } from './ShrineLayout.js';
import { particles } from './particles.js';

const TAU = 2 * Math.PI;
function seeded(seed) {
    return () => ((seed = Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
}
// Four clumps drawn once at boot. Mipmaps let distant leaves merge into sprays.
function atlas(random) {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    for (let slot = 0; slot < 4; slot++) {
        const cherry = slot < 2;
        ctx.save();
        ctx.translate(128 + slot * 256, 128);
        for (let i = 0; i < 44; i++) {
            const a = random() * TAU,
                t = Math.sqrt(random()) * 86;
            const x = Math.cos(a) * t,
                y = Math.sin(a) * t * 0.78;
            const bright = 0.3 + random() * 0.45 - y * 0.002;
            for (let j = 0; j < 44; j++) {
                const r = random() ** 0.5 * (cherry ? 31 : 24),
                    d = random() * TAU;
                const v = Math.round(Math.min(255, 255 * (bright + random() * 0.32)));
                ctx.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
                ctx.beginPath();
                ctx.ellipse(
                    x + Math.cos(d) * r,
                    y + Math.sin(d) * r,
                    cherry ? 2.9 + random() * 5 : 1.5 + random() * 2.8,
                    cherry ? 3.2 + random() * 5 : 6 + random() * 18,
                    cherry ? d : (random() - 0.5) * 2.64,
                    0,
                    TAU
                );
                ctx.fill();
            }
        }
        ctx.restore();
    }
    const out = new T.CanvasTexture(canvas);
    return out;
}
function makeSheets(n, data, colour) {
    const g = new T.InstancedBufferGeometry(),
        quad = new T.PlaneGeometry(1, 1);
    g.index = quad.index;
    g.setAttribute('position', quad.attributes.position);
    g.setAttribute('uv', quad.attributes.uv);
    g.setAttribute('anchor', new T.InstancedBufferAttribute(new Float32Array(data), 4));
    g.setAttribute('pigment', new T.InstancedBufferAttribute(new Float32Array(colour), 4));
    g.instanceCount = n;
    return g;
}
function canopy(scene, U, meta, random) {
    const data = [],
        colour = [],
        c = new T.Color(),
        sheets = atlas(random);
    const lit = new T.Color('#ffb7ce'),
        low = new T.Color('#c72d56');
    // Interleave each layer so low density still covers every tree.
    for (let i = 0; i < 47; i++)
        for (const [x, y, z, rx, ry, rz, cherry, name] of meta.canopy) {
            let phi = random() * TAU,
                h = random() * 1.85 - 0.89,
                r = Math.sqrt(1 - h * h) * (0.78 + random() * 0.27);

            const px = Math.cos(phi) * r,
                pz = Math.sin(phi) * r;
            const size = (cherry ? 1.32 : 1.24) * SHRINE_SCALE + Math.sqrt(rx * rz) * (0.18 + 0.42 * random());
            data.push(x + rx * px, y + ry * h, z + rz * pz, size);
            const kind = (cherry ? 0 : 2) + Math.floor(random() * 2);
            c.set(name);
            if (cherry) c.lerp(h > 0.25 ? lit : low, 0.31);
            c.multiplyScalar((0.65 + 0.48 * random()) * (0.97 + h * 0.36 - px * 0.14 - pz * 0.11));
            colour.push(c.r, c.g, c.b, kind);
        }
    const geo = makeSheets(data.length / 4, data, colour);
    const leaves = new T.Mesh(
        geo,
        new T.ShaderMaterial({
            uniforms: { ...U, leafMask: { value: sheets } },
            vertexShader: `
   attribute vec4 anchor,pigment;
   uniform float clock;
   varying vec2 tex;
   varying vec3 dye,P;
   varying float sakura;
   void main(){
    sakura=1.-step(1.5,pigment.w);
    vec2 vert=position.xy*anchor.w;
    vert.y*=mix(.45,.88,sakura);
    P=anchor.xyz;
    float phase=clock*1.6+P.x*.2+P.z*.18;
    P.x+=.15*sin(phase)+.06*uv.y*sin(phase*3.+P.y);
    vec4 p=viewMatrix*vec4(P,1.);
    float roll=sin(phase*.86+P.y*5.)*.23;
    p.xy+=vec2(vert.x-vert.y*roll,vert.y+vert.x*roll);
    gl_Position=projectionMatrix*p;
    tex=vec2((uv.x+pigment.w)*.25,uv.y);
    dye=pigment.rgb;
   }`,
            fragmentShader:
                common +
                `
   uniform sampler2D leafMask;
   varying vec2 tex;
   varying vec3 dye,P;
   varying float sakura;
   void main(){
    vec4 clump=texture2D(leafMask,tex);
    if(clump.a<.42)discard;
    vec3 dir=normalize(P-cameraPosition);
    float thin=pow(sat(dot(dir,sun)),4.)*(1.28-.46*clump.a);
    float amount=clump.r*(.65+tex.y*.66);
    vec3 c=dye*amount*(vec3(1.17,1.03,1.12)+vec3(.92,.43,.28)*thin);
    c+=vec3(1.,.57,.36)*pow(amount,5.)*thin*.18;
    c+=mix(vec3(.19,.31,.038),vec3(1.,.32,.22),sakura)*thin*max(0.,tex.y-.43)*.53;
    gl_FragColor=vec4(air(c,P),1.);
    ${finish}
   }`
        })
    );
    leaves.name = 'Pine needles and sakura';
    leaves.frustumCulled = false;
    scene.add(leaves);
    const layers = [25, 36, 47];
    return (level) => (geo.instanceCount = layers[level] * meta.canopy.length);
}

function sedges(scene, U, meta, random) {
    const roots = [],
        colours = [];
    // One instanced strip with roots buried under the shoreline.
    for (let j = 0; j < 34; j++)
        for (const [x, y, z] of meta.bushes) {
            const r = Math.sqrt(random()) * 1.78 * SHRINE_SCALE,
                a = random() * TAU,
                k = random();
            const high = (0.5 + 1.91 * random() ** 2) * SHRINE_SCALE;
            roots.push(x + r * Math.cos(a), y - 0.25 * SHRINE_SCALE, z + r * Math.sin(a), high);
            colours.push(0.16 + 0.39 * k, 0.21 + 0.21 * k, 0.045 + 0.067 * k, a);
        }
    let geo = makeSheets(roots.length / 4, roots, colours);
    geo.setAttribute(
        'position',
        new T.Float32BufferAttribute([-0.084, 0, 0, 0.084, 0, 0, -0.067, 0.62, 0, 0.067, 0.62, 0, 0, 1, 0], 3)
    );
    geo.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4]);
    const grass = new T.Mesh(
        geo,
        new T.ShaderMaterial({
            uniforms: U,
            side: T.DoubleSide,
            vertexShader: `uniform float clock;
   attribute vec4 anchor,pigment;
   uniform vec3 runner,opponent;
   varying vec3 shade,P;
   vec2 bend(vec3 foot){
    vec3 d=anchor.xyz-foot;
    return d.xz*max(0.,1.-dot(d,d)*.12);
   }
   void main(){
    float h=position.y;
    float wind=sin(clock*1.6+anchor.x*.2+anchor.z*.18);
    vec2 dir=vec2(cos(pigment.w),sin(pigment.w));
    P=anchor.xyz;
    P.y+=anchor.w*h;
    P.xz+=vec2(-dir.y,dir.x)*position.x*${SHRINE_SCALE}+h*h*anchor.w*(dir*.44+vec2(.21+.092*wind,.055));
    P.xz+=h*h*(bend(runner)+bend(opponent))*.64;
    shade=pigment.rgb*(.24+1.62*h*h)+vec3(.52,.26,.06)*pow(h,4.);
    gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);
   }`,
            fragmentShader:
                common +
                `
   varying vec3 shade,P;
   void main(){
    gl_FragColor=vec4(air(shade,P),1.);
    ${finish}
   }`
        })
    );
    grass.name = 'Sedges';
    grass.frustumCulled = false;
    scene.add(grass);
    const layers = [13, 22, 34];
    return (level) => (geo.instanceCount = layers[level] * meta.bushes.length);
}
export function garden(scene, meta, U) {
    const random = seeded(425);
    const leaves = canopy(scene, U, meta, random);
    const grass = sedges(scene, U, meta, random);
    const fx = particles(scene, U, meta, random);
    return {
        ...fx,
        quality(level) {
            leaves(level);
            grass(level);
            fx.quality(level);
        },
        reflection() {
            leaves(0);
            grass(0);
            fx.quality(0);
        }
    };
}
