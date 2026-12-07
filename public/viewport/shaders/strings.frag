#version 300 es
// An anti-aliased core plus a faint halo that falls off to the quad's edge; added, never blended.
precision mediump float;
in vec4 vCol; in float vS; in float vCore; in float vGlint; in float vHalo; out vec4 o;
#include "grade.glsl"
void main(){ float dd = abs(vS);
  float q = max(0., 1.-dd/(vCore+3.2));
  float a = clamp(vCore+.6-dd,0.,1.) + .24*q*q*vHalo;
  o = vec4((grade(vCol.rgb)+vec3(.9,.95,1.)*vGlint)*(vCol.a*a), 0.); }
