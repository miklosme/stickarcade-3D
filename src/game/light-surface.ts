// The Stage and spinning debris share a surface shader and the same lights as the Cast.
// Texture selection is static for WebGL 2. Only the UV transform varies within the atlas.
import { MAX_GLOW_LIGHTS, SUN, SUN_TURN, SUN_FLAT, PAINTED, TREE_SHADE } from './light';
import { nightSkyShader } from './night-sky';
import { stageNames, surfaceAtlas, surfaceRegion } from './stage';

// Relief contrast, light through thin edges, distance behind the play plane in game px.
// The recession compresses parallax depth so a bright aura can still light the barn.
const response = {
  cypresses: [0.35, 0.18, 220],
  tower: [0.58, 0.24, 164],
  wheel: [1, 0, 156],
  hedge: [0.52, 0.18, 128],
  barn: [0.73, 0.36, 90],
  trees: [0.92, 1, 64],
  bushes: [1, 0.84, 36],
  ground: [0.94, 0.46, 22],
} satisfies Record<keyof typeof surfaceAtlas.origins, number[]>;

export function surfaceShader(firstStage: number, artPages: number[], shadow: string) {
  const page = (name: string) => firstStage + stageNames.indexOf(name);
  const pages = [...stageNames.map(page), ...artPages];
  const wheel = page('wheel'),
    sky = page('sky');
  const indices = Object.keys(response) as (keyof typeof response)[];
  const f = (v: number) => v.toFixed(7);
  const regions = indices.map((name) => {
    const { x, y, w, h } = surfaceRegion(name);
    const uv = [x / surfaceAtlas.w, 1 - (y + h) / surfaceAtlas.h, w / surfaceAtlas.w, h / surfaceAtlas.h];
    return `if(abs(page-${page(name)}.)<.5){
      region=vec4(${uv.map(f)});
      surface=vec3(${response[name].map(f)});
    }`;
  });
  const vertexShader = `
attribute float page;
attribute vec4 tint;
varying vec2 texcoord, normalUv, screen;
varying float texpage;
varying vec4 color;
varying vec3 surface;
void main(){
  vec4 region=vec4(0.,0.,1.,1.);
  surface=vec3(1.,0.,16.);
  ${regions.join('\n')}
  normalUv=region.xy+uv*region.zw;
  texcoord=uv; texpage=page; color=tint; screen=position.xy;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
}`;
  if (pages.length + 1 + artPages.length > 16) throw Error('Too many surface samplers');
  const fragmentShader = `
uniform sampler2D colourMap[${pages.length}];
uniform sampler2D normalMap[${1 + artPages.length}];
uniform vec2 sun;
uniform vec2 skyOffset;
uniform vec4 daylight; // night, dusk, noon, menu
uniform vec4 skyTime; // key strength, seconds, aurora, moon
uniform vec4 bushShade;
uniform int lightCount;
uniform vec3 lights[${MAX_GLOW_LIGHTS}];
uniform vec3 radiance[${MAX_GLOW_LIGHTS}];
varying vec2 texcoord, normalUv, screen;
varying float texpage;
varying vec4 color;
varying vec3 surface;
vec4 page(float p,vec2 at,float bias){
  ${pages.map((p, i) => `if(abs(p-${p}.)<.5) return texture2D(colourMap[${i}],at,bias);`).join('\n')}
  return vec4(0.);
}
#define TREE_MAP colourMap[${stageNames.indexOf('trees')}]
#define TREE_PAGE ${page('trees')}.
${shadow}
${nightSkyShader}
void main(){
  bool wheel=abs(texpage-${wheel}.)<.5;
  bool plank=texpage>${firstStage + stageNames.length - 0.5};
  vec4 paint=vec4(1.);
  float night=daylight.x, dusk=daylight.y, noon=daylight.z, menu=plank?0.:daylight.w;
  float strength=skyTime.x;
  if(abs(texpage-${sky}.)<.5){
    vec3 sky=vec3(0.);
    if(menu<1.){
      if(night<1.){
        float r=length(screen-sun);
        float haze=smoothstep(-30.,365.,screen.y);
        float gold=1.-smoothstep(20.,320.,r);
        vec3 top=vec3(.11,.47,.81)+noon*vec3(-.06,.08,.08)+dusk*vec3(.28,-.25,-.21);
        vec3 low=vec3(.99,.91,.72)+noon*vec3(-.24,.04,.26)+dusk*vec3(.01,-.4,-.37);
        sky=mix(top,low,haze)+vec3(.06,.38,.43)*haze*(1.-haze);
        sky+=dusk*vec3(.28,-.05,-.05)*smoothstep(.0,.6,haze);
        sky=mix(sky,vec3(1.,.72,.29)+noon*vec3(0.,.18,.39),gold*.88);
        sky+=vec3(.45,.32,.25)*gold*(1.-gold);
        sky=mix(sky,vec3(1.,1.,.93),1.-smoothstep(22.,64.,r));
      }
      if(night>0.){
        vec2 moon=skyTime.w>.5?sun:vec2(0.,600.);
        sky=mix(sky,nightSky(screen,moon,skyTime.y,skyTime.z),night);
      }
    }
    // Slide the painted disc with the live one. Pin the gradient at the top
    // of the screen and leave the disc and its immediate halo undistorted.
    if(menu>0.){
      vec2 uv=texcoord+skyOffset*vec2(1.,smoothstep(0.,max(1.,sun.y-55.),screen.y));
      sky=mix(sky,texture2D(colourMap[${stageNames.indexOf('sky')}],uv).rgb,menu);
    }
    paint.rgb=sky;
    gl_FragColor=paint; return; }
  paint=page(texpage,texcoord,plank?-.85:0.);
  // Take derivatives before skipping transparent fragments. +Y is up in lighting space.
  vec2 right=vec2(1.,0.), down=vec2(0.,-1.);
  if(wheel||plank){
    right=normalize(vec2(dFdx(texcoord.x),dFdy(texcoord.x)));
    down=-normalize(vec2(dFdx(texcoord.y),dFdy(texcoord.y)));
  }
  float shadow=coverage();
  if(paint.a<.002) discard;
  // Fast path for title screen and unlit menu-palette afternoon: skip normal-map fetch & sun math
  // on all non-wheel Stage layers when no local glow lights are active.
  if(menu==1. && lightCount==0 && !wheel){
    vec3 title=paint.rgb;
    if(abs(texpage-${page('ground')}.)<.5) title*=mix(vec3(1.),vec3(.6,.74,.64),shadow);
    else if(abs(texpage-${page('tower')}.)<.5) title*=mix(vec3(1.),shadowTint,shadow);
    gl_FragColor=vec4(title,paint.a)*color;
    return;
  }
  vec3 field;
  ${artPages.map((p, i) => `if(abs(texpage-${p}.)<.5) field=texture2D(normalMap[${i + 1}],normalUv).rgb; else`).join('\n')}
  field=texture2D(normalMap[0],normalUv).rgb;
  vec2 tilt=(field.rg*255.-128.)/127.;
  vec3 n=normalize(vec3(tilt.x*right+tilt.y*down,sqrt(max(.01,1.-dot(tilt,tilt)))));
  vec2 delta=vec2(sun.x-screen.x,screen.y-sun.y);
  float distanceToSun=length(delta);
  vec2 toward=delta/max(distanceToSun,${SUN.disc}.);
  vec3 key=normalize(mix(vec3(${PAINTED}),vec3(toward.x*${f(SUN_FLAT)},max(toward.y,.25)*${f(SUN_FLAT)},${PAINTED[2]}),${SUN_TURN}*strength));
  vec3 tint=shadowTint;
  if(abs(texpage-${page('bushes')}.)<.5){
    vec2 uv=screen*bushShade.xy+bushShade.zw;
    shadow=.94*textureLod(colourMap[${stageNames.indexOf('trees')}],uv,4.).a;
    tint=vec3(${TREE_SHADE.tint});
  }
  // The title retains its original painted surfaces, Wheel sheen and tree tint.
  vec3 title=paint.rgb;
  if(menu>0.){
    if(wheel){
      vec2 dir=normalize(mix(vec2(.42,.86),vec2(toward.x,max(toward.y,.25))*.957,.55));
      float edge=clamp(length(n.xy)/.95,0.,1.);
      float face=dot(n.xy,dir)/max(.001,length(n.xy));
      vec3 amber=vec3(.55,.50,.36);
      float gloss=field.b;
      float lit=edge*smoothstep(.1,.7,face)*.85*mix(.55,1.,smoothstep(0.,.4,gloss));
      title+=(title*amber*1.5+amber*.07)*(1.-title)*lit;
      title*=1.-vec3(.64,.7,.73)*edge*smoothstep(.08,.66,-face)*.5;
      float mirror=max(dot(n,normalize(vec3(dir*.957,1.28))),0.);
      title+=mix(amber,title*amber*2.,.35)*pow(mirror,mix(8.,30.,gloss))*2.2*gloss*gloss;
    }else if(abs(texpage-${page('ground')}.)<.5){
      title*=mix(vec3(1.),vec3(.6,.74,.64),shadow);
    }else if(abs(texpage-${page('tower')}.)<.5) title*=mix(vec3(1.),tint,shadow);
    if(menu==1. && lightCount==0){gl_FragColor=vec4(title,paint.a)*color;return;}
  }
  shadow*=strength*(1.-.52*night);
  float sunlit=(1.-shadow)*strength;
  float facing=dot(n,key);
  float crest=smoothstep(.42,.93,facing);
  vec3 c=paint.rgb;
  if(night<1.){
    vec3 warm=vec3(1.,.68,.22)+noon*vec3(0.,.18,.34);
    if(wheel||plank){
      // A rotating bevel and a separate, tighter reflection on the polished cap.
      float gloss=wheel?field.b:0.;
      float edge=dot(n.xy,normalize(key.xy));
      c*=vec3(.86,.78,.85)-vec3(.44,.34,.15)*max(-edge,0.);
      c+=(1.-c)*warm*(.22+c)*max(edge,0.)*(plank?1.42:.91+gloss);
      float h=max(0.,dot(n,normalize(key+vec3(0.,0.,1.))));
      c+=(1.-c)*warm*pow(h,10.+26.*gloss)*gloss*gloss*2.7;
    }else{
      // Remove part of the directional light already present in the painting before
      // relighting. Preserve painted crevice occlusion and distance haze.
      float baked=dot(n,vec3(${PAINTED}));
      // Make the turn from cool skylight to warm direct light span the whole form.
      float lit=smoothstep(.04,.86,facing-.22*(baked-.28))*strength;
      vec3 fill=c*vec3(.60,.59,.78)+vec3(.018,.021,.069);
      vec3 direct=c*vec3(1.09,.98,.74)+(1.-c)*warm*(.2+.49*crest);
      // The broken soil faces mostly away from the sky. Leave its deep cracks in shade.
      float soil=abs(texpage-${page('ground')}.)<.5?smoothstep(393.,423.,screen.y):0.;
      c=mix(c,mix(fill,direct,lit),surface.x*(1.-.52*soil));
      // Transmitted sunlight around the scallops and through the fine grass blades.
      float back=1.-smoothstep(15.,360.,distanceToSun);
      float rim=max(dot(n.xy,toward),0.)*back;
      c+=(1.-c)*vec3(1.,.74,.24)*field.b*surface.y*(.85*crest+2.35*rim)*sunlit;
      c*=mix(vec3(1.),tint,shadow);
    }
    // Light through a cool atmosphere. Retain the painted colours in the midtones
    // and let the moon pick out the same bevels and leaf tips as the sun.
    c*=vec3(1.)+dusk*vec3(.01,-.34,-.16)+noon*vec3(-.015,.035,.15);
    c+=dusk*vec3(.045,.018,.083);
  }
  if(night>0.){
    vec3 shade=paint.rgb*vec3(.24,.35,.55)+vec3(.036,.054,.17);
    float facingMoon=smoothstep(.14,.92,facing)*sunlit;
    vec3 silver=vec3(.25,.48,.69)*(paint.rgb+.25);
    shade+=(1.-shade)*silver*facingMoon;
    shade+=vec3(.25,.44,.53)*field.b*surface.y*crest*sunlit;
    shade+=vec3(.031,.055,.118)*min(1.,surface.z/150.);
    // A lantern in the hayloft and a smaller one in the mill. Use the actual
    // dark openings in the paint so the hay and the arched frame cut into the light.
    bool barn=abs(texpage-${page('barn')}.)<.5;
    if(barn||abs(texpage-${page('tower')}.)<.5){
      vec2 uv=vec2(texcoord.x,1.-texcoord.y);
      vec2 q=barn?(uv-vec2(.208,.391))*vec2(344.,222.):(uv-vec2(.494,.51))*vec2(120.,250.);
      float pane=barn?1.-smoothstep(.07,.18,paint.r):smoothstep(.02,.075,paint.b-paint.r);
      vec2 edge=abs(q)/(barn?vec2(15.,14.):vec2(9.,13.));
      pane*=1.-smoothstep(.93,1.08,max(edge.x,edge.y));
      float frame=smoothstep(.6,1.5,min(abs(q.x),abs(q.y+1.)));
      float lamp=exp(-dot(q,q)*.0011);
      shade+=vec3(.46,.19,.035)*lamp;
      shade=mix(shade,vec3(1.,.72+.17*lamp,.29),pane*(.32+.68*frame));
    }
    c=mix(c,shade,night);
  }
  // A local light still reaches a surface in the shade. Its direction is evaluated
  // separately for each leaf or board, including the near-vertical face of the soil.
  c=mix(c,title,menu);
  if(lightCount==0){gl_FragColor=vec4(c,paint.a)*color;return;}
  vec3 bounce=vec3(0.);
  for(int i=0;i<${MAX_GLOW_LIGHTS};i++){
    if(i>=lightCount) break;
    vec3 l=lights[i];
    vec3 ray=vec3(l.x-screen.x,screen.y-l.y,surface.z);
    float d2=dot(ray,ray);
    float rr=d2/(l.z*l.z);
    float reach=(1.-smoothstep(2.,5.,rr))/(1.+3.*rr);
    float face=dot(n,ray*inversesqrt(d2));
    float wrap=smoothstep(-.32,.92,face);
    bounce+=radiance[i]*reach*(.24+2.75*wrap+1.25*wrap*(1.-n.z));
  }
  c+=(1.-c)*surface.x*bounce/(.94+bounce);
  gl_FragColor=vec4(c,paint.a)*color;
}`;
  return { vertexShader, fragmentShader };
}
