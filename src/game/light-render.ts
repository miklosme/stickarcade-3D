// The light system's passes over the Stage behind the Cast (RENDERING.md, "The light system"):
//
//   1. the occluder mask: the shapes of the Stage's layers that stand in front of the sky, drawn
//      small, white where the sky shows;
//   2. the light shafts: the sun's brightness, as far as the mask lets it through, smeared along
//      the lines that leave the sun. They are light in the air between the Stage and the camera,
//      so they lie over the trees and buildings, behind the actors;
//   3. the flare: the shafts, a bloom around the sun, a star and a row of lens ghosts, laid over
//      the world. The bloom, the star and the ghosts grow and fade with how much of the sun's disc
//      the mask leaves open, so they go out behind a tree and come back as the sun shows at the
//      tree's edge. The shafts follow the mask along each ray: behind a crown a soft glow is left
//      around its edge;
//
// Everything is a function of the `Game` state: the camera, the wheel's angle.
import * as THREE from 'three';
import { HEIGHT, WORLD_WIDTH } from './assets';
import type { Game } from './engine';
import type { Daylight } from './daylight';
import { SUN } from './light';
import type { Batch } from './render';
import { stageBack, stageGround } from './stage';

/** Mask pixels per game pixel: the shafts are soft, so a smaller grid is enough. */
const MASK_SCALE = 0.4375;

/** What the flare looks like. Colours are what the world is screened with at full strength. */
export const FLARE = {
  /** Light shafts and the glow through the gaps. */
  shafts: [1, 0.83, 0.47] as const,
  /** How far from the sun a shaft reaches before it has faded to 1/e, in game pixels. */
  reach: 420,
  /** The bloom over whatever covers the sun's edge. */
  bloom: [0.62, 0.41, 0.13] as const,
  bloomRadius: 85,
  star: [1, 0.92, 0.62] as const,
  /** The star's rays leave the sun's disc as wide as `width` (game pixels, the sigma across a ray)
   *  and narrow to their tips, `long` and `short` pixels from the sun's middle. */
  rays: { width: 7, long: 210, short: 116 },
  /** The ghosts lie on the line from the sun through the middle of the lens: where on it (0 at the
   *  sun, 1 at the middle), radius in game pixels, colour, and whether it is a ring. */
  ghosts: [
    { at: 0.42, radius: 13, colour: [0.2, 0.17, 0.09], ring: 0 },
    { at: 0.74, radius: 27, colour: [0.07, 0.13, 0.12], ring: 1 },
    { at: 1.08, radius: 9, colour: [0.19, 0.13, 0.11], ring: 0 },
    { at: 1.42, radius: 40, colour: [0.1, 0.09, 0.05], ring: 0 },
    { at: 1.74, radius: 19, colour: [0.07, 0.12, 0.13], ring: 1 },
    { at: 2.12, radius: 58, colour: [0.07, 0.06, 0.04], ring: 0 },
  ],
} as const;

const quadVertex = `varying vec2 at; void main(){ at=uv; gl_Position=vec4(position.xy,0.,1.); }`;

// Scatter and lens effects are soft. Evaluate both on the mask grid and let
// hardware filtering reconstruct the result in one sample on the full-size world.
const compositeFragment = `
uniform sampler2D light;
varying vec2 at;
void main(){ gl_FragColor=texture2D(light,at); }
`;

// How much of the sun's disc shows: read once, in the vertex shader, from the blurred mask.
const flareVertex = `
uniform sampler2D mask;
uniform vec2 sun;
uniform vec2 size;
varying vec2 at;
varying float seen;
void main(){
  at=uv;
  float sum=textureLod(mask,vec2(sun.x/size.x,1.-sun.y/size.y),1.).r;
  for(int i=0;i<12;i++){
    float a=float(i)*1.0472+(i<6?0.:.5236);
    vec2 q=sun+vec2(cos(a),sin(a))*(i<6?${(SUN.disc * 0.45).toFixed(1)}:${(SUN.disc * 0.85).toFixed(1)});
    sum+=textureLod(mask,vec2(q.x/size.x,1.-q.y/size.y),1.).r;
  }
  seen=sum/13.;
  gl_Position=vec4(position.xy,0.,1.);
}
`;

