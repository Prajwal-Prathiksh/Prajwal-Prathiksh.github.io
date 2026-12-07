#version 300 es
// Backdrop (cover-cropped, zoomed 1.3x, slowly turned), the dark veil and the hue tint.
precision highp float;
in vec2 vP; out vec4 o;
uniform sampler2D uA, uB;
uniform float uMix, uRotA, uRotB, uBack;
uniform vec3 uC1;
vec3 back(sampler2D t, float r){ vec2 q=(vP-vec2(960.,540.))/(1920.*1.3); float c=cos(r), s=sin(r);  q=mat2(c,s,-s,c)*q; return texture(t,q+.5).rgb; }
#include "grade.glsl"
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
void main(){
  vec3 col = mix(vec3(.008,.008,.024), mix(back(uA,uRotA), back(uB,uRotB), uMix), uBack);
  float x = vP.x/1920.;
  float sa = x<.5 ? mix(.85,.6,x*2.) : mix(.6,.72,(x-.5)*2.);
  col = mix(col, vec3(.02,.016,.047), sa);
  col = mix(col, uC1, .165*max(0., 1.-length(vP-vec2(420.,480.))/950.));
  // Dither: a stretched 48 px texture bands visibly in 8-bit; half a step of noise hides it.
  col = grade(col);
  col += (hash(vP)-.5)/255.;
  o = vec4(col,1.);
}
