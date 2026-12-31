import * as T from 'three';

// A single batch of depth-tested wind arcs, chips and sparks. Positions are
// fixed at contact in world space. Their clock follows hit-stop and release.
const MAX = 96;
const STEEL = 0xc7ebf6, GOLD = 0xffbc5b, ASH = 0xffebcd, ICE = 0x8fd2ef;
const CHIP = 0, ARC = 1, WIND = 2, RELEASE = 3;
const shader = {
    transparent: true, depthWrite: false, toneMapped: false,
    vertexShader: `
        attribute vec4 birth, motion, shape, ink;
        uniform float clock;
        varying vec4 paint;
        varying vec2 uvLocal;
        varying vec2 phase;
        void main(){
            float age = max(0., clock - birth.w);
            float t = min(1., age/motion.w);
            float ease = t*(2.-t);
            vec3 center = birth.xyz + motion.xyz * (motion.w * ease * .5);
            center.y -= shape.z * age * age;
            vec4 eye = viewMatrix * vec4(center,1.);
            vec2 dir = (viewMatrix * vec4(motion.xyz-vec3(0.,2.*age*shape.z,0.),0.)).xy;
            dir = dot(dir,dir) > .00001 ? normalize(dir) : vec2(1.,0.);
            vec2 size = shape.xy;
            if(shape.w<.5) size *= vec2(1.-.76*t,1.-t*t);
            else size *= .19+.81*ease;
            // Preserve the target's silhouette and keep the near plane clear in first person.
            size = min(size,vec2(max(0.,-eye.z)*.23));
            eye.xy += mat2(dir,vec2(-dir.y,dir.x)) * (position.xy * size);
            gl_Position = projectionMatrix * eye;
            uvLocal = position.xy;
            phase = vec2(t,shape.w);
            paint = vec4(ink.rgb,ink.a*(1.-t*t)*smoothstep(.55,1.45,-eye.z));
        }`,
    fragmentShader: `
        varying vec4 paint;
        varying vec2 uvLocal;
        varying vec2 phase;
        void main(){
            vec2 p = uvLocal;
            float t = phase.x;
            float opacity, shine;
            if(phase.y<.5){
                float edge = abs(p.y) + abs(p.x-.27)*.78;
                opacity = 1.-smoothstep(.42,1.,edge);
                shine = max(0.,1.-edge*1.55);
            }else{
                // The leading arc reads as compression on a hit. Wind trails
                // curl back, while the arrow leaves a split oval at release.
                float r = length(p);
                float along = phase.y>1.5 ? -p.x : p.x;
                float mask = smoothstep(-.58,.7,along+.24*p.y);
                if(phase.y>2.5) mask = smoothstep(.05,.83,abs(p.x+.25*p.y));
                float w = max(.012, min(.09,fwidth(r)));
                float d = abs(r-.83-.057*p.y*(1.-t));
                shine = 1.-smoothstep(.009,.026+w,d);
                float echo = 1.-smoothstep(.0,.021+w,abs(r-.61-.13*p.x));
                opacity = mask*(shine+.34*echo+.17*(1.-smoothstep(.0,.19,d)))*(1.-t);
            }
            gl_FragColor = vec4(mix(paint.rgb,vec3(1.6,1.43,1.21),shine*.59),paint.a*opacity);
            #include <colorspace_fragment>
        }`
};

function attribute(geo, name) {
    const a = new T.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(T.DynamicDrawUsage);
    geo.setAttribute(name, a);
    return a;
}

export class CombatEffects {
    constructor(engine) {
        this.engine = engine;
        this.clock = { value: 0 };
        this.axis = new T.Vector3();
        this.direction = new T.Vector3();
        this.tint = new T.Color();
        this.push = new T.Vector3();
        this.center = new T.Vector3();
        const geo = new T.InstancedBufferGeometry();
        geo.setAttribute('position', new T.Float32BufferAttribute([-1,-1,0, 1,-1,0, 1,1,0, -1,1,0], 3));
        geo.setIndex([0,1,2, 0,2,3]);
        this.birth = attribute(geo, 'birth');
        this.motion = attribute(geo, 'motion');
        this.shape = attribute(geo, 'shape');
        this.ink = attribute(geo, 'ink');
        this.mesh = new T.Mesh(geo, new T.ShaderMaterial({ ...shader, uniforms: { clock: this.clock } }));
        this.mesh.name = 'Wind and impact';
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 8;
        engine.scene.add(this.mesh);
        this.reset();
    }

