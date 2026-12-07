#version 300 es
// One vertex of the strings. Line i is the spectrum from i frames ago: older lines are narrower and higher (the sheet
// tilts away) and further round the carrier wave. The normal comes from the neighbouring points, so the quads follow
// the curve and the fragment shader can draw a soft line across them.
layout(location=0) in vec3 aV;
uniform highp sampler2D uHist;
uniform int uHead;
uniform float uNow;
uniform vec3 uC1, uC2, uC3;
uniform vec2 uOff;
uniform vec4 uTint;
uniform float uPause, uGlint, uRise;
out vec4 vCol; out float vS; out float vCore; out float vGlint; out float vHalo;
// PTS (points per line) and HIST (lines) are #defined by the loader from NowPlayingRenderer.
const float N = float(PTS - 1), H = float(HIST - 1);
vec2 at(float x, int row, float d){
  float f = x/N; float h = texelFetch(uHist, ivec2(int(x), row), 0).r;
  float ps = 1.-.28*d;
  float y = 900. - d*150. + h*175.*uRise*ps*sin(3.14159265*f)*sin(uNow*1.1+d*3.4+f*9.4);
  return vec2(960.+(f*1920.-960.)*ps, y);
}
void main(){
  float i = aV.y, d = i/H; int row = (uHead - int(i) + HIST) % HIST;
  vec2 p = at(aV.x,row,d);
  vec2 t = normalize(at(min(aV.x+1.,N),row,d) - at(max(aV.x-1.,0.),row,d));
  float core = i<3. ? 1.1 : .7;
  // The quad is the core plus room for the halo; the fringe copies are thin colour edges with no halo, so
  // their quads hug the line (wide fringe quads are the costliest pixels on the screen).
  bool fr = uTint.a >= 0.;
  float hw = core + (fr ? 1.2 : 3.2);
  p += vec2(-t.y,t.x)*aV.z*hw + uOff;
  vS = aV.z*hw; vCore = core; vHalo = fr ? 0. : 1.;
  float al = pow(1.-d,1.4)*.85+.06;
  vec3 c = d<.35 ? mix(vec3(1.),uC3,d/.35) : mix(uC3, d<.7?uC1:uC2, (d-.35)/.65);
  vCol = uTint.a<0. ? vec4(c, al) : vec4(uTint.rgb, al*uTint.a);
  // The glint leans with depth, so it reads as one band of light across a tilted sheet.
  float gx = (p.x-uGlint-d*260.)/190.;
  vGlint = uPause*exp(-gx*gx)*(1.-.35*d)*2.4;
  gl_Position = vec4(p.x/960.-1., 1.-p.y/540., 0., 1.);
}
