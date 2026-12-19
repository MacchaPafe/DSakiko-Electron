// 直接调整预乘色，不扩大透明轮廓。仅在背景两侧具有明确光差时启用。
// 位置按实际输出宽度换算，避免离屏纹理取整后光源偏移。
export const stageLightShader = `
varying vec2 vTextureCoord;
uniform sampler2D uSampler;
uniform highp vec4 inputSize;
uniform highp vec4 outputFrame;
uniform float side;
void main() {
  vec4 color = texture2D(uSampler, vTextureCoord);
  float x = vTextureCoord.x * inputSize.x / outputFrame.z;
  float slope = smoothstep(0.22, 0.78, x) - 0.5;
  vec2 offset = vec2(sign(side) * 2.0, -1.0) * inputSize.zw;
  float alpha = texture2D(uSampler, vTextureCoord + offset).a;
  float edge = max(0.0, color.a - alpha);
  color.rgb *= 1.0 + slope * side * 0.52;
  color.rgb += vec3(1.0, 0.93, 0.86) * edge * 0.24 * abs(side);
  gl_FragColor = vec4(min(color.rgb, vec3(color.a)), color.a);
}`