    get limit() {
        const v = this.engine.visualManager, j = v?.combatJuice;
        if (j?.reduced || j?.enabled === false || j?.master === 0) return 0;
        if (this.engine.isMobilePerfMode || v?.params?.quality === 'LOW') return 32;
        return v?.params?.quality === 'MEDIUM' ? 64 : MAX;
    }

    reset() {
        this.mesh.visible = false;
        this.count = this.mesh.geometry.instanceCount = 0;
        this.clock.value = 0;
        this.gust = 0;
        this.captured = false;
        if (this.echo) this.echo.visible = false;
    }

    emit(pos, dir, speed, life, length, width, gravity, kind, color, opacity) {
        const i = this.count++;
        this.birth.setXYZW(i, pos.x, pos.y, pos.z, this.clock.value);
        this.motion.setXYZW(i, dir.x*speed, dir.y*speed, dir.z*speed, life);
        this.shape.setXYZW(i, length, width, gravity, kind);
        const c = this.tint.setHex(color);
        this.ink.setXYZW(i, c.r, c.g, c.b, opacity);
        this.dirty = true;
    }

    // Cull distant events before touching the batch. Invalid packet positions
    // must never enter a shared GPU buffer.
    visible(pos) {
        const eye = this.engine.camera.position;
        return pos && Number.isFinite(pos.x + pos.y + pos.z) && eye.distanceToSquared(pos) < 110*110;
    }

    aim(dir) {
        if (dir && Number.isFinite(dir.x + dir.y + dir.z) && this.axis.copy(dir).lengthSq() > 1e-6)
            return this.axis.normalize();
        return this.axis.set(0,1,0);
    }

    release(pos, dir, power) {
        if (this.count >= this.limit || !this.visible(pos)) return;
        const scale = .55 + .52 * (Number.isFinite(power) ? T.MathUtils.clamp(power,0,1) : 0);
        const forward = this.aim(dir);
        this.direction.copy(pos).addScaledVector(forward, .42);
        this.emit(this.direction, forward, 9, .201, scale*.54, scale, 0, RELEASE, STEEL, .87);
    }

    sweep(pos, dir, kick) {
        if (this.count >= this.limit || !this.visible(pos)) return;
        // A glancing thread of air is much fainter than confirmed contact.
        const scale = kick ? .68 : .43;
        this.emit(pos, this.aim(dir), 8, kick ? .145 : .098, scale*.71, scale, 0, WIND, ASH, .38);
    }

    hit(msg) {
        const heavy = msg.isHeavy || msg.damage >= 30 || msg.isKO;
        this.impact(msg.hitPos, msg.slashDir || msg.dir, heavy, msg.blocked,
            msg.impact?.critical || msg.impact?.broken || msg.isKO, msg.weapon);
    }

    clash(pos) {
        const e = this.engine, blade = e.player?.slashAbility?._nodeWorldPositions;
        const other = e.networkManager?.remotePlayer;
        if (blade?.length && other?.bladeBase && other.bladeTip) {
            this.direction.subVectors(other.bladeTip, other.bladeBase);
            this.axis.subVectors(blade[blade.length-1], blade[0]).cross(this.direction);
        } else this.axis.set(0,1,0);
        this.impact(pos, this.axis, true, true, false, 'clash');
    }

    impact(pos, dir, heavy = false, guard = false, critical = false, weapon = '') {
        const cap = this.limit;
        if (!cap || !this.visible(pos)) return;
        const axis = this.aim(dir), clash = weapon === 'clash';
        const force = clash ? 1.23 : guard ? .82 : critical ? 1.55 : heavy ? 1.26 : .98;
        const color = clash || critical ? GOLD : guard ? ICE : weapon === 'unarmed' ? ASH : STEEL;
        if (!guard && (critical || heavy)) {
            this.gust = .28;
            this.center.copy(pos);
            this.push.copy(axis).multiplyScalar(11*force);
            if (this.engine.arena) this.engine.arena.impact?.(pos, axis, force * 1.18);
            else this.engine.particleIntegration?.motion?.impact?.(pos, axis, this.engine.player?.body?.physics);
        }
        // Reserve the newest contact even during a simultaneous trade.
        if (this.count > cap) this.count = cap;
        if (this.count === cap) this.remove(0);
        this.emit(pos, axis, guard ? .48 : 2.4, .17*force, .72*force, 1.03*force, 0, ARC, color, .92);
        const n = Math.min(cap-this.count, Math.round((critical ? 21 : clash ? 16 : heavy ? 12 : 8) * (.25 + cap/128)));
        const length = Math.hypot(axis.x, axis.z);
        const ax = length > 1e-5 ? axis.z / length : 1;
        const az = length > 1e-5 ? -axis.x / length : 0;
        for (let i=0; i<n; i++) {
            const streak = (i % 3) === 0;
            // Space the fragments around the strike axis. Bias towards the
            // exit side, but let a few sparks glance back off a guard.
            const r = ((i*7+3) % 13)/13;
            const angle = i*2.39996 + pos.y;
            const u = Math.cos(angle), v = Math.sin(angle);
            const d = this.direction.set(ax*u + axis.y*az*v, length*v, az*u - axis.y*ax*v);
            const weight = guard ? (i&1 ? -1.65 : 1.65) : (streak ? .56 : 1.12);
            d.addScaledVector(axis, weight+.55*(r-.5)).normalize();
            this.emit(pos, d, (9 + 15*r)*force, (streak ? .148 : .231) + .12*r,
                (streak ? .32 : .079)*force*(.65+r), (streak ? .028 : .036)*force,
                streak ? 0 : 7, CHIP, i%4 ? color : ASH, .94);
        }
    }

