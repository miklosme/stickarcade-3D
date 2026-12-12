// The Stage's sky shader calls this only while night is visible. Coordinates and
// distances are in game pixels, with +Y down. The clock stops with the game.
export const nightSkyShader = /* glsl */ `
// One stable position and brightness per patch of sky. Leave a margin so a
// star's soft edge always fits in its own patch, even at peak brightness.
vec3 starSeed(vec2 cell){
  vec3 v=fract(cell.xyx*vec3(.1031,.1030,.0973));
  v+=dot(v,v.yzx+33.33);
  return fract((v.xxy+v.yzz)*v.zyx);
}
vec3 starlight(vec2 p,float seconds){
  vec2 grid=vec2(p.x+.31*p.y,p.y-.31*p.x)/32.;
  vec3 seed=starSeed(floor(grid));
  vec2 d=(fract(grid)-.16-.68*seed.xy)*30.56;
  float rr=dot(d,d);
  if(rr>25.) return vec3(0.);
  float shine=.78+.22*sin(seconds*(1.1+seed.x*1.6)+seed.y*6.28);
  float size=.78+seed.z*seed.z*.85;
  float core=1.-smoothstep(.0,1.55*size*size,rr);
  float glint=1.-smoothstep(.0,5.,abs(d.x)+abs(d.y)+4.*abs(d.x*d.y));
  float bright=smoothstep(.86,1.,seed.z)*shine;
  return mix(vec3(.48,.81,1.),vec3(1.,.89,.65),seed.x)
       * shine*(core*(.14+.59*seed.z)+bright*(.55*glint+.17*(1.-smoothstep(.0,25.,rr))));
}

// Each passage has its own delay, starting point and slope. The streak grows
// behind the moving tip, then both fade before the next passage can start.
vec3 shootingStar(vec2 p,float seconds){
  float pass=floor(seconds/18.);
  vec3 seed=starSeed(vec2(pass,pass+4.));
  float t=mod(seconds,18.)-3.-seed.x*10.;
  if(t<0. || t>1.) return vec3(0.);
  vec2 dir=normalize(vec2(seed.y<.5?-1.:1.,.28+.32*seed.z));
  vec2 start=vec2(430.+240.*(seed.y-.5),12.+seed.x*35.);
  vec2 d=start+dir*(t*260.)-p;
  float along=dot(d,dir);
  float across=abs(dot(d,vec2(-dir.y,dir.x)));
  float tail=1.-smoothstep(0.,min(91.,260.*t)+.01,along);
  float line=smoothstep(-1.5,0.,along)*tail*(1.-smoothstep(.0,.45+1.15*tail,across));
  float head=1.-smoothstep(.0,2.4,length(d));
  float glow=1.-smoothstep(.0,8.,length(d));
  return (vec3(.63,.90,1.)*line*.72+vec3(1.,.96,.81)*(head+.23*glow))
       * smoothstep(.0,.18,t)*(1.-smoothstep(.47,1.,t));
}

// A curtain has a bright folded hem and long translucent pleats fanning up
// and away from it. The two curtains move at different depths.
vec3 polarCurtain(vec2 p,float time,float phase){
  float x=p.x+.22*p.y;
  float fold=sin(x*.012+time+phase);
  float bend=sin(x*.021-.7*time+fold);
  float hem=133.+45.*fold+18.*bend+10.*sin(x*.032+fold*2.+time);
  float h=(hem-p.y)/(101.+22.*bend);
  float wave=x*.09+.9*bend+time;
  float pleats=.8+.12*sin(wave)+.08*sin(wave*2.7+fold);
  float veil=smoothstep(-.17,.08,h)*(1.-smoothstep(.02,1.25,h));
  float edge=1.-smoothstep(.0,.22,abs(h-.04));
  float intensity=(.44+.32*sin(x*.016-.55*time+phase)+.17*bend)*pleats;
  vec3 hue=mix(vec3(.075,.96,.55),vec3(.69,.13,.91),smoothstep(.10,.84,h));
  return hue*(veil+.21*edge)*max(.08,intensity);
}
float moonHollow(vec2 p,vec2 centre,float radius){
  return 1.-smoothstep(radius*.55,radius,length(p-centre));
}
vec3 nightSky(vec2 p,vec2 moon,float seconds,float aurora){
  float y=smoothstep(-47.,362.,p.y);
  vec3 sky=mix(vec3(.046,.068,.23),vec3(.41,.72,.83),y);
  sky+=vec3(.048,-.033,.106)*4.*y*(1.-y);
  if(aurora>0. && p.y<290.){
    float time=seconds*.23;
    vec3 glow=polarCurtain(p+vec2(0.,52.),time*.63,2.8)*vec3(.87,.41,.83);
    glow+=polarCurtain(p,time,.0);
    sky+=(1.-sky)*glow*aurora;
  }
  if(p.y<263.){
    sky+=(1.-sky)*(starlight(p,seconds)+shootingStar(p,seconds))*(1.-smoothstep(110.,263.,p.y));
  }
  vec2 q=p-moon;
  float r=length(q);
  if(r<24.){
    float lit=1.-smoothstep(6.,35.,length(q-vec2(-9.,-10.)));
    vec3 pearl=mix(vec3(.67,.82,1.),vec3(1.,.987,.87),lit);
    float basins=moonHollow(q,vec2(9.,6.),5.5)+moonHollow(q,vec2(3.,11.),3.8)
                +moonHollow(q,vec2(-9.,-6.),5.)+moonHollow(q,vec2(-4.,-10.),2.6);
    pearl-=vec3(.092,.066,.017)*basins;
    pearl=mix(pearl,vec3(.95,.99,1.),smoothstep(19.,23.,r));
    sky=mix(sky,pearl,1.-smoothstep(22.3,23.7,r));
  }
  return sky;
}
`;
