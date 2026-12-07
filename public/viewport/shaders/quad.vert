#version 300 es
// Every quad pass: a unit square stretched over uRect (x, y, w, h in 1920x1080 design pixels, y down); vP is the
// pixel's design position for the fragment shader.
layout(location=0) in vec2 aQ;
uniform vec4 uRect;
out vec2 vP;
void main(){ vP = uRect.xy + aQ*uRect.zw; gl_Position = vec4(vP.x/960.0-1.0, 1.0-vP.y/540.0, 0.0, 1.0); }
