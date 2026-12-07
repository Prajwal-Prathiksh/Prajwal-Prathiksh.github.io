// The pause grade, shared by every pass: saturation toward luma, then a dim. Linear, so premultiplied colour is fine.
uniform float uSat, uDim;
vec3 grade(vec3 c){ return mix(vec3(dot(c, vec3(.2126,.7152,.0722))), c, uSat)*uDim; }