const flareFragment = `
uniform sampler2D mask;
uniform float reach;
uniform vec2 sun;
uniform vec2 size;
uniform vec2 middle; // the middle of the lens, game px
uniform vec2 turnCS; // cos(turn), sin(turn) for the star's angle
uniform vec4 sky; // strength, night, menu, moon
uniform vec2 drift; // parallax and elapsed seconds
uniform vec2 fanAxis;

// Insects drift in the air just behind the bushes. The seed belongs to a world
// cell so the lights follow the scenery when the camera moves.
vec3 fireflies(vec2 p){
  if(p.y<210. || p.y>374.) return vec3(0.);
  vec2 grid=(p+vec2(drift.x,-210.))/82.;
  vec3 v=fract(floor(grid).xyx*vec3(.1031,.103,.0973));
  v+=dot(v,v.yzx+33.33);
  vec3 seed=fract((v.xxy+v.yzz)*v.zyx);
  float t=drift.y*(.84+.57*seed.x)+seed.y*6.28;
  vec2 d=(fract(grid)-.5)*82.-(seed.xy-.5)*24.-vec2(15.*sin(t),12.*sin(t*1.7+seed.z*6.28));
  float r2=dot(d,d);
  float pulse=smoothstep(-.55,.9,sin(t*1.4+seed.z*8.));
  return (vec3(.85,1.,.38)*(1.-smoothstep(.0,7.,r2))+
          vec3(.55,.7,.08)*.55*exp(-r2*.023))*pulse*(.5+.5*seed.z);
}
varying vec2 at;
varying float seen;
void main(){
  vec2 p=vec2(at.x*size.x,(1.-at.y)*size.y);
  vec2 d=p-sun;
  float r=length(d);
  if(sky.w>.5){
    float halo=exp(-r*r/6200.)*sky.x*(.2+.8*seen);
    gl_FragColor=vec4(vec3(.25,.55,1.)*halo*.41+fireflies(p),1.);
    return;
  }
  // Integrate open sky along the ray. Sample densely near the disc for the narrow
  // gaps between leaves, and progressively coarser mip levels out in the penumbra.
  float scatter=0.;
  float aperture=0.;
  float jitter=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
  for(int i=0;i<16;i++){
    float t=(float(i)+jitter)*.0625;
    float along=t*t;
    vec2 q=sun+d*along;
    float open=textureLod(mask,vec2(q.x/size.x,1.-q.y/size.y),.65+along*1.7).r;
    float nearDisc=1.-smoothstep(8.,85.,along*r);
    aperture+=open*nearDisc;
    scatter+=open*t;
  }
  float clear=textureLod(mask,at,.8).r;
  float path=scatter*.125;
  float slit=aperture*.0625;
  float air=exp(-r/reach)*(1.-smoothstep(345.,420.,p.y));
  // Let the shafts travel across the background, thinning over the play plane.
  // A few broad and narrow openings give the light a fan shape. Project the
  // angle onto a diagonal axis so the bands widen as they leave the sun.
  vec2 dir=d/max(1.,r);
  float angle=dot(dir,fanAxis);
  float fan=1.-smoothstep(.02,.18,abs(angle+.24));
  fan+=.65*(1.-smoothstep(.0,.045,abs(angle+.48)));
  fan+=.84*(1.-smoothstep(.025,.11,abs(angle-.05)));
  fan+=.48*(1.-smoothstep(.0,.04,abs(angle-.22)));
  fan+=.72*(1.-smoothstep(.02,.19,abs(angle-.46)));
  fan*=smoothstep(.035,.37,dot(dir,vec2(-fanAxis.y,fanAxis.x)))*smoothstep(24.,76.,r);
  float beam=slit*(.14+.66*path*path+fan*(.75+1.75*path));
  float veil=mix(1.,.36,smoothstep(215.,375.,p.y));
  vec3 c=vec3(${FLARE.shafts.join(',')})*beam*air*veil;
  // A soft amber fringe on silhouettes which cut across the open sky.
  float halo=textureLod(mask,at,3.8).r*(1.-clear);
  c+=vec3(.54,.32,.08)*halo*air*seen;
  // the bloom lies over what covers the sun too, as long as some of the disc shows
  c+=vec3(${FLARE.bloom.join(',')})*exp(-pow(r/${FLARE.bloomRadius.toFixed(1)},1.3))*smoothstep(0.,.55,seen);
  // A star of four long and four short rays. Each ray is a wedge that leaves the disc at the
  // disc's own width and narrows to its tip, so the rays come from the sun's circle and not from
  // a point. They are part of the sun: what stands in front of the sun stands in front of them,
  // and they are gone before the last of the disc is.
  float rays=0.;
  float starMask=smoothstep(.1,.8,seen);
  if(starMask>0. && clear>0.001){
    float ct=turnCS.x, st=turnCS.y;
    float d1c=(ct-st)*.70710678, d1s=(ct+st)*.70710678;
    float d2c=(-ct-st)*.70710678, d2s=(ct-st)*.70710678;
    float longLen=${FLARE.rays.long.toFixed(1)}*mix(.55,1.,seen);
    float shortLen=${FLARE.rays.short.toFixed(1)}*mix(.55,1.,seen);
    vec2 dirs[8];
    dirs[0]=vec2(ct,st);     dirs[1]=vec2(d1c,d1s);
    dirs[2]=vec2(-st,ct);    dirs[3]=vec2(d2c,d2s);
    dirs[4]=vec2(-ct,-st);   dirs[5]=vec2(-d1c,-d1s);
    dirs[6]=vec2(st,-ct);    dirs[7]=vec2(-d2c,-d2s);
    for(int i=0;i<8;i++){
      vec2 u=dirs[i];
      float along=dot(d,u);
      if(along>0.){
        bool big=i==0||i==2||i==4||i==6;
        float rayLength=big?longLen:shortLen;
        if(along<rayLength){
          float across=d.x*u.y-d.y*u.x;
          float taper=1.-along/rayLength;
          float wide=${FLARE.rays.width.toFixed(1)}*taper+.6;
          rays+=exp(-across*across/(wide*wide))*taper*sqrt(taper)*(big?1.:.5);
        }
      }
    }
    c+=vec3(${FLARE.star.join(',')})*min(rays,1.4)*clear*starMask;
  }
  // the ghosts need most of the sun (skipped on title screen where mix(c,title,1.) discards them)
  float ghost=.72*smoothstep(.25,.95,seen);
  if(ghost>0. && sky.z<1.){
    vec2 axis=middle-sun;
    ${FLARE.ghosts
      .map(
        (g) => `{
      float gr=length(p-(sun+axis*${g.at.toFixed(2)}))/${g.radius.toFixed(1)};
      float shape=${
        g.ring
          ? `(1.-smoothstep(0.,.16,abs(gr-.86)))+.25*(1.-smoothstep(.7,1.,gr))`
          : `(1.-smoothstep(.72,1.,gr))*(.45+.55*gr*gr)`
      };
      c+=vec3(${g.colour.join(',')})*shape*ghost;
    }`,
      )
      .join('\n    ')}
  }
  if(sky.z>0.){
    vec3 title=vec3(.36,.32,.2)*slit*path*exp(-r/230.)*.48
        +vec3(.24,.21,.14)*exp(-pow(r/62.,1.3))*smoothstep(0.,.55,seen)
        +vec3(.5,.47,.36)*min(rays,1.4)*clear*starMask;
    c=mix(c,title,sky.z);
  }
  c*=sky.x;
  if(sky.y>0.) c+=fireflies(p)*sky.y;
  gl_FragColor=vec4(c,1.);
}
`;