    wind(position, out) {
        if (this.gust <= 0) return;
        const weight = 1 - this.center.distanceToSquared(position)/49;
        if (weight > 0) out.addScaledVector(this.push, weight*this.gust/.28);
    }

    // Share the ronin geometry, but keep a private palette of its joint
    // transforms. The renderer must never advance this pose with the player.
    bindEcho(source) {
        if (!source?.isSkinnedMesh) return;
        const echo = this.echo = new T.SkinnedMesh(source.geometry, new T.ShaderMaterial({
            transparent: true, depthWrite: false,
            uniforms: { opacity: { value: 0 } },
            vertexShader: `
                #include <skinning_pars_vertex>
                varying float rim;
                void main(){
                    vec3 transformed = position, objectNormal = normal;
                    #include <skinbase_vertex>
                    #include <skinnormal_vertex>
                    #include <skinning_vertex>
                    vec4 eye = modelViewMatrix * vec4(transformed,1.);
                    rim = 1.-abs(dot(normalize(normalMatrix*objectNormal),normalize(eye.xyz)));
                    gl_Position = projectionMatrix * eye;
                }`,
            fragmentShader: `
                uniform float opacity;
                varying float rim;
                void main(){
                    gl_FragColor = vec4(vec3(.42,.78,.93), opacity*(.12+.88*rim*rim));
                    #include <colorspace_fragment>
                }`
        }));
        echo.bind(source.skeleton.clone(), source.bindMatrix);
        echo.skeleton.update = () => {};
        echo.name = 'Perfect sidestep';
        echo.visible = echo.frustumCulled = false;
        this.engine.scene.add(echo);
    }

    canEcho() {
        return this.echo && this.limit > 32 && this.engine.player.cameraSystem?.mode !== 'FIRST_PERSON';
    }

    startStep() {
        this.captured = !!this.canEcho();
        if (!this.captured) return;
        this.echo.visible = false;
        T.Skeleton.prototype.update.call(this.echo.skeleton);
    }

    perfectStep() {
        if (!this.captured || !this.canEcho()) return;
        this.captured = false;
        this.echo.material.uniforms.opacity.value = .48;
        this.echo.visible = true;
    }

    remove(i) {
        const tail = --this.count;
        if (tail === i) return;
        this.birth.copyAt(i,this.birth,tail);
        this.motion.copyAt(i,this.motion,tail);
        this.shape.copyAt(i,this.shape,tail);
        this.ink.copyAt(i,this.ink,tail);
        this.dirty = true;
    }

    update(dt) {
        const cap = this.limit;
        if (cap === 0) return this.reset();
        const time = this.clock.value += dt;
        this.gust = Math.max(0,this.gust-dt);
        if (this.echo?.visible) {
            const opacity = this.echo.material.uniforms.opacity;
            opacity.value = Math.max(0,opacity.value-dt*2.45);
            this.echo.visible = opacity.value > 0 && this.canEcho();
        }
        if (this.count > cap) this.count = cap;
        for (let i=this.count-1; i>=0; --i)
            if (time - this.birth.getW(i) >= this.motion.getW(i)) this.remove(i);
        this.mesh.visible = this.count > 0;
        this.mesh.geometry.instanceCount = this.count;
        if (!this.dirty) return;
        this.birth.needsUpdate = this.motion.needsUpdate = this.shape.needsUpdate = this.ink.needsUpdate = true;
        this.dirty = false;
    }

    dispose() {
        this.mesh.removeFromParent();
        this.mesh.material.dispose();
        this.mesh.geometry.dispose();
        if (this.echo) {
            this.echo.removeFromParent();
            this.echo.skeleton.dispose();
            this.echo.material.dispose();
        }
    }
}
