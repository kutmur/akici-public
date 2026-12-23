const SOFTWARE_RE = /swiftshader|llvmpipe|softpipe|software/i;

export function isSoftwareRenderer(renderer: string | null | undefined): boolean {
  return typeof renderer === "string" && SOFTWARE_RE.test(renderer);
}

export function shouldSkipShader(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl");
    if (!(gl instanceof WebGLRenderingContext)) return true;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return isSoftwareRenderer(typeof renderer === "string" ? renderer : null);
  } catch {
    return true;
  }
}