// screen: dst + src * (1 - dst), so light never clips the bright sky
const SCREEN = {
  transparent: true,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneMinusDstColorFactor,
  blendDst: THREE.OneFactor,
  blendEquationAlpha: THREE.AddEquation,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
  depthTest: false,
  depthWrite: false,
  toneMapped: false,
} as const;

export class LightRenderer {
  private maskScene = new THREE.Scene();
  private maskTarget = new THREE.WebGLRenderTarget(4, 4, {
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  });
  private flareTarget = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false });
  private quad = new THREE.PlaneGeometry(2, 2);
  private quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private flareScene = new THREE.Scene();
  private compositeScene = new THREE.Scene();
  private flareMaterial: THREE.ShaderMaterial;
  private compositeMaterial: THREE.ShaderMaterial;
  private sun = new THREE.Vector2();
  private size = new THREE.Vector2();
  /** `mask`: a batch of its own, which draws the Stage's layers as black shapes. */
  constructor(private mask: Batch) {
    mask.setSilhouette(true);
    this.maskScene.add(mask.mesh);
    this.maskScene.matrixWorldAutoUpdate = false;
    this.maskScene.updateMatrixWorld(true);
    const shared = { sun: { value: this.sun }, size: { value: this.size } };
    this.flareMaterial = new THREE.ShaderMaterial({
      vertexShader: flareVertex,
      fragmentShader: flareFragment,
      uniforms: {
        ...shared,
        mask: { value: this.maskTarget.texture },
        reach: { value: FLARE.reach },
        middle: { value: new THREE.Vector2() },
        turnCS: { value: new THREE.Vector2(1, 0) },
        sky: { value: new THREE.Vector4() },
        drift: { value: new THREE.Vector2() },
        fanAxis: { value: new THREE.Vector2() },
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.compositeMaterial = new THREE.ShaderMaterial({
      vertexShader: quadVertex,
      fragmentShader: compositeFragment,
      uniforms: { light: { value: this.flareTarget.texture } },
      ...SCREEN,
    });
    for (const [scene, material] of [
      [this.flareScene, this.flareMaterial],
      [this.compositeScene, this.compositeMaterial],
    ] as const) {
      const mesh = new THREE.Mesh(this.quad, material);
      mesh.frustumCulled = false;
      scene.add(mesh);
      scene.matrixWorldAutoUpdate = false;
      scene.updateMatrixWorld(true);
    }
  }

  /** Draw the light over the background in `worldTarget`. `camera`: the game's own. */
  render(
    gl: THREE.WebGLRenderer,
    g: Pick<Game, 'viewX' | 'width' | 'windmill'>,
    camera: THREE.OrthographicCamera,
    worldTarget: THREE.WebGLRenderTarget | null,
    sky: Daylight,
  ) {
    const flareStrength = sky.strength * sky.flare;
    if (flareStrength <= 0 && sky.night <= 0) return;
    // the occluder mask: every layer in front of the sky, and the ground
    const w = Math.max(4, Math.round(g.width * MASK_SCALE)),
      h = Math.round(HEIGHT * MASK_SCALE);
    if (this.maskTarget.width !== w || this.maskTarget.height !== h) {
      this.maskTarget.setSize(w, h);
      this.flareTarget.setSize(w, h);
    }
    const b = this.mask;
    b.begin();
    const back = stageBack(g.viewX, g.width, g.windmill);
    for (let i = 1; i < back.length; i++) {
      const d = back[i]!;
      b.stage(d.shadow ? { ...d, shadow: undefined } : d);
    }
    b.stage(stageGround(g.viewX));
    b.end();
    gl.setRenderTarget(this.maskTarget);
    gl.setClearColor(0xffffff, 1);
    gl.clear(true, false, false);
    gl.render(this.maskScene, camera);

    this.sun.set(sky.x, sky.y);
    const u = this.flareMaterial.uniforms;
    u.sky!.value.set(flareStrength, sky.night, sky.menu, Number(sky.moon));
    u.drift!.value.set(g.viewX * 0.58, sky.seconds);
    // Aim the fan back toward the playfield as the sun travels overhead.
    u.fanAxis!.value.set(1, (sky.x / g.width - 0.5) * 5.15).normalize();
    this.size.set(g.width, HEIGHT);

    // The lens moves a little with the camera, so the ghosts slide and the star turns as the
    // player runs. The sun moves independently on its own arc.
    const pan = g.viewX - (WORLD_WIDTH - g.width) / 2;
    (u.middle!.value as THREE.Vector2).set(g.width / 2 - pan * 0.07, HEIGHT * 0.5);
    const turn = 0.35 + pan * 0.0012;
    (u.turnCS!.value as THREE.Vector2).set(Math.cos(turn), Math.sin(turn));
    gl.setRenderTarget(this.flareTarget);
    gl.render(this.flareScene, this.quadCamera);
    gl.setRenderTarget(worldTarget);
    gl.render(this.compositeScene, this.quadCamera);
  }

  /** Precompile the light-shaft and flare programs against their real render targets. */
  warmup(
    gl: THREE.WebGLRenderer,
    camera: THREE.OrthographicCamera,
    worldTarget: THREE.WebGLRenderTarget | null,
  ): Promise<THREE.Object3D>[] {
    const pending: Promise<THREE.Object3D>[] = [];
    gl.setRenderTarget(this.flareTarget);
    pending.push(gl.compileAsync(this.flareScene, this.quadCamera));
    gl.setRenderTarget(worldTarget);
    pending.push(gl.compileAsync(this.compositeScene, this.quadCamera));
    return pending;
  }

  dispose() {
    this.mask.dispose();
    this.maskTarget.dispose();
    this.flareTarget.dispose();
    this.quad.dispose();
    this.flareMaterial.dispose();
    this.compositeMaterial.dispose();
  }
}
